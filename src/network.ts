import { capture } from './process.js'

export interface Network {
  /** Identifies the saved Wi-Fi network of this Mac. macOS hides its name from command line programs. */
  id: string
  /** The router's IP address, to help a person recognize the network. */
  router: string
}

const show = async (key: string) => (await capture('scutil', [], `show ${key}\n`)).stdout

/**
 * The Wi-Fi network that carries this Mac's default route. Undefined when it cannot be identified:
 * on a VPN or on Ethernet. The router's hardware address would cover Ethernet too, but macOS
 * hides it from programs that have no access to the local network.
 */
export async function currentNetwork(): Promise<Network | undefined> {
  const global = await show('State:/Network/Global/IPv4')
  const router = /^\s*Router : (\S+)$/m.exec(global)?.[1]
  const device = /^\s*PrimaryInterface : (\w+)$/m.exec(global)?.[1]
  if (!router || !device) return undefined
  const profile = /^\s*ProfileID : ([0-9a-f]{16,})$/m.exec(await show(`State:/Network/Interface/${device}/AirPort`))?.[1]
  return profile ? { id: profile.slice(0, 16), router } : undefined
}
