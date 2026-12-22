import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EXIT, FarmError } from './errors.js'
import type { Network } from './network.js'

export interface Config {
  /** Friendly names, by UDID. */
  devices: Record<string, { name?: string }>
  /** Bundle IDs that a run may reinstall, which erases their data. `*` matches anything. */
  allowedApps: string[]
  /** Where the owner consented to opening a test agent's port on the phone to the Wi-Fi network. */
  allowedNetworks: AllowedNetwork[]
}

export interface AllowedNetwork extends Network {
  /** What the owner calls this network. */
  name?: string
  since: string
}

const DEFAULTS: Config = {
  devices: {},
  allowedApps: ['*.dev', '*.debug', '*.staging', '*.test'],
  allowedNetworks: [],
}

/** Shared by every project on this Mac, so that all agents use the same queue. */
export const farmHome = () => process.env.DEVICE_FARM_HOME || join(homedir(), '.device-farm')

export const configPath = () => join(farmHome(), 'config.json')

function readConfigFile(): Partial<Config> {
  let text: string
  try {
    text = readFileSync(configPath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    text = '{}'
  }
  try {
    return JSON.parse(text) as Partial<Config>
  } catch {
    throw new FarmError(EXIT.usage, `${configPath()} is not valid JSON`)
  }
}

export function loadConfig(): Config {
  return { ...DEFAULTS, ...readConfigFile() }
}

export const isNetworkAllowed = (config: Config, network: Network | undefined) =>
  config.allowedNetworks.some((allowed) => allowed.id === network?.id)

/** Stores the owner's answers and keeps the rest of the file. */
export function saveAllowedNetworks(allowedNetworks: AllowedNetwork[]): void {
  const config = { ...readConfigFile(), allowedNetworks }
  mkdirSync(farmHome(), { recursive: true })
  writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`)
}

export function allowNetwork(network: Network, name?: string): void {
  const others = loadConfig().allowedNetworks.filter((allowed) => allowed.id !== network.id)
  saveAllowedNetworks([...others, { ...network, ...(name ? { name } : {}), since: new Date().toISOString() }])
}

export function isAppAllowed(bundleId: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    const source = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')
    return new RegExp(`^${source}$`).test(bundleId)
  })
}
