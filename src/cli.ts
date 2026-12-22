#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { loadConfig } from './config.js'
import { doctor } from './doctor.js'
import { EXIT, FarmError } from './errors.js'
import { listDevices } from './ios.js'
import { isBusy, readHolder } from './lock.js'
import { exec, run, type Result } from './run.js'

const USAGE = `Runs end-to-end tests on real phones, one run at a time per phone.

Usage:
  farm doctor  [--device <name|udid>]
  farm devices
  farm run     --app <App.app> [options] <test file>...
  farm exec    [options] -- <command>...

Options:
  --device <name|udid>   required when several phones are paired
  --queue-timeout <s>    how long to wait for the phone (default 3600)
  --run-timeout <s>      how long the tests may take (default 1800)
  --json                 print the result as JSON; other output goes to stderr

Options of "run":
  --tool <name>          test tool (default maestro-runner)
  --env <NAME=value>     variable for the test files; repeatable
  --reports <dir>        where reports go (default .device-farm/reports)

"run" reinstalls the app, which erases its data on the phone.
"exec" passes the phone to the command in DEVICE_FARM_UDID, DEVICE_FARM_NAME,
DEVICE_FARM_PLATFORM and DEVICE_FARM_CONNECTION (cable, wifi).

Exit codes: 2 bad request, 3 phone not usable, 75 phone still busy, 124 tests took
too long, otherwise the exit code of the test tool. --json tells them apart.`

function parseSeconds(option: string, value: string): number {
  if (/^\d+$/.test(value)) return Number(value)
  throw new FarmError(EXIT.usage, `--${option} must be a whole number of seconds`)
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
        env: { type: 'string', multiple: true, default: [] },
        help: { type: 'boolean', short: 'h', default: false },
        json: { type: 'boolean', default: false },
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
    queueTimeout: parseSeconds('queue-timeout', values['queue-timeout']),
    runTimeout: parseSeconds('run-timeout', values['run-timeout']),
    output: values.json ? process.stderr : process.stdout,
  }

  switch (command) {
    case 'doctor': {
      const checks = await doctor(values.device)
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
      const devices = await Promise.all(
        (await listDevices(loadConfig())).map(async (device) => {
          const busy = await isBusy(device.udid)
          const usedBy = busy ? readHolder(device.udid) : undefined
          return { ...device, busy, ...(usedBy ? { usedBy } : {}) }
        }),
      )
      if (values.json) console.log(JSON.stringify(devices, null, 2))
      else {
        for (const d of devices) {
          console.log(`${d.name}  ${d.model}, iOS ${d.osVersion}  ${d.connection}  ${d.busy ? 'busy' : 'free'}  ${d.udid}`)
          if (d.usedBy) console.log(`    ${d.usedBy.command} (${d.usedBy.cwd}, since ${d.usedBy.since})`)
        }
      }
      return 0
    }
    case 'run': {
      if (!values.app) throw new FarmError(EXIT.usage, 'run needs --app <App.app>')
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
