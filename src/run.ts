import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { adbEnv, clearAndroidApp } from './android.js'
import { inspectApp } from './app.js'
import { allowNetwork, isNetworkAllowed, loadConfig } from './config.js'
import { askAboutWifi, canAsk, describeNetwork } from './consent.js'
import { EXIT, FarmError } from './errors.js'
import { findDevices, lockState, selectDevice, stopOnDevice, type Device, type Platform } from './device.js'
import { DeviceLock } from './lock.js'
import { currentNetwork } from './network.js'
import { runTool, type ToolRun } from './process.js'
import { findTool } from './tools/index.js'
import { isInUsbmux, USBMUX_FIX } from './usbmux.js'

export interface CommonOptions {
  device?: string
  platform?: Platform
  queueTimeout: number
  runTimeout: number
  /** Where the tool's output and progress messages go. */
  output: NodeJS.WritableStream
}

export interface Result {
  status: 'passed' | 'failed' | 'timeout'
  exitCode: number
  device: string
  connection: Device['connection']
  queuedSeconds: number
  runSeconds: number
  reportDir?: string
  /** What probably went wrong, in terms of what a person can fix. */
  hints: string[]
}

const seconds = (since: number) => Math.round((Date.now() - since) / 1000)

/** Waits for the device, checks it, and runs `job` while no other run can use it. */
async function withDevice(
  options: CommonOptions,
  command: string,
  check: (device: Device) => void | Promise<void>,
  job: (device: Device, onStart: (pid: number) => Promise<void>) => Promise<ToolRun>,
): Promise<{ device: Device; run: ToolRun; queuedSeconds: number; runSeconds: number }> {
  const config = loadConfig()
  const { udid, name, platform } = selectDevice(await findDevices(config, options.platform), options.device)
  // Listed again later: the connection may change while this run waits.
  const current = async () => selectDevice(await findDevices(config, platform), udid)

  options.output.write(`Waiting for ${name}...\n`)
  const queuedAt = Date.now()
  const lock = await DeviceLock.acquire(udid, options.queueTimeout, command)
  try {
    const queuedSeconds = seconds(queuedAt)
    const listed = await current()
    if (!listed.authorized) {
      throw new FarmError(EXIT.device, `${name} has not allowed this Mac, or is offline. Unlock it and allow USB debugging.`)
    }
    const state = await lockState(listed)
    if (state === 'unreachable') {
      throw new FarmError(EXIT.device, `${name} is not reachable. Check that it is on, and connected by cable or on this Mac's Wi-Fi.`)
    }
    if (state === 'locked') {
      throw new FarmError(EXIT.device, `${name} is locked with a passcode, which automation cannot enter. Unlock it, or use a test phone without one.`)
    }
    // Read the connection only now: devicectl knows it only after it has reached the phone.
    const device = await current()
    await check(device)
    options.output.write(`Using ${name} over ${device.connection === 'cable' ? 'cable' : 'Wi-Fi'}.\n`)
    const startedAt = Date.now()
    const run = await job(device, (pid) => lock.setTool(pid))
    return { device, run, queuedSeconds, runSeconds: seconds(startedAt) }
  } finally {
    await lock.release()
  }
}

function toResult(outcome: Awaited<ReturnType<typeof withDevice>>, hints: string[], reportDir?: string): Result {
  const { device, run, queuedSeconds, runSeconds } = outcome
  return {
    status: run.timedOut ? 'timeout' : run.code === 0 ? 'passed' : 'failed',
    exitCode: run.timedOut ? EXIT.timeout : run.code,
    device: device.name,
    connection: device.connection,
    queuedSeconds,
    runSeconds,
    ...(reportDir ? { reportDir } : {}),
    hints,
  }
}

export interface RunOptions extends CommonOptions {
  app: string
  tool?: string
  flows: string[]
  env: Record<string, string>
  reports: string
}

