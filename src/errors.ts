/** Exit codes of the farm itself. Any other code comes from the tool that ran. */
export const EXIT = { usage: 2, device: 3, busy: 75, timeout: 124 } as const

export class FarmError extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
  ) {
    super(message)
  }
}
