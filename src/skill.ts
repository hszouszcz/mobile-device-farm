import { lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXIT, FarmError } from './errors.js'

const NAME = 'mobile-device-farm'
const SOURCE = fileURLToPath(new URL(`../../skills/${NAME}`, import.meta.url))

/**
 * Where agents look for the skills of every project: `.agents` is shared by Codex, Gemini CLI,
 * GitHub Copilot and others, `.claude` belongs to Claude Code.
 */
const SKILL_DIRS = ['.agents', '.claude']

export const skillText = () => readFileSync(join(SOURCE, 'SKILL.md'), 'utf8')

const existing = (path: string) => lstatSync(path, { throwIfNoEntry: false })

/** Links the skill into the agents' folders, so that it is updated with the package. */
export function installSkill(target?: string): string[] {
  const dirs = target ? [target] : SKILL_DIRS.map((dir) => join(homedir(), dir, 'skills'))
  const links = dirs.map((dir) => join(dir, NAME))
  // Check all places before changing any.
  for (const link of links) {
    if (existing(link) && !existing(link)!.isSymbolicLink()) {
      throw new FarmError(EXIT.usage, `${link} exists and is not a link. Remove it first.`)
    }
  }
  for (const link of links) {
    mkdirSync(dirname(link), { recursive: true })
    if (existing(link)) unlinkSync(link)
    symlinkSync(SOURCE, link)
  }
  return links
}
