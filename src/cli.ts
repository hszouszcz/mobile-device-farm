#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { allowNetwork, configPath, isNetworkAllowed, loadConfig, saveAllowedNetworks } from './config.js'
import { askAboutWifi, canAsk, describeNetwork } from './consent.js'
import { doctor } from './doctor.js'
import { EXIT, FarmError } from './errors.js'
import { findDevices, PLATFORMS, type Platform } from './device.js'
import { isBusy, readHolder } from './lock.js'
import { currentNetwork } from './network.js'
import { exec, run, type Result } from './run.js'
import { installSkill, skillText } from './skill.js'

const USAGE = `Runs end-to-end tests on real phones, one run at a time per phone.

Usage:
  farm doctor  [--device <name|udid>] [--platform ios|android]
  farm devices [--platform ios|android]
  farm run     --app <App.app|app.apk> [options] <test file>...
  farm exec    [options] -- <command>...
  farm wifi    [--json]
  farm wifi    allow  [--network <id>] [--name <label>]
  farm wifi    forbid [--network <id>]
  farm skill   [install [--dir <skills folder>]]

Options:
  --device <name|udid>   required when several phones match
  --platform <name>      only phones of this kind: ios or android
  --queue-timeout <s>    how long to wait for the phone (default 3600)
  --run-timeout <s>      how long the tests may take (default 1800)
  --json                 print the result as JSON; other output goes to stderr

Options of "run":
  --tool <name>          test tool (default maestro-runner)
  --env <NAME=value>     variable for the test files; repeatable
  --reports <dir>        where reports go (default .device-farm/reports)

"run" reinstalls the app, which erases its data on the phone.
Runs on an iPhone without a cable open the test agent's port to the network, which
the owner of the Mac allows per Wi-Fi network. "wifi" shows the current
one. "wifi allow" asks in a terminal; --network <id> gives an answer that was already
given, e.g. to an agent. "wifi forbid" forgets all networks, or the one given.
"exec" passes the phone to the command in DEVICE_FARM_UDID, DEVICE_FARM_NAME,
DEVICE_FARM_PLATFORM (ios, android) and DEVICE_FARM_CONNECTION (cable, wifi);
for Android also in ANDROID_SERIAL, which adb reads.

"skill" prints the instructions for coding agents. "skill install" links them into
~/.agents/skills (Codex, Gemini CLI, Copilot and others) and ~/.claude/skills.

Exit codes: 2 bad request, 3 phone not usable, 75 phone still busy, 124 tests took
too long, otherwise the exit code of the test tool. --json tells them apart.`

function parseSeconds(option: string, value: string): number {
  if (/^\d+$/.test(value)) return Number(value)
  throw new FarmError(EXIT.usage, `--${option} must be a whole number of seconds`)
}

function parsePlatform(value: string): Platform {
  const platform = PLATFORMS.find((p) => p === value)
  if (platform) return platform
  throw new FarmError(EXIT.usage, `--platform must be one of: ${PLATFORMS.join(', ')}`)
}

function parseEnv(pairs: string[]): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf('=')
      if (at < 1) throw new FarmError(EXIT.usage, `--env needs NAME=value, got "${pair}"`)
      return [pair.slice(0, at), pair.slice(at + 1)]
    }),
  )
}

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        app: { type: 'string' },
        device: { type: 'string' },
        dir: { type: 'string' },
        env: { type: 'string', multiple: true, default: [] },
        help: { type: 'boolean', short: 'h', default: false },
        json: { type: 'boolean', default: false },
        name: { type: 'string' },
        network: { type: 'string' },
        platform: { type: 'string' },
        'queue-timeout': { type: 'string', default: '3600' },
        reports: { type: 'string', default: '.device-farm/reports' },
        'run-timeout': { type: 'string', default: '1800' },
        tool: { type: 'string' },
      },
    })
  } catch (error) {
    throw new FarmError(EXIT.usage, (error as Error).message)
  }
}

async function wifi(
  action: string | undefined,
  { json, network: wanted, name }: { json: boolean; network?: string | undefined; name?: string | undefined },
): Promise<number> {
  const { allowedNetworks } = loadConfig()
  const current = await currentNetwork()

  if (action === undefined) {
    const allowed = isNetworkAllowed(loadConfig(), current)
    if (json) console.log(JSON.stringify({ current: current ?? null, allowed, allowedNetworks }, null, 2))
    else {
      console.log(current ? `This is ${describeNetwork(current)}: ${allowed ? 'allowed' : 'not allowed'}` : 'This network cannot be identified.')
      for (const n of allowedNetworks) console.log(`Allowed: ${n.name ?? describeNetwork(n)}  ${n.id}  since ${n.since}`)
    }
    return 0
  }

  if (action === 'forbid') {
    const kept = wanted ? allowedNetworks.filter((n) => n.id !== wanted) : []
    saveAllowedNetworks(kept)
    console.log(`Forgot ${allowedNetworks.length - kept.length} network(s) (${configPath()}).`)
    return 0
  }

  if (action !== 'allow') throw new FarmError(EXIT.usage, 'use "farm wifi", "farm wifi allow" or "farm wifi forbid"')
  if (!current) throw new FarmError(EXIT.usage, 'the network of this Mac cannot be identified (VPN or Ethernet?). Connect a cable.')
  if (wanted && wanted !== current.id) {
    throw new FarmError(EXIT.usage, `this Mac is now on ${describeNetwork(current)}, not on ${wanted}. Ask again.`)
  }
  if (!wanted) {
    if (!canAsk()) {
      throw new FarmError(
        EXIT.usage,
        `without a terminal, name the network that the owner of this Mac agreed to: --network ${current.id}`,
      )
    }
    const answer = await askAboutWifi(`Allow it for every run on ${describeNetwork(current)}? [y/N]:`)
    if (answer !== 'y' && answer !== 'yes') {
      console.log('Nothing changed.')
      return EXIT.usage
    }
  }
  allowNetwork(current, name)
  console.log(`Wi-Fi runs are allowed on ${describeNetwork(current)} (${configPath()}).`)
  return 0
}

