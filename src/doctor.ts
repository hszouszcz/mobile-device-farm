import { loadConfig, type Config } from './config.js'
import { FarmError } from './errors.js'
import { listDevices, lockState, selectDevice, type Device } from './ios.js'
import { capture } from './process.js'
import { tools } from './tools/index.js'

export interface Check {
  /** `manual`: the farm cannot read this, so a person has to check it. */
  status: 'ok' | 'warning' | 'problem' | 'manual'
  message: string
  fix?: string
}

/** Settings that cannot be read from the Mac. Each one stopped a real run. */
const MANUAL: Check[] = [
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
]

async function checkDevice(listed: Device, config: Config): Promise<Check[]> {
  const checks: Check[] = []
  const state = await lockState(listed.udid)
  // devicectl knows the connection only after it has reached the phone.
  const device = selectDevice(await listDevices(config), listed.udid)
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
  checks.push(
    device.developerMode
      ? { status: 'ok', message: 'Developer Mode is on' }
      : {
          status: 'problem',
          message: 'Developer Mode is off',
          fix: 'phone: Settings > Privacy & Security > Developer Mode',
        },
  )
  if (device.connection === 'cable') {
    checks.push({ status: 'ok', message: 'Connected by cable; the test agent stays closed to the network' })
  } else if (config.allowLanAgent) {
    checks.push({
      status: 'warning',
      message: "Connected over Wi-Fi; runs open the test agent's port to this network",
      fix: 'use a trusted network, or a cable',
    })
  } else {
    checks.push({
      status: 'problem',
      message: "Connected over Wi-Fi, without consent to open the test agent's port",
      fix: 'connect a cable, or see "Wi-Fi" in docs/prepare-iphone.md',
    })
  }
  return checks
}

export async function doctor(wanted?: string): Promise<Check[]> {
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

  const identities = await capture('security', ['find-identity', '-v', '-p', 'codesigning'])
  checks.push(
    /[1-9]\d* valid identities found/.test(identities.stdout)
      ? { status: 'ok', message: 'This Mac has a code signing certificate' }
      : { status: 'problem', message: 'This Mac has no code signing certificate', fix: 'Xcode > Settings > Accounts' },
  )

  try {
    const devices = await listDevices(config)
    checks.push({ status: 'ok', message: 'devicectl works' })
    checks.push(...(await checkDevice(selectDevice(devices, wanted), config)))
  } catch (error) {
    if (!(error instanceof FarmError)) throw error
    checks.push({ status: 'problem', message: error.message })
  }
  return [...checks, ...MANUAL]
}
