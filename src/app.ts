import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isAppAllowed, type Config } from './config.js'
import { EXIT, FarmError } from './errors.js'
import { capture } from './process.js'

export interface App {
  path: string
  bundleId: string
  teamId: string
}

/** Reads and validates an app bundle that a run is about to install on a phone. */
export async function inspectApp(path: string, config: Config): Promise<App> {
  if (!existsSync(join(path, 'Info.plist'))) throw new FarmError(EXIT.usage, `no iOS app bundle at ${path}`)

  const plist = await capture('/usr/bin/plutil', [
    '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(path, 'Info.plist'),
  ])
  const bundleId = plist.stdout.trim()
  if (plist.code !== 0 || !bundleId) throw new FarmError(EXIT.usage, `${path} has no bundle ID`)

  if (!isAppAllowed(bundleId, config.allowedApps)) {
    throw new FarmError(
      EXIT.usage,
      `refusing to run ${bundleId}: a run erases the app's data on the phone. Allowed: ${config.allowedApps.join(', ')} (allowedApps in the config).`,
    )
  }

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

  return { path, bundleId, teamId }
}
