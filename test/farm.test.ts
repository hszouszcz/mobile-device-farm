import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { FakeMac, NETWORK, UDID, until } from './fakes.js'

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('run', { concurrency: true }, () => {
  it('runs the tool on the phone with its port closed when a cable is connected', async () => {
    const mac = new FakeMac()
    const { code, stdout } = await mac.run(['--json', '--env', 'A=b=c'], { DEVICELAB_IOS_AGENT_BIND: 'any' }).done
    assert.equal(code, 0)
    const result = JSON.parse(stdout)
    assert.equal(result.status, 'passed')
    assert.equal(result.connection, 'cable')
    const [start] = mac.runs()
    assert.equal(start!.bind, '')
    assert.deepEqual(start!.args, [
      '--platform', 'ios', '--device', UDID, '--team-id', 'ABCDE12345', '--app-file', mac.app(),
      'test', '--output', result.reportDir, '--env', 'A=b=c', mac.flow,
    ])
  })

  it('refuses to open the port over Wi-Fi without consent', async () => {
    const mac = new FakeMac({ transport: 'localNetwork' })
    const { code, stderr } = await mac.run().done
    assert.equal(code, 2)
    assert.match(stderr, /Wi-Fi network/)
    assert.deepEqual(mac.runs(), [])
  })

  it('treats an unknown connection like Wi-Fi', async () => {
    const mac = new FakeMac({ transport: undefined })
    assert.equal((await mac.run().done).code, 2)
    assert.deepEqual(mac.runs(), [])
  })

  it('opens the port over Wi-Fi with consent', async () => {
    const mac = new FakeMac({ transport: 'localNetwork' })
    mac.allow()
    assert.equal((await mac.run().done).code, 0)
    assert.equal(mac.runs()[0]!.bind, 'any')
  })

  it('does not start on a locked or unreachable phone', async () => {
    for (const phone of [{ locked: true }, { reachable: false }]) {
      const mac = new FakeMac(phone)
      assert.equal((await mac.run().done).code, 3)
      assert.deepEqual(mac.runs(), [])
    }
  })

  it('does not start on a phone that usbmux does not list', async () => {
    const mac = new FakeMac({ transport: 'localNetwork', usbmux: false })
    mac.allow()
    const { code, stderr } = await mac.run().done
    assert.equal(code, 3)
    assert.match(stderr, /usbmux.*connect a cable/)
    assert.deepEqual(mac.runs(), [])
  })

  it('starts when usbmux cannot be asked', async () => {
    const mac = new FakeMac()
    assert.equal((await mac.run([], { DEVICE_FARM_USBMUXD: join(mac.root, 'missing') }).done).code, 0)
  })

  it('ends the test agent on the phone before and after a run, and nothing else', async () => {
    const mac = new FakeMac()
    await mac.run().done
    assert.deepEqual(mac.lines('killed.log'), ['42', '42'])
  })

  it('refuses bad requests before touching the phone', async () => {
    const mac = new FakeMac()
    const cases: [string[], RegExp][] = [
      [['--app', mac.app('com.example'), mac.flow], /refusing to run com\.example/],
      [['--app', mac.app('com.example.debug', ['Frameworks/React.framework']), mac.flow], /no embedded JavaScript/],
      [['--app', mac.app(), 'missing.yaml'], /no test file at missing\.yaml/],
      [['--app', mac.app()], /no test files given/],
      [['--app', 'missing.app', mac.flow], /no iOS app bundle/],
      [['--app', mac.app(), '--tool', 'other', mac.flow], /unknown tool/],
      [['--app', mac.app(), '--run-timeout', 'soon', mac.flow], /whole number/],
    ]
    for (const [args, message] of cases) {
      const { code, stderr } = await mac.farm(['run', ...args])
      assert.equal(code, 2, args.join(' '))
      assert.match(stderr, message)
    }
    assert.deepEqual(mac.runs(), [])
  })

  it('explains a system prompt that covered the app, in any language', async () => {
    const { code, stdout } = await new FakeMac().run(['--json'], { FAKE: 'prompt' }).done
    assert.equal(code, 1)
    const { status, hints } = JSON.parse(stdout)
    assert.equal(status, 'failed')
    assert.equal(hints.length, 1)
    assert.match(hints[0], /tracking prompt/)
  })

  it('explains a known failure of the tool', async () => {
    const { stdout } = await new FakeMac().run([], { FAKE: 'automation' }).done
    assert.match(stdout, /Hint: .*Enable UI Automation/)
  })
})

