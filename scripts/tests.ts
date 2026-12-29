/** Runs test files in the order given, a number of them at a time. `node --test` puts them in an order of its own. */
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const [atATime, ...files] = process.argv.slice(2)
// Stopped halfway, the files that run now are stopped too.
const stop = new AbortController()
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => { stop.abort(); process.exitCode = 1; setTimeout(() => process.exit(1), 1000).unref() })
run({ files, concurrency: Number(atATime), signal: stop.signal }).on('test:fail', () => { process.exitCode = 1 }).compose(new spec()).pipe(process.stdout)
