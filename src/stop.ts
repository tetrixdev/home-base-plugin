/** Being asked to stop: by Ctrl+C, by the system, or because the terminal closed. */
let hurry = () => {}
/** Asked a second time: whoever waits for something that can be left out leaves it out. */
export const hurried = new Promise<void>((done) => { hurry = done })

/** The first time it ends neatly, the second time it does so quicker, and the third time the system just ends it. */
export function askedToStop(): Promise<void> {
  return new Promise((done) => {
    let times = 0
    const asked = () => {
      done()
      if (++times < 2) return
      hurry()
      process.off('SIGINT', asked).off('SIGTERM', asked)
    }
    process.on('SIGINT', asked).on('SIGTERM', asked)
    // A terminal that closes can say so twice, by itself and by its shell, so this never counts as a second time.
    // Listening is needed for nohup too: without it, Node.js would end. See the file home-base.
    process.on('SIGHUP', () => { if (!process.env.HOME_BASE_NOHUP) done() })
  })
}