describe('queue', { concurrency: true }, () => {
  it('serves parallel runs one at a time, in order', async () => {
    const mac = new FakeMac()
    const ids = ['1', '2', '3', '4', '5']
    const first = mac.run([], { RUN_ID: ids[0]! })
    await until(() => mac.runs().length > 0)
    const rest = []
    for (const id of ids.slice(1)) {
      rest.push(mac.run([], { RUN_ID: id }).done)
      await new Promise((r) => setTimeout(r, 400))
    }
    const codes = (await Promise.all([first.done, ...rest])).map((r) => r.code)
    assert.deepEqual(codes, [0, 0, 0, 0, 0])
    assert.deepEqual(
      mac.runs().map((r) => `${r.id} ${r.event}`),
      ids.flatMap((id) => [`${id} start`, `${id} end`]),
    )
  })

  it('gives up when the phone stays busy, and says who uses it', async () => {
    const mac = new FakeMac()
    const holder = mac.run([], { FAKE: 'hang' })
    await until(() => mac.runs().length > 0)
    const waiting = await mac.run(['--queue-timeout', '0']).done
    assert.equal(waiting.code, 75)
    assert.match(waiting.stderr, /used by "farm run/)
    const [device] = JSON.parse((await mac.farm(['devices', '--json'])).stdout)
    assert.equal(device.busy, true)
    holder.child.kill('SIGTERM')
    await holder.done
  })

  it('stops the tool and frees the phone when it is interrupted', async () => {
    const mac = new FakeMac()
    const run = mac.run([], { FAKE: 'hang' })
    await until(() => mac.runs().length > 0)
    run.child.kill('SIGTERM')
    assert.equal((await run.done).code, 143)
    assert.equal(mac.runs().at(-1)!.event, 'stopped')
    assert.equal((await mac.run(['--queue-timeout', '0']).done).code, 0)
  })

  it('stops the tool that a killed run left behind', async () => {
    const mac = new FakeMac()
    const run = mac.run([], { FAKE: 'hang', RUN_ID: 'killed' })
    await until(() => mac.runs().length > 0 && mac.lines('home/locks/' + UDID + '.json').join().includes('tool'))
    run.child.kill('SIGKILL')
    const { pid } = mac.runs()[0]!
    assert.equal(isRunning(pid), true)
    assert.equal((await mac.run(['--queue-timeout', '5'], { RUN_ID: 'next' }).done).code, 0)
    assert.deepEqual(
      mac.runs().map((r) => `${r.id} ${r.event}`),
      ['killed start', 'killed stopped', 'next start', 'next end'],
    )
  })

  it('ends a run that takes too long', async () => {
    const { code, stdout } = await new FakeMac().run(['--json', '--run-timeout', '1'], { FAKE: 'hang' }).done
    assert.equal(code, 124)
    assert.equal(JSON.parse(stdout).status, 'timeout')
  })
})

describe('exec', () => {
  it('passes the phone to any command and returns its exit code', async () => {
    const script = 'echo "$DEVICE_FARM_UDID $DEVICE_FARM_PLATFORM $DEVICE_FARM_CONNECTION $1"; exit 7'
    const { code, stdout } = await new FakeMac().farm(['exec', '--', 'sh', '-c', script, 'sh', '--json'])
    assert.equal(code, 7)
    assert.match(stdout, new RegExp(`${UDID} ios cable --json`))
  })

  it('asks which phone to use when there are several', async () => {
    const mac = new FakeMac({}, { udid: 'SECOND', name: 'Other' })
    const { code, stderr } = await mac.farm(['exec', '--', 'true'])
    assert.equal(code, 2)
    assert.match(stderr, /Test phone .*Other/)
    const chosen = await mac.farm(['exec', '--device', 'Other', '--', 'sh', '-c', 'echo $DEVICE_FARM_UDID'])
    assert.match(chosen.stdout, /SECOND/)
  })
})

describe('android', { concurrency: true }, () => {
  const android = (mac: FakeMac, args: string[] = [], env?: Record<string, string>) =>
    mac.farm(['run', '--json', '--app', mac.apk(), ...args, mac.flow], env)

  it('erases the app data and runs the tool on the Android phone, not the iPhone', async () => {
    const mac = new FakeMac()
    mac.setAndroids({})
    const { code, stdout } = await android(mac)
    assert.equal(code, 0, stdout)
    assert.deepEqual(mac.runs()[0]!.args, [
      '--platform', 'android', '--device', 'SERIAL1', '--app-file', mac.apk(),
      'test', '--output', JSON.parse(stdout).reportDir, mac.flow,
    ])
    const actions = mac.lines('adb.log')
    assert.ok(actions.includes('pm clear com.example.dev'))
    assert.equal(actions.filter((a) => a === 'am force-stop dev.devicelab.driver.android').length, 2)
  })

  it('needs no consent over Wi-Fi, and queues the phone by its serial number', async () => {
    const mac = new FakeMac()
    mac.setAndroids({ address: '192.168.1.7:5555' })
    const { code, stdout } = await android(mac)
    assert.equal(code, 0, stdout)
    assert.equal(JSON.parse(stdout).connection, 'wifi')
    const [device] = JSON.parse((await mac.farm(['devices', '--json', '--platform', 'android'])).stdout)
    assert.equal(device.udid, 'SERIAL1')
    assert.equal(device.address, '192.168.1.7:5555')
  })

  it('lists a phone once, preferring the cable, and leaves out emulators', async () => {
    const mac = new FakeMac()
    mac.setAndroids(
      { address: '192.168.1.7:5555' },
      {},
      { address: 'emulator-5554', serial: 'EMU' },
      { address: '127.0.0.1:5555', serial: 'EMU2', emulator: true },
    )
    const devices = JSON.parse((await mac.farm(['devices', '--json', '--platform', 'android'])).stdout)
    assert.deepEqual(devices.map((d: { address: string }) => d.address), ['SERIAL1'])
  })

  it('does not start on a locked or unauthorized phone', async () => {
    for (const phone of [{ locked: true }, { state: 'unauthorized' as const }]) {
      const mac = new FakeMac()
      mac.setAndroids(phone)
      assert.equal((await android(mac)).code, 3)
      assert.deepEqual(mac.runs(), [])
    }
  })

  it('refuses a production app and a React Native app without its JavaScript', async () => {
    const mac = new FakeMac()
    mac.setAndroids({})
    const cases: [string, RegExp][] = [
      [mac.apk('com.example'), /refusing to run com\.example/],
      [mac.apk('com.example.debug', ['lib/arm64-v8a/libhermes.so']), /no embedded JavaScript/],
    ]
    for (const [apk, message] of cases) {
      const { code, stderr } = await mac.farm(['run', '--app', apk, mac.flow])
      assert.equal(code, 2)
      assert.match(stderr, message)
    }
    assert.deepEqual(mac.lines('adb.log'), [])
  })

  it('explains a permission prompt that covered the app', async () => {
    const mac = new FakeMac()
    mac.setAndroids({})
    const { stdout } = await android(mac, [], { FAKE: 'permission' })
    assert.match(JSON.parse(stdout).hints[0], /permission prompt.*"Zezwól"/)
  })

  it('gives the phone to any command, chosen by platform', async () => {
    const mac = new FakeMac()
    mac.setAndroids({})
    assert.equal((await mac.farm(['exec', '--', 'true'])).code, 2)
    const script = 'echo "$DEVICE_FARM_PLATFORM $DEVICE_FARM_UDID $ANDROID_SERIAL"'
    const { stdout } = await mac.farm(['exec', '--platform', 'android', '--', 'sh', '-c', script])
    assert.match(stdout, /android SERIAL1 SERIAL1/)
  })

  it('checks every phone in doctor', async () => {
    const mac = new FakeMac()
    mac.setAndroids({})
    const { code, stdout } = await mac.farm(['doctor', '--json'])
    assert.equal(code, 0, stdout)
    const messages = JSON.parse(stdout).map((check: { message: string }) => check.message).join('\n')
    assert.match(messages, /Test phone is reachable/)
    assert.match(messages, /Pixel 8 is reachable/)
  })
})

describe('wifi consent', { concurrency: true }, () => {
  const stored = (mac: FakeMac): string[] => {
    const text = mac.lines('home/config.json').join('\n')
    return text ? JSON.parse(text).allowedNetworks.map((n: { id: string }) => n.id) : []
  }

  it('without a terminal needs the network that the owner agreed to', async () => {
    const mac = new FakeMac()
    for (const args of [[], ['--network', '0000000000000000']]) {
      assert.equal((await mac.farm(['wifi', 'allow', ...args])).code, 2)
      assert.deepEqual(stored(mac), [])
    }
    assert.equal((await mac.farm(['wifi', 'allow', '--network', NETWORK, '--name', 'home'])).code, 0)
    assert.deepEqual(stored(mac), [NETWORK])
    assert.match((await mac.farm(['wifi'])).stdout, /: allowed\nAllowed: home/)
    await mac.farm(['wifi', 'forbid'])
    assert.deepEqual(stored(mac), [])
  })

  it('holds only on the network it was given for', async () => {
    const mac = new FakeMac({ transport: 'localNetwork' })
    mac.allow()
    mac.setNetwork('bbbb000011112222')
    const { code, stderr } = await mac.run().done
    assert.equal(code, 2)
    assert.match(stderr, /farm wifi allow --network bbbb000011112222/)
    mac.setNetwork('')
    assert.match((await mac.run().done).stderr, /cannot be identified/)
    assert.deepEqual(mac.runs(), [])
  })

  it('is asked for by a run in a terminal, for that run or for the network', async () => {
    const cases = [['n', 2, 0, []], ['o', 0, 1, []], ['a', 0, 1, [NETWORK]]] as const
    await Promise.all(
      cases.map(async ([answer, code, runs, networks]) => {
        const mac = new FakeMac({ transport: 'localNetwork' })
        const result = await mac.terminal(['run', '--app', mac.app(), mac.flow], answer)
        assert.equal(result.code, code, result.stdout)
        assert.match(result.stdout, /Allow it for Test phone on network/)
        assert.equal(mac.runs().filter((r) => r.event === 'start').length, runs)
        assert.deepEqual(stored(mac), networks)
      }),
    )
  })
})

describe('skill', () => {
  it('prints the instructions and links them for every agent, without replacing a folder', async () => {
    const mac = new FakeMac()
    assert.match((await mac.farm(['skill'])).stdout, /^---\nname: mobile-device-farm/)
    const env = { HOME: mac.root }
    for (let again = 0; again < 2; again++) assert.equal((await mac.farm(['skill', 'install'], env)).code, 0)
    for (const dir of ['.agents', '.claude']) {
      assert.ok(mac.lines(`${dir}/skills/mobile-device-farm/SKILL.md`).length > 0)
    }
    mkdirSync(join(mac.root, 'own', 'mobile-device-farm'), { recursive: true })
    const taken = await mac.farm(['skill', 'install', '--dir', join(mac.root, 'own')])
    assert.equal(taken.code, 2)
    assert.match(taken.stderr, /not a link/)
  })
})

describe('doctor', () => {
  it('passes a prepared phone and lists what a person has to check', async () => {
    const { code, stdout } = await new FakeMac().farm(['doctor', '--json'])
    assert.equal(code, 0)
    const statuses = JSON.parse(stdout).map((check: { status: string }) => check.status)
    assert.ok(statuses.includes('manual'))
    assert.ok(!statuses.includes('problem'))
  })

  it('reports a phone that usbmux does not list, and only warns when it cannot ask', async () => {
    const usbmux = async (mac: FakeMac, env?: Record<string, string>) => {
      const { code, stdout } = await mac.farm(['doctor', '--json'], env)
      const checks: { status: string; message: string }[] = JSON.parse(stdout)
      return [code, checks.find((check) => check.message.includes('usbmux'))?.status]
    }
    assert.deepEqual(await usbmux(new FakeMac({ usbmux: false })), [3, 'problem'])
    const mac = new FakeMac()
    assert.deepEqual(await usbmux(mac), [0, 'ok'])
    assert.deepEqual(await usbmux(mac, { DEVICE_FARM_USBMUXD: join(mac.root, 'missing') }), [0, 'warning'])
  })

  it('reports every problem of the phone with a fix', async () => {
    const mac = new FakeMac({ locked: true, developerMode: false, transport: 'localNetwork' })
    const { code, stdout } = await mac.farm(['doctor', '--json'])
    assert.equal(code, 3)
    const problems = JSON.parse(stdout).filter((check: { status: string }) => check.status === 'problem')
    assert.equal(problems.length, 3)
    assert.ok(problems.every((check: { fix?: string }) => check.fix))
  })
})
