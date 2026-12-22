import { findAdb, androidLockState, listAndroidDevices, stopOnAndroid } from './android.js'
import type { Config } from './config.js'
import { EXIT, FarmError } from './errors.js'
import { iosLockState, killOnIos, listIosDevices } from './ios.js'

export const PLATFORMS = ['ios', 'android'] as const
export type Platform = (typeof PLATFORMS)[number]

export interface Device {
  platform: Platform
  /** Identifies the phone however it is connected: the key of its queue and of its config. */
  udid: string
  /** What `devicectl` or `adb` take to reach it now. Differs from `udid` for Android over Wi-Fi. */
  address: string
  name: string
  model: string
  osVersion: string
  connection: 'cable' | 'wifi' | 'none'
  developerMode: boolean
  /** False for an Android phone that has not confirmed this Mac. */
  authorized: boolean
}

export interface Found {
  devices: Device[]
  /** Why a platform could not be asked. */
  errors: FarmError[]
}

export async function findDevices(config: Config, platform?: Platform): Promise<Found> {
  const found: Found = { devices: [], errors: [] }
  const ask = async (list: (config: Config) => Promise<Device[]>) => {
    try {
      found.devices.push(...(await list(config)))
    } catch (error) {
      if (!(error instanceof FarmError)) throw error
      found.errors.push(error)
    }
  }
  if (platform !== 'android') await ask(listIosDevices)
  // A Mac without the Android tools is an iPhone-only farm, unless Android was asked for.
  if (platform !== 'ios' && findAdb()) await ask(listAndroidDevices)
  else if (platform === 'android') {
    found.errors.push(new FarmError(EXIT.device, 'adb was not found. Install the Android platform tools or set ANDROID_HOME.'))
  }
  return found
}

export function selectDevice({ devices, errors }: Found, wanted?: string): Device {
  const matching = wanted ? devices.filter((d) => [d.udid, d.address, d.name].includes(wanted)) : devices
  if (matching.length === 1) return matching[0]!
  if (matching.length === 0) {
    if (errors[0]) throw errors[0]
    throw new FarmError(EXIT.device, wanted ? `no paired device "${wanted}"` : 'no paired phone found')
  }
  const names = matching.map((d) => `${d.name} (${d.udid})`).join(', ')
  throw new FarmError(EXIT.usage, `several devices match, choose one with --device: ${names}`)
}

export type LockState = 'unlocked' | 'locked' | 'unreachable'

export const lockState = (device: Device): Promise<LockState> =>
  device.platform === 'ios' ? iosLockState(device.address) : androidLockState(device.address)

/** Ends what a test tool left running on the phone. */
export async function stopOnDevice(device: Device, processes: Record<Platform, string[]>): Promise<void> {
  if (device.platform === 'android') return stopOnAndroid(device.address, processes.android)
  for (const name of processes.ios) await killOnIos(device.address, name)
}
