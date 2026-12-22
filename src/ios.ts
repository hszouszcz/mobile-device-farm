import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from './config.js'
import { EXIT, FarmError } from './errors.js'
import { capture } from './process.js'

export interface Device {
  udid: string
  name: string
  model: string
  osVersion: string
  connection: 'cable' | 'wifi' | 'none'
  developerMode: boolean
}

interface ListedDevice {
  connectionProperties?: { pairingState?: string; transportType?: string }
  deviceProperties?: { name?: string; osVersionNumber?: string; developerModeStatus?: string }
  hardwareProperties?: { udid?: string; platform?: string; reality?: string; marketingName?: string }
}

async function devicectl<T>(args: string[]): Promise<T | undefined> {
  const dir = mkdtempSync(join(tmpdir(), 'device-farm-'))
  const file = join(dir, 'out.json')
  try {
    const { code } = await capture('xcrun', ['devicectl', ...args, '--timeout', '20', '--json-output', file])
    if (code !== 0) return undefined
    return (JSON.parse(readFileSync(file, 'utf8')) as { result: T }).result
  } catch {
    return undefined
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Physical iPhones and iPads that are paired with this Mac, reachable or not. */
export async function listDevices(config: Config): Promise<Device[]> {
  const result = await devicectl<{ devices: ListedDevice[] }>(['list', 'devices'])
  if (!result) {
    throw new FarmError(
      EXIT.device,
      'devicectl does not work. Install Xcode and open it once. If an agent runs this in a command sandbox, run it outside the sandbox.',
    )
  }
  return result.devices.flatMap(({ connectionProperties, deviceProperties, hardwareProperties }) => {
    const { udid, platform, reality, marketingName } = hardwareProperties ?? {}
    if (!udid || reality !== 'physical' || !['iOS', 'iPadOS'].includes(platform ?? '')) return []
    if (connectionProperties?.pairingState !== 'paired') return []
    const transport = connectionProperties.transportType
    return {
      udid,
      name: config.devices[udid]?.name ?? deviceProperties?.name ?? udid,
      model: marketingName ?? 'unknown',
      osVersion: deviceProperties?.osVersionNumber ?? 'unknown',
      connection: transport === 'wired' ? 'cable' : transport === 'localNetwork' ? 'wifi' : 'none',
      developerMode: deviceProperties?.developerModeStatus === 'enabled',
    } satisfies Device
  })
}

export function selectDevice(devices: Device[], wanted?: string): Device {
  const matching = wanted ? devices.filter((d) => d.udid === wanted || d.name === wanted) : devices
  if (matching.length === 1) return matching[0]!
  if (matching.length === 0) {
    throw new FarmError(EXIT.device, wanted ? `no paired device "${wanted}"` : 'no paired iPhone found')
  }
  const names = matching.map((d) => `${d.name} (${d.udid})`).join(', ')
  throw new FarmError(EXIT.usage, `several devices match, choose one with --device: ${names}`)
}

export type LockState = 'unlocked' | 'locked' | 'unreachable'

export async function lockState(udid: string): Promise<LockState> {
  const state = await devicectl<{ passcodeRequired?: boolean }>(['device', 'info', 'lockState', '--device', udid])
  if (typeof state?.passcodeRequired !== 'boolean') return 'unreachable'
  return state.passcodeRequired ? 'locked' : 'unlocked'
}

/** Ends the processes on the device whose executable path contains `name`. Returns their number. */
export async function killOnDevice(udid: string, name: string): Promise<number> {
  const result = await devicectl<{ runningProcesses: { executable?: string; processIdentifier: number }[] }>([
    'device',
    'info',
    'processes',
    '--device',
    udid,
  ])
  const found = (result?.runningProcesses ?? []).filter((p) => p.executable?.includes(name))
  for (const { processIdentifier } of found) {
    await devicectl(['device', 'process', 'terminate', '--device', udid, '--pid', String(processIdentifier), '--kill'])
  }
  return found.length
}
