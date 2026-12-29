/**
 * A team: what the lead of a conversation and its helpers are told. The texts are in team/, one file
 * for each role, and one with the rules that hold for every helper, which goes after each of them.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { TOLD } from './for-claude.ts'

/** Claude may read here, and never change anything: every later team would begin with it. */
export const TEAM_FOLDER = fileURLToPath(new URL('../team', import.meta.url))
/** These names stay: a conversation keeps the lead's text it began with, also after an update. */
export const ROLES = ['builder', 'breaker', 'critic', 'challenger', 'teacher', 'reference', 'speed', 'flow-watcher'] as const
/** As Claude Code takes it: https://code.claude.com/docs/en/agent-sdk/typescript#agentdefinition */
export interface Role { description: string; prompt: string; model: 'inherit' }
export interface Team { lead: string; roles: Record<string, Role> }

const read = (name: string) => readFileSync(`${TEAM_FOLDER}/${name}.md`, 'utf8').trim().replaceAll('{{team}}', TEAM_FOLDER)
/** The first line of the file of a role says when to use it; the rest is what it is told. */
function roleOf(name: string, rules: string): Role {
  const [first = '', ...rest] = read(name).split('\n')
  return { description: first.replace(/^Use: /, ''), prompt: `${rest.join('\n').trim()}\n\n${rules}`, model: 'inherit' }
}
/** Read when Claude starts in a conversation with a team. */
export function team(): Team {
  // Claude Code gives a helper only what its role says, and it can use the keys and the notes too.
  const rules = `${read('every-helper')}\n\n## What home base has for you\n${TOLD}`
  return { lead: read('lead'), roles: Object.fromEntries(ROLES.map((name) => [name, roleOf(name, rules)])) }
}
