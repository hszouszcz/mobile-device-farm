import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inspectApp } from './app.js'
import { configPath, loadConfig } from './config.js'
import { EXIT, FarmError } from './errors.js'
import { killOnDevice, listDevices, lockState, selectDevice, type Device } from './ios.js'
import { DeviceLock } from './lock.js'
import { runTool, type ToolRun } from './process.js'
import { findTool } from './tools/index.js'

export interface CommonOptions {
  device?: string
  queueTimeout: number
  runTimeout: number
  /** Where the tool's output and progress messages go. */
  output: NodeJS.WritableStream
}

export interface Result {
  status: 'passed' | 'failed' | 'timeout'
  exitCode: number
  device: string
  connection: Device['connection']
  queuedSeconds: number
  runSeconds: number
  reportDir?: string
  /** What probably went wrong, in terms of what a person can fix. */
  hints: string[]
}

const seconds = (since: number) => Math.round((Date.now() - since) / 1000)

/** Waits for the device, checks it, and runs `job` while no other run can use it. */
async function withDevice(
  options: CommonOptions,
  command: string,
  check: (device: Device) => void,
  job: (device: Device, onStart: (pid: number) => Promise<void>) => Promise<ToolRun>,
): Promise<{ device: Device; run: ToolRun; queuedSeconds: number; runSeconds: number }> {
  const config = loadConfig()
  const { udid, name } = selectDevice(await listDevices(config), options.device)

  options.output.write(`Waiting for ${name}...\n`)
  const queuedAt = Date.now()
  const lock = await DeviceLock.acquire(udid, options.queueTimeout, command)
  try {
    const queuedSeconds = seconds(queuedAt)
    const state = await lockState(udid)
    if (state === 'unreachable') {
      throw new FarmError(EXIT.device, `${name} is not reachable. Check that it is on, and connected by cable or on this Mac's Wi-Fi.`)
    }
    if (state === 'locked') {
      throw new FarmError(EXIT.device, `${name} is locked with a passcode, which automation cannot enter. Unlock it, or use a test phone without one.`)
    }
    // Read the connection only now: the cable may have been plugged in or out while this run was
    // waiting, and devicectl knows the connection only after it has reached the phone.
    const device = selectDevice(await listDevices(config), udid)
    check(device)
    options.output.write(`Using ${name} over ${device.connection === 'cable' ? 'cable' : 'Wi-Fi'}.\n`)
    const startedAt = Date.now()
    const run = await job(device, (pid) => lock.setTool(pid))
    return { device, run, queuedSeconds, runSeconds: seconds(startedAt) }
  } finally {
    await lock.release()
  }
}

function toResult(outcome: Awaited<ReturnType<typeof withDevice>>, hints: string[], reportDir?: string): Result {
  const { device, run, queuedSeconds, runSeconds } = outcome
  return {
    status: run.timedOut ? 'timeout' : run.code === 0 ? 'passed' : 'failed',
    exitCode: run.timedOut ? EXIT.timeout : run.code,
    device: device.name,
    connection: device.connection,
    queuedSeconds,
    runSeconds,
    ...(reportDir ? { reportDir } : {}),
    hints,
  }
}

export interface RunOptions extends CommonOptions {
  app: string
  tool?: string
  flows: string[]
  env: Record<string, string>
  reports: string
}

export async function run(options: RunOptions): Promise<Result> {
  const config = loadConfig()
  const tool = findTool(options.tool)

  // Reject a bad request before queueing, not after waiting for the device.
  if (options.flows.length === 0) throw new FarmError(EXIT.usage, 'no test files given')
  for (const flow of options.flows) {
    if (!existsSync(flow)) throw new FarmError(EXIT.usage, `no test file at ${flow}`)
  }
  const app = await inspectApp(resolve(options.app), config)
  if (!(await tool.version())) throw new FarmError(EXIT.usage, `${tool.command} is not installed`)

  const checkConsent = (device: Device) => {
    if (device.connection === 'cable' || !tool.opensPortOverWifi || config.allowLanAgent) return
    throw new FarmError(
      EXIT.usage,
      `without a cable, a run opens the test agent's port on ${device.name} to the Wi-Fi network. Connect a cable, or on a trusted network let the owner of this Mac set "allowLanAgent": true in ${configPath()}.`,
    )
  }

  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
  const reportDir = resolve(options.reports, id)

  const outcome = await withDevice(options, `farm run ${options.flows.join(' ')}`, checkConsent, async (device, onStart) => {
    mkdirSync(reportDir, { recursive: true })
    await killOnDevice(device.udid, tool.deviceProcess)
    const { args, env } = tool.build({ device, app, flows: options.flows, env: options.env, reportDir })
    try {
      return await runTool(tool.command, args, {
        env,
        timeoutMs: options.runTimeout * 1000,
        output: options.output,
        onStart,
      })
    } finally {
      await killOnDevice(device.udid, tool.deviceProcess)
    }
  })
  const hints = outcome.run.code === 0 ? [] : tool.diagnose(reportDir, outcome.run.tail)
  return toResult(outcome, hints, reportDir)
}

export interface ExecOptions extends CommonOptions {
  command: string[]
}

export async function exec(options: ExecOptions): Promise<Result> {
  const [command, ...args] = options.command
  if (!command) throw new FarmError(EXIT.usage, 'no command given after --')
  const outcome = await withDevice(options, `farm exec ${options.command.join(' ')}`, () => {}, (device, onStart) =>
    runTool(command, args, {
      env: {
        DEVICE_FARM_UDID: device.udid,
        DEVICE_FARM_NAME: device.name,
        DEVICE_FARM_PLATFORM: 'ios',
        DEVICE_FARM_CONNECTION: device.connection,
      },
      timeoutMs: options.runTimeout * 1000,
      output: options.output,
      onStart,
    }),
  )
  return toResult(outcome, [])
}
