import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { farmHome } from './config.js'
import { EXIT, FarmError } from './errors.js'
import { capture, processStart, stopGroup } from './process.js'

const LOCKF = '/usr/bin/lockf'

export interface Holder {
  pid: number
  cwd: string
  command: string
  since: string
  /** The running tool, so that the next run can stop it if this one is killed. */
  tool?: { pid: number; start: string }
}

const lockFile = (udid: string) => join(farmHome(), 'locks', `${udid}.lock`)
const holderFile = (udid: string) => join(farmHome(), 'locks', `${udid}.json`)

export function readHolder(udid: string): Holder | undefined {
  try {
    return JSON.parse(readFileSync(holderFile(udid), 'utf8')) as Holder
  } catch {
    return undefined
  }
}

export async function isBusy(udid: string): Promise<boolean> {
  const { code } = await capture(LOCKF, ['-k', '-n', '-s', '-t', '0', lockFile(udid), '/usr/bin/true'])
  return code === EXIT.busy
}

export class DeviceLock {
  private constructor(
    private readonly udid: string,
    private readonly holder: Holder,
    private readonly unlock: () => Promise<void>,
  ) {}

  /** Waits in line for the device. Runs are served in the order in which they asked. */
  static async acquire(udid: string, timeoutSeconds: number, command: string): Promise<DeviceLock> {
    mkdirSync(join(farmHome(), 'locks'), { recursive: true })
    // Only `lockf -k <file> <command>` serves waiting processes in order; locking an open file
    // descriptor does not. The command holds the lock until its input closes, which also happens
    // when this process is killed. It is detached so that Ctrl+C does not release the lock early.
    const keeper = spawn(
      LOCKF,
      ['-k', '-s', '-t', String(timeoutSeconds), lockFile(udid), '/bin/sh', '-c', 'echo locked; cat'],
      { detached: true, stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const exited = new Promise<number>((resolve) => {
      keeper.on('error', () => resolve(127))
      keeper.on('exit', (code) => resolve(code ?? 1))
    })
    const locked = new Promise<undefined>((resolve) => {
      keeper.stdout.once('data', () => resolve(undefined))
    })
    const code = await Promise.race([exited, locked])
    if (code === EXIT.busy) {
      const by = readHolder(udid)
      const who = by ? ` It is used by "${by.command}" from ${by.cwd}.` : ''
      throw new FarmError(EXIT.busy, `the device was still busy after ${timeoutSeconds} s.${who}`)
    }
    if (code !== undefined) throw new FarmError(EXIT.device, `could not lock the device (lockf exit ${code})`)

    const unlock = async () => {
      keeper.stdin.end()
      await exited
    }
    const previous = readHolder(udid)
    if (previous?.tool && (await processStart(previous.tool.pid)) === previous.tool.start) {
      // The previous run was killed and could not stop its tool, which would disturb this one.
      await stopGroup(previous.tool.pid)
    }
    const lock = new DeviceLock(
      udid,
      { pid: process.pid, cwd: process.cwd(), command, since: new Date().toISOString() },
      unlock,
    )
    lock.writeHolder()
    return lock
  }

  async setTool(pid: number): Promise<void> {
    const start = await processStart(pid)
    if (start) this.holder.tool = { pid, start }
    this.writeHolder()
  }

  async release(): Promise<void> {
    rmSync(holderFile(this.udid), { force: true })
    await this.unlock()
  }

  private writeHolder() {
    writeFileSync(holderFile(this.udid), JSON.stringify(this.holder))
  }
}
