/**
 * Claude Code runs this during a call, as a hook that home base gives it: what Claude asks goes to
 * home base through a socket that only this account can reach, and the answer comes back.
 */
import { connect } from 'node:net'

const line = connect(process.argv[2]!)
// Home base is gone: then Claude asks on its own screen, as it does without a hook.
line.on('error', () => process.exit(0))
process.stdin.pipe(line)
line.pipe(process.stdout)
