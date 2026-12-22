import { createInterface } from 'node:readline/promises'

import type { Network } from './network.js'

const WARNING = `Without a cable, a run opens the test agent's port on the iPhone to the Wi-Fi network.
The agent can tap, type and take screenshots. Its token travels over plain HTTP.
Allow this only on a network you trust.`

export const describeNetwork = ({ id, router }: Network) => `network ${id} (router ${router})`

/** Only a person at a terminal may consent: an agent's shell has no terminal to answer from. */
export const canAsk = () => Boolean(process.stdin.isTTY && process.stderr.isTTY)

/** Explains the risk and returns the typed answer. Empty when the person only closes the input. */
export async function askAboutWifi(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  const closed = new AbortController()
  // Ctrl+C and Ctrl+D both mean no.
  terminal.on('SIGINT', () => terminal.close())
  terminal.on('close', () => closed.abort())
  try {
    return (await terminal.question(`${WARNING}\n${question} `, { signal: closed.signal })).trim().toLowerCase()
  } catch {
    return ''
  } finally {
    terminal.close()
  }
}
