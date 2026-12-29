/**
 * How much of the subscription is used, as Claude Code itself tells it for `/usage`. It answers that
 * without a turn, so asking costs nothing. https://code.claude.com/docs/en/agent-sdk/typescript#sdkusagereport
 */
import { execFile } from 'node:child_process'
import { claudeEnv, homeOf, type Env } from './claude.ts'

/** kind: 'session' is the last five hours. until: when it begins again. of: only for this model, say. */
export interface Limit { kind: string; percent: number; until: string | null; of: string; severity: string }
export interface Usage { limits: Limit[]; /** What was paid for on top, in cents or alike. */ extra: { used: number; most: number | null; currency: string } | null }

/** Nothing of the person's own is started for it, such as hooks and tool servers, and it leaves no conversation behind. */
const ARGS = ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--tools', '']

/** Null: Claude could not tell. */
export function usageOf(file: string, env: Env): Promise<Usage | null> {
  const folder = homeOf(env)
  return new Promise((done) => {
    const child = execFile(file, ARGS, { cwd: folder, env: { ...claudeEnv(env), PWD: folder }, timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 }, (_, said) => done(read(said)))
    child.stdin?.end()
  })
}

function read(said: string): Usage | null {
  for (const line of said.split('\n')) {
    if (!line.includes('"usage_report"')) continue
    try {
      const { limits, extra_usage: extra } = JSON.parse(line).usage_report.rate_limits
      if (!Array.isArray(limits)) return null
      return {
        limits: limits.filter(({ percent }) => typeof percent === 'number').map(({ kind, percent, resets_at, scope, severity }) => ({
          kind: String(kind), percent, until: typeof resets_at === 'string' ? resets_at : null, of: String(scope?.model?.display_name ?? scope?.surface?.display_name ?? ''), severity: String(severity ?? 'normal'),
        })),
        extra: extra?.is_enabled && typeof extra.used_credits === 'number' ? { used: extra.used_credits, most: extra.monthly_limit ?? null, currency: String(extra.currency ?? 'USD') } : null,
      }
    } catch { /* of a kind we do not know: as if it was not told */ }
  }
  return null
}
