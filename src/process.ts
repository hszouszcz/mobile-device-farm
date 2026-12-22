import { execFile, spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

export interface Captured {
  code: number
  stdout: string
  stderr: string
}

/** Runs a short command and returns its output. Never throws; a missing command gives code 127. */
export function capture(command: string, args: string[], input?: string, timeoutMs = 60_000): Promise<Captured> {
  return new Promise<Captured>((resolve) => {
    const child = execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = !error ? 0 : error.code === 'ENOENT' ? 127 : Number(error.code) || 1
        resolve({ code, stdout, stderr })
      },
    )
    if (input !== undefined) child.stdin?.end(input)
    // Node throws at once, instead of calling back, when the system forbids running the command.
  }).catch((error: Error) => ({ code: 126, stdout: '', stderr: error.message }))
}

/** Identifies a process beyond its reusable PID. Empty when the process is gone. */
export async function processStart(pid: number): Promise<string> {
  return (await capture('/bin/ps', ['-o', 'lstart=', '-p', String(pid)])).stdout.trim()
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

/** Ends a process group, forcefully if it does not stop within the grace period. */
export async function stopGroup(pid: number, graceMs = 10_000): Promise<void> {
  signalGroup(pid, 'SIGTERM')
  for (const end = Date.now() + graceMs; Date.now() < end; await sleep(100)) {
    if (!signalGroup(pid, 0)) return
  }
  signalGroup(pid, 'SIGKILL')
}

export interface ToolRun {
  /** The tool's exit code, or 128 + the signal number as in a shell. */
  code: number
  timedOut: boolean
  /** The end of the tool's output, for diagnosis. */
  tail: string
}

const TAIL_LENGTH = 64 * 1024
const SIGNAL_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const

/**
 * Runs a test tool in its own process group, so that it can be stopped with everything it started.
 * Its output goes to `output` as it arrives.
 */
export async function runTool(
  command: string,
  args: string[],
  options: {
    env: Record<string, string>
    timeoutMs: number
    output: NodeJS.WritableStream
    onStart: (pid: number) => Promise<void>
  },
): Promise<ToolRun> {
  const child = spawn(command, args, {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...options.env },
  })

  let tail = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-TAIL_LENGTH)
      options.output.write(chunk)
    })
  }

  const exited = new Promise<number>((resolve) => {
    child.on('error', (error) => {
      tail += error.message
      options.output.write(`${error.message}\n`)
      resolve(127)
    })
    // 'exit' rather than 'close': a daemon left by the tool may keep its output open.
    child.on('exit', (code) => resolve(code ?? 137))
  })
  const pid = child.pid
  if (pid === undefined) return { code: await exited, timedOut: false, tail }

  let interruptedCode: number | undefined
  let timedOut = false
  let stopping: Promise<void> | undefined
  const stop = () => (stopping ??= stopGroup(pid))

  const handlers = Object.entries(SIGNAL_CODES).map(([signal, code]) => {
    const handler = () => {
      interruptedCode ??= code
      void stop()
    }
    process.on(signal, handler)
    return () => process.off(signal, handler)
  })
  const timer = setTimeout(() => {
    timedOut = true
    void stop()
  }, options.timeoutMs)

  try {
    await options.onStart(pid)
    const code = await exited
    await stopping
    // Let output that was already written arrive before it is diagnosed.
    await sleep(50)
    return { code: interruptedCode ?? code, timedOut, tail }
  } catch (error) {
    await stop()
    throw error
  } finally {
    clearTimeout(timer)
    handlers.forEach((remove) => remove())
  }
}
