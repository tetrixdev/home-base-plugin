/** From the microphone to pieces of 20 ms, as the server wants them, and in a call the other way. Runs in the browser's thread for sound. */
const RATE = 24_000
const PIECE = 480
/** What the browser gives such a thread, which the types do not know. @type {any} */
const thread = globalThis

class Sound extends thread.AudioWorkletProcessor {
  piece = new Int16Array(PIECE)
  filled = 0
  loudest = 0
  /**
   * For a microphone with a rate of its own: all that falls within one sample of ours is averaged,
   * and of a slower one, such as many a headset in a call, ours lie on the line between two of its.
   */
  sum = 0
  count = 0
  due = 0
  last = 0
  /** @param {Float32Array[][]} inputs */
  process([input]) {
    for (const value of input?.[0] ?? []) {
      this.sum += value
      this.count++
      this.due += RATE
      if (this.due < thread.sampleRate) continue
      const now = this.sum / this.count
      while (this.due >= thread.sampleRate) {
        this.due -= thread.sampleRate
        this.add(thread.sampleRate < RATE ? now + (this.last - now) * this.due / RATE : now)
      }
      this.last = now
      this.sum = this.count = 0
    }
    return true
  }
  /** @param {number} value */
  add(value) {
    const sample = Math.max(-1, Math.min(1, value))
    this.loudest = Math.max(this.loudest, Math.abs(sample))
    this.piece[this.filled++] = sample * 32767
    if (this.filled < PIECE) return
    this.port.postMessage({ sound: this.piece.buffer, loudest: this.loudest }, [this.piece.buffer])
    this.piece = new Int16Array(PIECE)
    this.filled = this.loudest = 0
  }
}
thread.registerProcessor('sound', Sound)

/** Sound that has come waits this many samples, so that a small delay on the way is not heard. */
const AHEAD = RATE * 0.08
/** After a bad moment on the way it is behind, and catches up in the silences: no word is lost for that. */
const BEHIND = RATE * 0.2
const SILENT = 100
/** Only of what is older than this, the oldest goes. */
const MOST = RATE * 1.5
class Speaker extends thread.AudioWorkletProcessor {
  /** @type {number[]} */
  waiting = []
  plays = false
  /** Samples of silence since something waits: the last piece of a sentence can be a short one. */
  waited = 0
  last = 0
  next = 0
  part = 0
  constructor() {
    super()
    this.port.onmessage = (/** @type {{ data: ArrayBuffer }} */ { data }) => {
      const sound = new Int16Array(data)
      if (this.waiting.length > BEHIND && sound.every((one) => Math.abs(one) < SILENT)) return
      this.waiting.push(...sound)
      if (this.waiting.length > MOST) this.waiting.splice(0, this.waiting.length - MOST)
    }
  }
  /** @param {unknown} _ @param {Float32Array[][]} outputs */
  process(_, [output]) {
    const out = /** @type {Float32Array} */ (output?.[0])
    if (!this.plays && this.waiting.length) {
      this.waited += out.length * RATE / thread.sampleRate
      this.plays = Math.max(this.waited, this.waiting.length) >= AHEAD
    }
    let used = 0
    for (let i = 0; i < out.length; i++) {
      for (this.part += RATE / thread.sampleRate; this.part >= 1; this.part--) {
        this.last = this.next
        this.next = this.plays && used < this.waiting.length ? /** @type {number} */ (this.waiting[used++]) / 32768 : 0
      }
      out[i] = this.last + (this.next - this.last) * this.part
    }
    this.waiting.splice(0, used)
    if (this.plays && !this.waiting.length) {
      this.plays = false
      this.waited = 0
    }
    return true
  }
}
thread.registerProcessor('speaker', Speaker)
