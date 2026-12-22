import type { App } from '../app.js'
import type { Device } from '../ios.js'

export interface ToolRequest {
  device: Device
  app: App
  flows: string[]
  /** Variables for the test flows. */
  env: Record<string, string>
  reportDir: string
}

/** What the farm needs to know about a test tool. Add one file per tool and list it in index.ts. */
export interface Tool {
  name: string
  command: string
  /** The version this adapter was tried with on a real phone. */
  testedVersion: string
  version(): Promise<string | undefined>
  /** Whether the tool opens a port on the phone to the network when there is no cable. */
  opensPortOverWifi: boolean
  build(request: ToolRequest): { args: string[]; env: Record<string, string> }
  /** Explains a failure in terms of what a person can fix. Empty when nothing is recognized. */
  diagnose(reportDir: string, output: string): string[]
  /** Name of the tool's own process on the phone, which must not outlive a run. */
  deviceProcess: string
}
