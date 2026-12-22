import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findAapt } from './android.js'
import { isAppAllowed, type Config } from './config.js'
import type { Platform } from './device.js'
import { EXIT, FarmError } from './errors.js'
import { capture } from './process.js'

export interface App {
  platform: Platform
  path: string
  /** The bundle ID of an iOS app, the package name of an Android app. */
  bundleId: string
  /** The Apple team that signed an iOS app. */
  teamId?: string
}

function checkAllowed(bundleId: string, config: Config) {
  if (isAppAllowed(bundleId, config.allowedApps)) return
  throw new FarmError(
    EXIT.usage,
    `refusing to run ${bundleId}: a run erases the app's data on the phone. Allowed: ${config.allowedApps.join(', ')} (allowedApps in the config).`,
  )
}

async function inspectApk(path: string, config: Config): Promise<App> {
  if (!existsSync(path)) throw new FarmError(EXIT.usage, `no APK at ${path}`)
  const aapt = findAapt()
  if (!aapt) {
    throw new FarmError(EXIT.usage, 'aapt2 was not found. Install the Android build tools or set ANDROID_HOME.')
  }
  const badging = await capture(aapt, ['dump', 'badging', path])
  const bundleId = /^package: name='([\w.]+)'/m.exec(badging.stdout)?.[1]
  if (!bundleId) throw new FarmError(EXIT.usage, `${path} is not a readable APK`)
  checkAllowed(bundleId, config)

  const entries = (await capture('/usr/bin/unzip', ['-Z1', path])).stdout.split('\n')
  const isReactNative = entries.some((entry) => /^lib\/[^/]+\/lib(reactnative|reactnativejni|hermes|hermesvm)\.so$/.test(entry))
  if (isReactNative && !entries.includes('assets/index.android.bundle')) {
    throw new FarmError(
      EXIT.usage,
      `${path} has no embedded JavaScript, and a phone cannot reach Metro on localhost. Build the release variant.`,
    )
  }
  return { platform: 'android', path, bundleId }
}

/** Reads and validates an app that a run is about to install on a phone. */
export async function inspectApp(path: string, config: Config): Promise<App> {
  if (path.endsWith('.apk')) return inspectApk(path, config)
  if (path.endsWith('.aab')) throw new FarmError(EXIT.usage, 'a phone cannot install an .aab. Build an APK.')
  if (!existsSync(join(path, 'Info.plist'))) throw new FarmError(EXIT.usage, `no iOS app bundle at ${path}`)

  const plist = await capture('/usr/bin/plutil', [
    '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(path, 'Info.plist'),
  ])
  const bundleId = plist.stdout.trim()
  if (plist.code !== 0 || !bundleId) throw new FarmError(EXIT.usage, `${path} has no bundle ID`)

  checkAllowed(bundleId, config)

  const isReactNative = ['React', 'hermes', 'hermesvm'].some((name) =>
    existsSync(join(path, 'Frameworks', `${name}.framework`)),
  )
  if (isReactNative && !existsSync(join(path, 'main.jsbundle'))) {
    throw new FarmError(
      EXIT.usage,
      `${path} has no embedded JavaScript, and a phone cannot reach Metro on localhost. Build the Release configuration.`,
    )
  }

  const signature = await capture('codesign', ['-dv', path])
  const teamId = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(signature.stderr)?.[1]
  if (!teamId) throw new FarmError(EXIT.usage, `${path} is not signed for a device by an Apple team`)

  return { platform: 'ios', path, bundleId, teamId }
}
