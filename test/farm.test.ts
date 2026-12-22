import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FakeMac, UDID, until } from './fakes.js'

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
    mac.config({ allowLanAgent: true })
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

describe('doctor', () => {
  it('passes a prepared phone and lists what a person has to check', async () => {
    const { code, stdout } = await new FakeMac().farm(['doctor', '--json'])
    assert.equal(code, 0)
    const statuses = JSON.parse(stdout).map((check: { status: string }) => check.status)
    assert.ok(statuses.includes('manual'))
    assert.ok(!statuses.includes('problem'))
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
