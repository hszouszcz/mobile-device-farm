import { connect } from 'node:net'

const HEADER = 16
const REQUEST = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>MessageType</key><string>ListDevices</string>
<key>ProgName</key><string>device-farm</string>
<key>ClientVersionString</key><string>device-farm</string>
</dict></plist>`

/** Asks the usbmuxd service of macOS for its devices. Undefined when it does not answer. */
function listDevices(timeoutMs = 5_000): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = connect(process.env.DEVICE_FARM_USBMUXD ?? '/var/run/usbmuxd')
    const finish = (reply?: string) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(reply)
    }
    const timer = setTimeout(finish, timeoutMs)
    let received = Buffer.alloc(0)
    socket.on('error', () => finish())
    socket.on('close', () => finish())
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk])
      if (received.length < HEADER) return
      const length = received.readUInt32LE(0)
      if (received.length >= length) finish(received.toString('utf8', HEADER, length))
    })

    // Header: total length, protocol version 1 (plist), message type 8 (plist), a tag for the reply.
    const header = Buffer.alloc(HEADER)
    ;[HEADER + Buffer.byteLength(REQUEST), 1, 8, 1].forEach((value, i) => header.writeUInt32LE(value, i * 4))
    socket.write(Buffer.concat([header, Buffer.from(REQUEST)]))
  })
}

// Some macOS versions leave out the dash in the UDID.
const plain = (udid: string) => udid.replaceAll('-', '').toUpperCase()

/**
 * Whether usbmuxd lists an iPhone. devicectl can reach a phone over Wi-Fi that usbmuxd does not know.
 * Undefined when usbmuxd cannot be asked.
 */
export async function isInUsbmux(udid: string): Promise<boolean | undefined> {
  const reply = await listDevices()
  if (!reply?.includes('<key>DeviceList</key>')) return undefined
  const serials = [...reply.matchAll(/<key>SerialNumber<\/key>\s*<string>([^<]+)<\/string>/g)]
  return serials.some(([, serial]) => plain(serial!) === plain(udid))
}

export const USBMUX_FIX =
  'connect a cable and unlock the phone. To use Wi-Fi afterwards, select the phone in Finder and turn on "Show this iPhone when on Wi-Fi"'
