/** The real sound programs for the tests: of this system, or fetched once and kept for the next time. */
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SoundPrograms } from '../src/sound-programs.ts'

const folder = join(homedir(), '.cache/home-base-test-sound')
if (!new SoundPrograms(folder, process.env).find()) {
  // Test files run side by side: each fetches for itself, and the first is kept.
  const own = mkdtempSync(`${folder}-`)
  await new SoundPrograms(own, process.env).fetch()
  if (existsSync(join(folder, 'sound-programs'))) rmSync(own, { recursive: true })
  else { rmSync(folder, { recursive: true, force: true }); renameSync(own, folder) }
}

/** What a home base needs around it to find them. @param claude Where the stand-in is. */
export function soundPrograms(claude: string): Record<string, string> {
  const { PATH, ...env } = new SoundPrograms(folder, process.env).find()!.env
  return { ...env, PATH: `${claude}:${PATH}` }
}
