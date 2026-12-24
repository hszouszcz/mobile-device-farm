import { findAapt } from './android.js'
import { isNetworkAllowed, loadConfig, type Config } from './config.js'
import { findDevices, lockState, selectDevice, type Device, type Platform } from './device.js'
import { currentNetwork } from './network.js'
import { capture } from './process.js'
import { tools } from './tools/index.js'
import { isInUsbmux, USBMUX_FIX } from './usbmux.js'

export interface Check {
  /** `manual`: the farm cannot read this, so a person has to check it. */
  status: 'ok' | 'warning' | 'problem' | 'manual'
  message: string
  fix?: string
}

/** Settings that cannot be read from the Mac. Each one stopped a real run or would stop one. */
const MANUAL: Record<Platform, Check[]> = {
  ios: [
    {
      status: 'manual',
      message: "Xcode is signed in to an account of the app's team",
      fix: 'Xcode > Settings > Accounts',
    },
    {
      status: 'manual',
      message: 'UI automation is allowed',
      fix: 'phone: Settings > Developer > Enable UI Automation',
    },
    {
      status: 'manual',
      message: 'Apps cannot ask to track; the prompt would cover the app',
      fix: 'phone: Settings > Privacy & Security > Tracking > turn off Allow Apps to Request to Track',
    },
    {
      status: 'manual',
      message: 'The phone does not lock itself',
      fix: 'phone: Settings > Display & Brightness > Auto-Lock > Never',
    },
  ],
  android: [
    {
      status: 'manual',
      message: 'The phone accepts app installs over adb',
      fix: 'phone: Developer options > Install via USB (only some makers, e.g. Xiaomi)',
    },
    {
      status: 'manual',
      message: 'The phone stays awake while charging',
      fix: 'phone: Developer options > Stay awake',
    },
  ],
}

async function checkDevice(listed: Device, config: Config): Promise<Check[]> {
  if (!listed.authorized) {
    return [
      {
        status: 'problem',
        message: `${listed.name} has not allowed this Mac, or is offline`,
        fix: 'unlock the phone and allow USB debugging',
      },
    ]
  }
  const checks: Check[] = []
  const state = await lockState(listed)
  // devicectl knows the connection only after it has reached the phone.
  const device = selectDevice(await findDevices(config, listed.platform), listed.udid)
  if (state === 'unreachable') {
    return [
      {
        status: 'problem',
        message: `${device.name} is not reachable`,
        fix: "turn it on, and connect a cable or this Mac's Wi-Fi",
      },
    ]
  }
  checks.push(
    state === 'unlocked'
      ? { status: 'ok', message: `${device.name} is reachable and unlocked` }
      : {
          status: 'problem',
          message: `${device.name} is locked with a passcode`,
          fix: 'unlock it; for unattended runs use a test phone without a passcode',
        },
  )
  if (device.platform === 'android') {
    checks.push({ status: 'ok', message: `Connected by ${device.connection === 'cable' ? 'cable' : 'Wi-Fi'}` })
    return checks
  }
  checks.push(
    device.developerMode
      ? { status: 'ok', message: 'Developer Mode is on' }
      : {
          status: 'problem',
          message: 'Developer Mode is off',
          fix: 'phone: Settings > Privacy & Security > Developer Mode',
        },
  )
  const needing = tools.filter((tool) => tool.needsUsbmux).map((tool) => tool.name)
  if (needing.length) {
    const listed = await isInUsbmux(device.udid)
    checks.push(
      listed
        ? { status: 'ok', message: 'macOS lists the phone in usbmux' }
        : listed === false
          ? {
              status: 'problem',
              message: `macOS does not list the phone in usbmux, which ${needing.join(', ')} needs`,
              fix: USBMUX_FIX,
            }
          : {
              status: 'warning',
              message: 'usbmux did not answer, so the farm cannot tell whether it lists the phone',
              fix: 'if an agent runs this in a command sandbox, run it outside the sandbox',
            },
    )
  }
  const network = device.connection === 'cable' ? undefined : await currentNetwork()
  if (device.connection === 'cable') {
    checks.push({ status: 'ok', message: 'Connected by cable; the test agent stays closed to the network' })
  } else if (isNetworkAllowed(config, network)) {
    checks.push({
      status: 'warning',
      message: "Connected over Wi-Fi; runs open the test agent's port to this network",
      fix: 'use a trusted network, or a cable',
    })
  } else {
    checks.push({
      status: 'problem',
      message: "Connected over Wi-Fi, without consent to open the test agent's port",
      fix: network
        ? `connect a cable, or ask the owner of this Mac and, only if they agree, run "farm wifi allow --network ${network.id}"`
        : 'connect a cable: this network cannot be identified, so it cannot be allowed',
    })
  }
  return checks
}

export async function doctor(wanted?: string, platform?: Platform): Promise<Check[]> {
  const config = loadConfig()
  const checks: Check[] = []

  for (const tool of tools) {
    const version = await tool.version()
    if (!version) {
      checks.push({
        status: 'problem',
        message: `${tool.name} is not installed`,
        fix: `npm install -g --ignore-scripts ${tool.name}@${tool.testedVersion}`,
      })
    } else if (version !== tool.testedVersion) {
      checks.push({ status: 'warning', message: `${tool.name} ${version} was not tested, ${tool.testedVersion} was` })
    } else {
      checks.push({ status: 'ok', message: `${tool.name} ${version}` })
    }
  }

  const found = await findDevices(config, platform)
  const matching = wanted ? found.devices.filter((d) => [d.udid, d.address, d.name].includes(wanted)) : found.devices
  // With no phone to look at, check the iPhone side of the Mac, as that needs the most setup.
  const platforms = new Set<Platform>(matching.length ? matching.map((d) => d.platform) : [platform ?? 'ios'])

  if (platforms.has('ios')) {
    const identities = await capture('security', ['find-identity', '-v', '-p', 'codesigning'])
    checks.push(
      /[1-9]\d* valid identities found/.test(identities.stdout)
        ? { status: 'ok', message: 'This Mac has a code signing certificate' }
        : { status: 'problem', message: 'This Mac has no code signing certificate', fix: 'Xcode > Settings > Accounts' },
    )
  }
  if (platforms.has('android') && !findAapt()) {
    checks.push({
      status: 'problem',
      message: 'aapt2 was not found, which "farm run" needs to read an APK',
      fix: 'install the Android build tools or set ANDROID_HOME',
    })
  }

  // A platform that cannot be asked is only a problem when there is no phone to use.
  for (const error of found.errors) {
    checks.push({ status: matching.length ? 'warning' : 'problem', message: error.message })
  }
  if (matching.length === 0 && found.errors.length === 0) {
    checks.push({ status: 'problem', message: wanted ? `no paired device "${wanted}"` : 'no paired phone found' })
  }
  for (const device of matching) checks.push(...(await checkDevice(device, config)))

  return [...checks, ...[...platforms].flatMap((p) => MANUAL[p])]
}