function printResult(result: Result, json: boolean): number {
  if (json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(`\n${result.status} on ${result.device} in ${result.runSeconds} s (waited ${result.queuedSeconds} s)`)
    if (result.reportDir) console.log(`Report: ${result.reportDir}`)
    for (const hint of result.hints) console.log(`Hint: ${hint}`)
  }
  return result.exitCode
}

const MARKS = { ok: '✓', warning: '!', problem: '✗', manual: '?' }

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv)
  const [command, ...rest] = positionals
  if (values.help || !command) {
    console.log(USAGE)
    return values.help ? 0 : EXIT.usage
  }

  const common = {
    ...(values.device ? { device: values.device } : {}),
    ...(values.platform ? { platform: parsePlatform(values.platform) } : {}),
    queueTimeout: parseSeconds('queue-timeout', values['queue-timeout']),
    runTimeout: parseSeconds('run-timeout', values['run-timeout']),
    output: values.json ? process.stderr : process.stdout,
  }

  switch (command) {
    case 'doctor': {
      const checks = await doctor(values.device, common.platform)
      if (values.json) console.log(JSON.stringify(checks, null, 2))
      else {
        for (const { status, message, fix } of checks) {
          console.log(`${MARKS[status]} ${message}${fix ? `\n    ${fix}` : ''}`)
        }
        console.log('\n? = cannot be checked from the Mac, look at it yourself')
      }
      return checks.some((check) => check.status === 'problem') ? EXIT.device : 0
    }
    case 'devices': {
      const found = await findDevices(loadConfig(), common.platform)
      if (found.devices.length === 0 && found.errors[0]) throw found.errors[0]
      for (const error of found.errors) console.error(`warning: ${error.message}`)
      const devices = await Promise.all(
        found.devices.map(async (device) => {
          const busy = await isBusy(device.udid)
          const usedBy = busy ? readHolder(device.udid) : undefined
          return { ...device, busy, ...(usedBy ? { usedBy } : {}) }
        }),
      )
      if (values.json) console.log(JSON.stringify(devices, null, 2))
      else {
        for (const d of devices) {
          const os = `${d.platform === 'ios' ? 'iOS' : 'Android'} ${d.osVersion}`
          const state = d.authorized ? (d.busy ? 'busy' : 'free') : 'unauthorized'
          console.log(`${d.name}  ${d.model}, ${os}  ${d.connection}  ${state}  ${d.udid}`)
          if (d.usedBy) console.log(`    ${d.usedBy.command} (${d.usedBy.cwd}, since ${d.usedBy.since})`)
        }
      }
      return 0
    }
    case 'run': {
      if (!values.app) throw new FarmError(EXIT.usage, 'run needs --app <App.app|app.apk>')
      const result = await run({
        ...common,
        app: values.app,
        ...(values.tool ? { tool: values.tool } : {}),
        flows: rest,
        env: parseEnv(values.env),
        reports: values.reports,
      })
      return printResult(result, values.json)
    }
    case 'wifi':
      return wifi(rest[0], values)
    case 'skill': {
      if (rest[0] === undefined) process.stdout.write(skillText())
      else if (rest[0] === 'install') for (const link of installSkill(values.dir)) console.log(`Installed ${link}`)
      else throw new FarmError(EXIT.usage, 'use "farm skill" or "farm skill install"')
      return 0
    }
    case 'exec':
      return printResult(await exec({ ...common, command: rest }), values.json)
    default:
      throw new FarmError(EXIT.usage, `unknown command "${command}"\n\n${USAGE}`)
  }
}

const argv = process.argv.slice(2)
// What follows "--" belongs to the command that exec runs.
const wantsJson = (argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv).includes('--json')

main(argv).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    const known = error instanceof FarmError
    const message = known ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error)
    if (wantsJson) {
      console.log(JSON.stringify({ status: 'error', exitCode: known ? error.exitCode : 1, message }, null, 2))
    } else {
      console.error(`error: ${message}`)
    }
    process.exitCode = known ? error.exitCode : 1
  },
)
