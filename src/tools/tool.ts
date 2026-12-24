import type { App } from '../app.js'
import type { Device, Platform } from '../device.js'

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
  /** The version this adapter was tried with. */
  testedVersion: string
  version(): Promise<string | undefined>
  /** Where the tool opens a port on the phone to the network when there is no cable. */
  opensPortOverWifi: Platform[]
  /** Whether the tool finds iPhones through usbmuxd, which may not list a phone on Wi-Fi. */
  needsUsbmux: boolean
  build(request: ToolRequest): { args: string[]; env: Record<string, string> }
  /** Explains a failure in terms of what a person can fix. Empty when nothing is recognized. */
  diagnose(reportDir: string, output: string): string[]
  /** The tool's own processes (iOS) or packages (Android) on the phone, which must not outlive a run. */
  deviceProcesses: Record<Platform, string[]>
}
