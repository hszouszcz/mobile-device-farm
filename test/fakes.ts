import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url))
export const NETWORK = 'aaaa000011112222'
export const UDID = '00000000-0000000000000001'

export interface Android {
  /** What adb calls the phone: its serial number, or an address over Wi-Fi. */
  address: string
  serial: string
  state: 'device' | 'unauthorized'
  locked: boolean
  emulator: boolean
}

export interface Phone {
  udid: string
  name: string
  transport?: 'wired' | 'localNetwork'
  locked: boolean
  reachable: boolean
  developerMode: boolean
  /** Whether usbmuxd lists the phone. */
  usbmux: boolean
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

// Stands in for adb and records what changes the phone.
const ADB = `
const fs = require('fs'), path = require('path')
const root = path.dirname(__dirname), args = process.argv.slice(2)
const phones = JSON.parse(fs.readFileSync(root + '/android.json', 'utf8'))
if (args[0] === 'devices') {
  console.log('List of devices attached')
  for (const p of phones) console.log(p.address + '\\t' + p.state)
  process.exit()
}
const phone = phones.find((p) => p.address === args[1])
if (!phone) process.exit(1)
if (args[2] === 'get-state') { console.log(phone.state); process.exit() }
const command = args.slice(3).join(' ')
if (command === 'getprop') console.log([
  ['ro.serialno', phone.serial], ['ro.product.manufacturer', 'Google'], ['ro.product.model', 'Pixel 8'],
  ['ro.build.version.release', '16'], ['ro.boot.qemu', phone.emulator ? '1' : '0'],
].map(([k, v]) => '[' + k + ']: [' + v + ']').join('\\n'))
else if (command === 'dumpsys window policy') console.log('  KeyguardServiceDelegate\\n      showing=' + phone.locked)
else if (command.startsWith('pm path')) console.log('package:/data/app/base.apk')
else {
  if (command.startsWith('pm clear')) console.log('Success')
  fs.appendFileSync(root + '/adb.log', command + '\\n')
}`

// Stands in for aapt2: the package name of a fake APK is its file name.
const AAPT = `console.log("package: name='" + require('path').basename(process.argv[4], '.apk') + "' versionCode='1'")`

// Stands in for the system's network state.
const SCUTIL = `
const fs = require('fs'), path = require('path')
const profile = fs.readFileSync(path.dirname(__dirname) + '/network', 'utf8')
const key = fs.readFileSync(0, 'utf8')
if (key.includes('Global/IPv4')) console.log('<dictionary> {\\n  PrimaryInterface : en0\\n  Router : 192.168.1.1\\n}')
else if (profile) console.log('<dictionary> {\\n  ProfileID : ' + profile + '\\n}')`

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
  if (mode === 'permission') {
    const dir = args[args.indexOf('--output') + 1] + '/run/assets'
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(dir + '/cmd-000-hierarchy.xml',
      '<hierarchy><node class="android.widget.Button" resource-id="com.android.permissioncontroller:id/permission_allow_button" text="Zezwól" /></hierarchy>')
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
    this.script('adb', ADB)
    this.script('aapt2', AAPT)
    this.setAndroids()
    this.script('scutil', SCUTIL)
    this.setNetwork(NETWORK)
    this.script('codesign', `console.error('TeamIdentifier=ABCDE12345')`)
    this.script('security', `console.log('     1 valid identities found')`)
    writeFileSync(this.flow, '')
    this.setPhones(...(phones.length ? phones : [{}]))
    this.serveUsbmux()
  }

  /** Stands in for usbmuxd, which on some macOS versions leaves out the dash in the UDID. */
  private serveUsbmux() {
    const server = createServer((socket) => {
      socket.on('error', () => {})
      socket.once('data', () => {
        const phones: Phone[] = JSON.parse(readFileSync(join(this.root, 'phones.json'), 'utf8'))
        const devices = phones
          .filter((p) => p.usbmux)
          .map((p) => `<dict><key>SerialNumber</key>\n<string>${p.udid.replace('-', '')}</string></dict>`)
        const reply = Buffer.from(`<plist><dict><key>DeviceList</key>\n<array>${devices.join('')}</array></dict></plist>`)
        const header = Buffer.alloc(16)
        header.writeUInt32LE(16 + reply.length, 0)
        // In two parts, as a real socket may deliver it.
        socket.write(Buffer.concat([header, reply.subarray(0, 10)]))
        setTimeout(() => socket.write(reply.subarray(10)), 20)
      })
    })
    server.listen(join(this.root, 'usbmuxd'))
    server.unref()
  }

  private script(name: string, source: string) {
    const file = join(this.root, 'bin', name)
    writeFileSync(file, `#!${process.execPath}\n${source}`)
    chmodSync(file, 0o755)
  }

  setPhones(...phones: Partial<Phone>[]) {
    const defaults: Phone = {
      udid: UDID, name: 'Test phone', transport: 'wired', locked: false, reachable: true, developerMode: true, usbmux: true,
    }
    writeFileSync(join(this.root, 'phones.json'), JSON.stringify(phones.map((p) => ({ ...defaults, ...p }))))
  }

  setAndroids(...phones: Partial<Android>[]) {
    const defaults: Android = { address: 'SERIAL1', serial: 'SERIAL1', state: 'device', locked: false, emulator: false }
    writeFileSync(join(this.root, 'android.json'), JSON.stringify(phones.map((p) => ({ ...defaults, ...p }))))
  }

  apk(packageName = 'com.example.dev', files: string[] = []): string {
    const apk = join(this.root, `${packageName}.apk`)
    const content = mkdtempSync(join(this.root, 'apk-'))
    for (const file of ['AndroidManifest.xml', ...files]) {
      mkdirSync(dirname(join(content, file)), { recursive: true })
      writeFileSync(join(content, file), '')
    }
    execFileSync('/usr/bin/zip', ['-qr', apk, '.'], { cwd: content })
    return apk
  }

  /** The Wi-Fi profile of this Mac; empty on a VPN or Ethernet. */
  setNetwork(id: string) {
    writeFileSync(join(this.root, 'network'), id)
  }

  /** The stored consent for one network. */
  allow(id = NETWORK) {
    this.config({ allowedNetworks: [{ id, router: '192.168.1.1', since: '2026-01-01T00:00:00.000Z' }] })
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
        DEVICE_FARM_USBMUXD: join(this.root, 'usbmuxd'),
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

  /** Runs the farm in a pseudo-terminal and types one answer, as a person would. */
  terminal(args: string[], answer: string): Promise<Finished> {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
    const command = [process.execPath, CLI, ...args].map(quote).join(' ')
    const child = spawn('/bin/sh', ['-c', `{ sleep 2; echo ${quote(answer)}; sleep 4; } | /usr/bin/script -q /dev/null ${command}`], {
      cwd: this.root,
      env: {
        PATH: `${join(this.root, 'bin')}:/usr/bin:/bin`,
        TMPDIR: tmpdir(),
        DEVICE_FARM_HOME: join(this.root, 'home'),
        DEVICE_FARM_USBMUXD: join(this.root, 'usbmuxd'),
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    return new Promise((r) => child.on('close', (code) => r({ code, stdout, stderr })))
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
