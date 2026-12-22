import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EXIT, FarmError } from './errors.js'

export interface Config {
  /** Friendly names, by UDID. */
  devices: Record<string, { name?: string }>
  /** Bundle IDs that a run may reinstall, which erases their data. `*` matches anything. */
  allowedApps: string[]
  /** The owner's consent to open a test agent's port on the phone to the Wi-Fi network. */
  allowLanAgent: boolean
}

const DEFAULTS: Config = {
  devices: {},
  allowedApps: ['*.dev', '*.debug', '*.staging', '*.test'],
  allowLanAgent: false,
}

/** Shared by every project on this Mac, so that all agents use the same queue. */
export const farmHome = () => process.env.DEVICE_FARM_HOME || join(homedir(), '.device-farm')

export const configPath = () => join(farmHome(), 'config.json')

export function loadConfig(): Config {
  let text: string
  try {
    text = readFileSync(configPath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    text = '{}'
  }
  try {
    const config: Config = { ...DEFAULTS, ...(JSON.parse(text) as Partial<Config>) }
    if (process.env.DEVICE_FARM_ALLOW_LAN_AGENT === '1') config.allowLanAgent = true
    return config
  } catch {
    throw new FarmError(EXIT.usage, `${configPath()} is not valid JSON`)
  }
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
