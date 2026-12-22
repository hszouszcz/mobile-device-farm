import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url))
export const UDID = '00000000-0000000000000001'

export interface Phone {
  udid: string
  name: string
  transport?: 'wired' | 'localNetwork'
  locked: boolean
  reachable: boolean
  developerMode: boolean
}

// Stands in for xcrun devicectl, with the JSON structure of Xcode 27.
const XCRUN = `
const fs = require('fs'), path = require('path')
const root = path.dirname(__dirname), args = process.argv.slice(3)
const phones = JSON.parse(fs.readFileSync(root + '/phones.json', 'utf8'))
const after = (name) => args[args.indexOf(name) + 1]
const reply = (result) => fs.writeFileSync(after('--json-output'), JSON.stringify({ result }))
if (args[0] === 'list') {
  reply({ devices: phones.map((p) => ({
    connectionProperties: { pairingState: 'paired', transportType: p.transport },
    deviceProperties: { name: p.name, osVersionNumber: '27.0', developerModeStatus: p.developerMode ? 'enabled' : 'disabled' },
    hardwareProperties: { udid: p.udid, platform: 'iOS', reality: 'physical', marketingName: 'iPhone 13 mini' },
  })).concat({ hardwareProperties: { udid: 'SIM', platform: 'iOS', reality: 'simulated' } }) })
} else {
  const phone = phones.find((p) => p.udid === after('--device'))
  if (!phone.reachable) process.exit(1)
  if (args.includes('lockState')) reply({ passcodeRequired: phone.locked })
  if (args.includes('processes')) reply({ runningProcesses: [
    { processIdentifier: 1, executable: 'file:///sbin/launchd' },
    { processIdentifier: 42, executable: 'file:///x/DevicelabIOSAgentUITests-Runner.app/DevicelabIOSAgentUITests-Runner' },
  ] })
  if (args.includes('terminate')) { fs.appendFileSync(root + '/killed.log', after('--pid') + '\\n'); reply({}) }
}`

// Stands in for the test tool. FAKE selects what it does.
const RUNNER = `
const fs = require('fs'), path = require('path')
const root = path.dirname(__dirname), args = process.argv.slice(2)
if (args[0] === '--version') { console.log('maestro-runner 1.1.31'); process.exit() }
const log = (event) => fs.appendFileSync(root + '/runs.log', JSON.stringify({
  event, id: process.env.RUN_ID, pid: process.pid, args, bind: process.env.DEVICELAB_IOS_AGENT_BIND }) + '\\n')
log('start')
process.on('SIGTERM', () => { log('stopped'); process.exit(1) })
const mode = process.env.FAKE
if (mode === 'hang') setInterval(() => {}, 1000)
else setTimeout(() => {
  if (mode === 'prompt') {
    const dir = args[args.indexOf('--output') + 1] + '/run/assets'
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(dir + '/cmd-000-hierarchy.json', JSON.stringify({ nodes: [
      { type: 'Window', identifier: 'SBTransientOverlayWindow' }, { type: 'ScrollView', identifier: 'ATT Prompt' },
      { type: 'Button', identifier: 'Reject Button', label: 'Odmów' } ] }))
  }
  if (mode === 'automation') console.error('(Underlying Error: Timed out while enabling automation mode.)')
  log('end')
  process.exit(mode ? 1 : 0)
}, 200)`

export interface Finished {
  code: number | null
  stdout: string
  stderr: string
}

/** A temporary Mac with fake Apple and test tools; only lockf, ps and plutil are real. */
export class FakeMac {
  readonly root = mkdtempSync(join(tmpdir(), 'device-farm-test-'))
  readonly flow = join(this.root, 'flow.yaml')

  constructor(...phones: Partial<Phone>[]) {
    mkdirSync(join(this.root, 'bin'))
    this.script('xcrun', XCRUN)
    this.script('maestro-runner', RUNNER)
    this.script('codesign', `console.error('TeamIdentifier=ABCDE12345')`)
    this.script('security', `console.log('     1 valid identities found')`)
    writeFileSync(this.flow, '')
    this.setPhones(...(phones.length ? phones : [{}]))
  }

  private script(name: string, source: string) {
    const file = join(this.root, 'bin', name)
    writeFileSync(file, `#!${process.execPath}\n${source}`)
    chmodSync(file, 0o755)
  }

  setPhones(...phones: Partial<Phone>[]) {
    const defaults: Phone = {
      udid: UDID, name: 'Test phone', transport: 'wired', locked: false, reachable: true, developerMode: true,
    }
    writeFileSync(join(this.root, 'phones.json'), JSON.stringify(phones.map((p) => ({ ...defaults, ...p }))))
  }

  config(config: object) {
    mkdirSync(join(this.root, 'home'), { recursive: true })
    writeFileSync(join(this.root, 'home', 'config.json'), JSON.stringify(config))
  }

  app(bundleId = 'com.example.dev', files: string[] = []): string {
    const app = join(this.root, `${bundleId}.app`)
    mkdirSync(app, { recursive: true })
    writeFileSync(
      join(app, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>`,
    )
    for (const file of files) mkdirSync(join(app, file), { recursive: true })
    return app
  }

  start(args: string[], env: Record<string, string> = {}): { child: ChildProcess; done: Promise<Finished> } {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: this.root,
      env: {
        PATH: `${join(this.root, 'bin')}:/usr/bin:/bin`,
        TMPDIR: tmpdir(),
        DEVICE_FARM_HOME: join(this.root, 'home'),
        ...env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    return { child, done: new Promise((r) => child.on('close', (code) => r({ code, stdout, stderr }))) }
  }

  farm(args: string[], env?: Record<string, string>): Promise<Finished> {
    return this.start(args, env).done
  }

  run(args: string[] = [], env?: Record<string, string>) {
    return this.start(['run', '--app', this.app(), ...args, this.flow], env)
  }

  runs(): { event: string; id?: string; pid: number; args: string[]; bind?: string }[] {
    return this.lines('runs.log').map((line) => JSON.parse(line))
  }

  lines(name: string): string[] {
    const file = join(this.root, name)
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []
  }
}

export async function until(condition: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !condition(); await new Promise((r) => setTimeout(r, 25))) {
    if (Date.now() > end) throw new Error('timed out waiting for a condition')
  }
}
