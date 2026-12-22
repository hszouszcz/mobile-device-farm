import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { capture } from '../process.js'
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
  [/Developer Mode off/i, 'Turn on Settings > Privacy & Security > Developer Mode on the phone.'],
  [/iPhone is locked/i, 'Unlock the phone.'],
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

function readHierarchies(reportDir: string): Node[][] {
  let files: string[]
  try {
    files = readdirSync(reportDir, { recursive: true, encoding: 'utf8' })
  } catch {
    return []
  }
  return files
    .filter((file) => file.endsWith('-hierarchy.json'))
    .flatMap((file) => {
      try {
        return [(JSON.parse(readFileSync(join(reportDir, file), 'utf8')) as { nodes: Node[] }).nodes ?? []]
      } catch {
        return []
      }
    })
}

export const maestroRunner: Tool = {
  name: 'maestro-runner',
  command: 'maestro-runner',
  testedVersion: '1.1.31',
  opensPortOverWifi: true,
  deviceProcess: 'DevicelabIOSAgentUITests-Runner',

  async version() {
    const { code, stdout } = await capture('maestro-runner', ['--version'])
    return code === 0 ? (/\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? 'unknown') : undefined
  },

  build({ device, app, flows, env, reportDir }) {
    const variables = Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`])
    return {
      args: [
        '--platform', 'ios', '--device', device.udid, '--team-id', app.teamId, '--app-file', app.path,
        'test', '--output', reportDir, ...variables, ...flows,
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
    return [...new Set([...known, ...windows])]
  },
}