export async function run(options: RunOptions): Promise<Result> {
  const config = loadConfig()
  const tool = findTool(options.tool)

  // Reject a bad request before queueing, not after waiting for the device.
  if (options.flows.length === 0) throw new FarmError(EXIT.usage, 'no test files given')
  for (const flow of options.flows) {
    if (!existsSync(flow)) throw new FarmError(EXIT.usage, `no test file at ${flow}`)
  }
  const app = await inspectApp(resolve(options.app), config)
  if (options.platform && options.platform !== app.platform) {
    throw new FarmError(EXIT.usage, `${options.app} is an ${app.platform} app, not ${options.platform}`)
  }
  if (!(await tool.version())) throw new FarmError(EXIT.usage, `${tool.command} is not installed`)

  const isMissingInUsbmux = async (device: Device) =>
    tool.needsUsbmux && device.platform === 'ios' && (await isInUsbmux(device.udid)) === false

  /** The network that a person allowed for this run only. */
  let allowedOnce: string | undefined
  const exposes = (device: Device) => device.connection !== 'cable' && tool.opensPortOverWifi.includes(device.platform)
  const isAllowed = async () => {
    const network = await currentNetwork()
    return Boolean(network && (network.id === allowedOnce || isNetworkAllowed(loadConfig(), network)))
  }

  // Ask before queueing, so that an unanswered question does not hold the phone.
  if (tool.opensPortOverWifi.includes(app.platform) && canAsk()) {
    const find = async () => selectDevice(await findDevices(config, app.platform), options.device)
    // devicectl knows the connection only after it has reached the phone.
    await lockState(await find())
    const device = await find()
    const network = await currentNetwork()
    // Without usbmux the run cannot start, so there is nothing to allow.
    if (network && exposes(device) && !(await isAllowed()) && !(await isMissingInUsbmux(device))) {
      const answer = await askAboutWifi(
        `Allow it for ${device.name} on ${describeNetwork(network)}? [o]nce, [a]lways on this network, [N]o:`,
      )
      if (answer === 'a' || answer === 'always') allowNetwork(network)
      if (['o', 'once', 'a', 'always'].includes(answer)) allowedOnce = network.id
    }
  }

  // Checked again with the phone reserved: the Mac may have changed networks while waiting.
  const checkConnection = async (device: Device) => {
    if (await isMissingInUsbmux(device)) {
      throw new FarmError(EXIT.device, `macOS does not list ${device.name} in usbmux, which ${tool.name} needs. To fix it, ${USBMUX_FIX}.`)
    }
    if (!exposes(device) || (await isAllowed())) return
    const network = await currentNetwork()
    const ask = network
      ? `The owner of this Mac has not allowed it on ${describeNetwork(network)}. Connect a cable, or ask them and, only if they agree, run "farm wifi allow --network ${network.id}".`
      : 'The network of this Mac cannot be identified (VPN or Ethernet?), so it cannot be allowed. Connect a cable.'
    throw new FarmError(EXIT.usage, `without a cable, a run opens the test agent's port on ${device.name} to the Wi-Fi network. ${ask}`)
  }

  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
  const reportDir = resolve(options.reports, id)

  const outcome = await withDevice({ ...options, platform: app.platform }, `farm run ${options.flows.join(' ')}`, checkConnection, async (device, onStart) => {
    mkdirSync(reportDir, { recursive: true })
    await stopOnDevice(device, tool.deviceProcesses)
    // iOS erases the data when the tool reinstalls the app; Android keeps it.
    if (device.platform === 'android') await clearAndroidApp(device.address, app.bundleId)
    const { args, env } = tool.build({ device, app, flows: options.flows, env: options.env, reportDir })
    try {
      return await runTool(tool.command, args, {
        env,
        timeoutMs: options.runTimeout * 1000,
        output: options.output,
        onStart,
      })
    } finally {
      await stopOnDevice(device, tool.deviceProcesses)
    }
  })
  const hints = outcome.run.code === 0 ? [] : tool.diagnose(reportDir, outcome.run.tail)
  return toResult(outcome, hints, reportDir)
}

export interface ExecOptions extends CommonOptions {
  command: string[]
}

export async function exec(options: ExecOptions): Promise<Result> {
  const [command, ...args] = options.command
  if (!command) throw new FarmError(EXIT.usage, 'no command given after --')
  const outcome = await withDevice(options, `farm exec ${options.command.join(' ')}`, () => {}, (device, onStart) =>
    runTool(command, args, {
      env: {
        DEVICE_FARM_UDID: device.address,
        DEVICE_FARM_NAME: device.name,
        DEVICE_FARM_PLATFORM: device.platform,
        DEVICE_FARM_CONNECTION: device.connection,
        ...(device.platform === 'android' ? { ANDROID_SERIAL: device.address, ...adbEnv() } : {}),
      },
      timeoutMs: options.runTimeout * 1000,
      output: options.output,
      onStart,
    }),
  )
  return toResult(outcome, [])
}
