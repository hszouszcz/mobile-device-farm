import { EXIT, FarmError } from '../errors.js'
import { maestroRunner } from './maestro-runner.js'
import type { Tool } from './tool.js'

export const tools: Tool[] = [maestroRunner]

export function findTool(name = maestroRunner.name): Tool {
  const tool = tools.find((candidate) => candidate.name === name)
  if (tool) return tool
  throw new FarmError(
    EXIT.usage,
    `unknown tool "${name}". Known: ${tools.map((t) => t.name).join(', ')}. Use "farm exec" for any other command.`,
  )
}
