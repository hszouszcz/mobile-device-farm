import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Config } from './config.js'
import type { Device, LockState } from './device.js'
import { EXIT, FarmError } from './errors.js'
import { capture } from './process.js'

const sdkRoots = () =>
  [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Library', 'Android', 'sdk')].filter(
    (root): root is string => Boolean(root),
  )

const onPath = (name: string) =>
  (process.env.PATH ?? '')
    .split(delimiter)
    .map((dir) => join(dir, name))
    .find((file) => existsSync(file))

/** `adb` from PATH, or else from the Android SDK. */
export const findAdb = () =>
  onPath('adb') ?? sdkRoots().map((root) => join(root, 'platform-tools', 'adb')).find((file) => existsSync(file))

/** `aapt2` from PATH, or else from the newest build tools of the Android SDK. */
export function findAapt(): string | undefined {
  const inSdk = sdkRoots().flatMap((root) => {
    const dir = join(root, 'build-tools')
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((version) => join(dir, version, 'aapt2'))
  })
  return onPath('aapt2') ?? inSdk.find((file) => existsSync(file))
}

/** Lets a tool find the same `adb` as the farm, also when it is not on PATH. */
export function adbEnv(): Record<string, string> {
  const adb = findAdb()
  if (!adb || onPath('adb')) return {}
  return { PATH: `${dirname(adb)}${delimiter}${process.env.PATH ?? ''}` }
}

const adb = (args: string[]) => capture(findAdb() ?? 'adb', args)
const shell = (serial: string, ...command: string[]) => adb(['-s', serial, 'shell', ...command])

/** A phone reached over the network has an address or an mDNS name instead of a USB serial number. */
const isNetworkSerial = (serial: string) => /:\d+$/.test(serial) || serial.includes('._adb')

async function describeDevice(serial: string, state: string, config: Config): Promise<Device | undefined> {
  const authorized = state === 'device'
  const properties = new Map<string, string>()
  if (authorized) {
    const { stdout } = await shell(serial, 'getprop')
    for (const [, key, value] of stdout.matchAll(/^\[(.+?)\]: \[(.*?)\]\r?$/gm)) properties.set(key!, value!)
  }
  if (properties.get('ro.boot.qemu') === '1' || properties.get('ro.kernel.qemu') === '1') return undefined
  // The hardware serial stays the same over cable and Wi-Fi, so both share one queue.
  const udid = properties.get('ro.serialno') || serial
  const model = [properties.get('ro.product.manufacturer'), properties.get('ro.product.model')].filter(Boolean).join(' ')
  return {
    platform: 'android',
    udid,
    address: serial,
    name: config.devices[udid]?.name ?? (properties.get('ro.product.model') || serial),
    model: model || 'unknown',
    osVersion: properties.get('ro.build.version.release') ?? 'unknown',
    connection: isNetworkSerial(serial) ? 'wifi' : 'cable',
    // adb answers only when USB or wireless debugging is on.
    developerMode: true,
    authorized,
  }
}

/** Physical Android phones that adb sees. Emulators are left out. */
export async function listAndroidDevices(config: Config): Promise<Device[]> {
  const { code, stdout } = await adb(['devices'])
  if (code !== 0) {
    throw new FarmError(
      EXIT.device,
      'adb does not work. If an agent runs this in a command sandbox, run it outside the sandbox.',
    )
  }
  const lines = [...stdout.matchAll(/^(\S+)\t(device|unauthorized|offline)\r?$/gm)]
  const found = await Promise.all(
    lines
      .filter(([, serial]) => !serial!.startsWith('emulator-'))
      .map(([, serial, state]) => describeDevice(serial!, state!, config)),
  )
  // A phone connected both ways appears twice; prefer the working connection, then the cable.
  const rank = (d: Device) => (d.authorized ? 0 : 2) + (d.connection === 'cable' ? 0 : 1)
  const byPhone = new Map<string, Device>()
  for (const device of found.flatMap((d) => d ?? []).sort((a, b) => rank(a) - rank(b))) {
    if (!byPhone.has(device.udid)) byPhone.set(device.udid, device)
  }
  return [...byPhone.values()]
}

/** Wakes the phone and dismisses a lock screen without a PIN, then reports what is left. */
export async function androidLockState(serial: string): Promise<LockState> {
  if ((await adb(['-s', serial, 'get-state'])).stdout.trim() !== 'device') return 'unreachable'
  // Both the screen and the lock screen take a moment, and an early request can get lost.
  for (let attempt = 0; attempt < 5; attempt++) {
    await shell(serial, 'input', 'keyevent', 'KEYCODE_WAKEUP')
    await shell(serial, 'wm', 'dismiss-keyguard')
    await sleep(500)
    const { code, stdout } = await shell(serial, 'dumpsys', 'window', 'policy')
    if (code !== 0) return 'unreachable'
    // Do not block phones whose dump looks different; the test tool fails if the screen is locked.
    if (/KeyguardServiceDelegate[\s\S]*?\bshowing=(true|false)/.exec(stdout)?.[1] !== 'true') return 'unlocked'
  }
  return 'locked'
}

export async function stopOnAndroid(serial: string, packages: string[]): Promise<void> {
  for (const name of packages) await shell(serial, 'am', 'force-stop', name)
}

/** Erases the data of an installed app. Installing over it would keep the data. */
export async function clearAndroidApp(serial: string, packageName: string): Promise<void> {
  if (!(await shell(serial, 'pm', 'path', packageName)).stdout.startsWith('package:')) return
  if ((await shell(serial, 'pm', 'clear', packageName)).stdout.trim() === 'Success') return
  throw new FarmError(EXIT.device, `could not erase the data of ${packageName} on the phone`)
}
