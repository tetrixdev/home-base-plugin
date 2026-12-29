import { packages } from './packages.ts'
import { finished } from './way-back.ts'

// A terminal that is gone cannot show what we say. That is no reason to stop, or to think an update failed.
for (const out of [process.stdout, process.stderr]) out.on('error', () => {})
// Before anything else is loaded, because the rest needs them.
if (!finished(process.argv.slice(2)) || !packages()) process.exit(1)
const { run } = await import('./commands.ts')
process.exitCode = await run(process.argv.slice(2))
