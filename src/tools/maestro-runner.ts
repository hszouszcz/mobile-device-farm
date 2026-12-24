import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { adbEnv } from '../android.js'
import { capture } from '../process.js'
import { USBMUX_FIX } from '../usbmux.js'
import type { Tool } from './tool.js'

interface Node {
  type?: string
  identifier?: string
  label?: string
}

/** Failures seen on real phones, and what fixed them. */
const KNOWN_FAILURES: [RegExp, string][] = [
  [
    /no signed-in Apple account|No Accounts/i,
    "Xcode has no Apple account for the app's team. Sign in under Xcode > Settings > Accounts.",
  ],
  [
    /Build input file cannot be found: .*\.mobileprovision/i,
    'Xcode was still creating the signing profiles. Run the same command once more.',
  ],
  [
    /Timed out while enabling automation mode/i,
    'The phone did not allow UI automation. Turn on Settings > Developer > Enable UI Automation, unlock the phone, and enter the passcode if it asks.',
  ],
  [
    /xcodebuild printed nothing for/i,
    'The agent may have started but could not be reached. Check the cable, or that the phone and this Mac are on the same Wi-Fi.',
  ],
  [/not found over usbmux/i, `macOS does not list the phone in usbmux. To fix it, ${USBMUX_FIX}.`],
  [/Developer Mode off/i, 'Turn on Settings > Privacy & Security > Developer Mode on the phone.'],
  [/iPhone is locked/i, 'Unlock the phone.'],
  [
    /INSTALL_FAILED_UPDATE_INCOMPATIBLE/,
    'The phone has this app signed with another key. Uninstall it from the phone, then run again.',
  ],
  [
    /INSTALL_FAILED_USER_RESTRICTED/,
    'The phone refused to install over USB. In Developer options turn on "Install via USB" (or allow the prompt on the phone).',
  ],
  [/INSTALL_FAILED_INSUFFICIENT_STORAGE/, 'The phone is out of storage.'],
  [/INSTALL_FAILED_NO_MATCHING_ABIS/, "The APK has no native code for the phone's processor."],
  [/INSTALL_FAILED_VERSION_DOWNGRADE/, 'The phone has a newer version of the app. Uninstall it from the phone.'],
]

function systemWindow(nodes: Node[]): string | undefined {
  // iOS keeps these identifiers in English whatever the phone's language is.
  if (nodes.some((node) => node.identifier === 'ATT Prompt')) {
    return 'The system tracking prompt covered the app. Turn off Settings > Privacy & Security > Tracking > Allow Apps to Request to Track.'
  }
  const overlay = nodes.some((node) => node.identifier === 'SBTransientOverlayWindow' || node.type === 'Alert')
  if (!overlay) return undefined
  const buttons = nodes.filter((node) => node.type === 'Button' && node.label).map((node) => `"${node.label}"`)
  return `A system window or alert was on the screen. Its buttons: ${buttons.join(', ') || 'none'}.`
}

/** Android dumps the screen as XML. Its resource IDs are the same in every language. */
function androidWindow(xml: string): string | undefined {
  const prompt = /resource-id="com\.(google\.)?android\.permissioncontroller:/.test(xml)
  const crash = /resource-id="android:id\/aerr_/.test(xml)
  if (!prompt && !crash) return undefined
  const buttons = [...xml.matchAll(/<node\b[^>]*>/g)]
    .filter(([node]) => /class="[^"]*Button"/.test(node))
    .flatMap(([node]) => /\stext="([^"]+)"/.exec(node)?.[1] ?? [])
    .map((label) => `"${label}"`)
  const what = crash ? 'A crash or "not responding" dialog' : 'A system permission prompt'
  return `${what} was on the screen. Its buttons: ${buttons.join(', ') || 'none'}.`
}

function androidWindows(reportDir: string): string[] {
  return reportFiles(reportDir, '-hierarchy.xml').flatMap((file) => androidWindow(file) ?? [])
}

function reportFiles(reportDir: string, suffix: string): string[] {
  let files: string[]
  try {
    files = readdirSync(reportDir, { recursive: true, encoding: 'utf8' })
  } catch {
    return []
  }
  return files
    .filter((file) => file.endsWith(suffix))
    .flatMap((file) => {
      try {
        return [readFileSync(join(reportDir, file), 'utf8')]
      } catch {
        return []
      }
    })
}

function readHierarchies(reportDir: string): Node[][] {
  return reportFiles(reportDir, '-hierarchy.json').flatMap((text) => {
    try {
      return [(JSON.parse(text) as { nodes: Node[] }).nodes ?? []]
    } catch {
      return []
    }
  })
}

export const maestroRunner: Tool = {
  name: 'maestro-runner',
  command: 'maestro-runner',
  testedVersion: '1.1.31',
  // The Android agent listens only on the phone's loopback and is reached through adb.
  opensPortOverWifi: ['ios'],
  needsUsbmux: true,
  deviceProcesses: {
    ios: ['DevicelabIOSAgentUITests-Runner'],
    android: ['dev.devicelab.driver.android.test', 'dev.devicelab.driver.android'],
  },

  async version() {
    const { code, stdout } = await capture('maestro-runner', ['--version'])
    return code === 0 ? (/\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? 'unknown') : undefined
  },

  build({ device, app, flows, env, reportDir }): { args: string[]; env: Record<string, string> } {
    const variables = Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`])
    const test = ['--app-file', app.path, 'test', '--output', reportDir, ...variables, ...flows]
    if (device.platform === 'android') {
      return {
        args: ['--platform', 'android', '--device', device.address, ...test],
        env: { MAESTRO_RUNNER_NO_TELEMETRY: '1', ...adbEnv() },
      }
    }
    return {
      args: [
        '--platform', 'ios', '--device', device.address, '--team-id', app.teamId!, ...test,
      ],
      env: {
        MAESTRO_RUNNER_NO_TELEMETRY: '1',
        // The agent listens on the phone's loopback, which only a cable reaches.
        // Set in both cases, so that an inherited value cannot open the port.
        DEVICELAB_IOS_AGENT_BIND: device.connection === 'cable' ? '' : 'any',
      },
    }
  },

  diagnose(reportDir, output) {
    const known = KNOWN_FAILURES.filter(([pattern]) => pattern.test(output)).map(([, advice]) => advice)
    const windows = readHierarchies(reportDir).flatMap((nodes) => systemWindow(nodes) ?? [])
    return [...new Set([...known, ...windows, ...androidWindows(reportDir)])]
  },
}
