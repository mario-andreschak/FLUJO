export interface Utterance {
  /** Empty when nothing was said since the part before. */
  chunks: Float32Array[];
  sampleRate: number;
  /** The person is still speaking; the next utterance belongs to the same message. */
  goesOn: boolean;
}
interface Chunk { pcm: Float32Array; power: number; voiced: boolean }

/** Finds speech in the existing microphone. Long speech comes out in parts, each cut where the speaker is quietest. */
export class UtteranceCollector {
  private pre: Float32Array[] = [];
  private preSamples = 0;
  private chunks: Chunk[] = [];
  private samples = 0;
  private onset = 0;
  private quiet = 0;
  private active = false;
  constructor(readonly sampleRate: number, readonly partSeconds = 28) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate > 192000) throw new RangeError('Invalid microphone rate.');
    if (!Number.isFinite(partSeconds) || partSeconds < 1) throw new RangeError('Invalid part length.');
  }
  reset() {
    this.pre.forEach(chunk => chunk.fill(0)); this.chunks.forEach(chunk => chunk.pcm.fill(0));
    this.pre = []; this.preSamples = 0; this.chunks = []; this.samples = 0;
    this.onset = 0; this.quiet = 0; this.active = false;
  }
  push(samples: Float32Array, voiced: boolean): Utterance | undefined {
    if (!(samples instanceof Float32Array) || !samples.length || samples.length > this.sampleRate) return;
    const duration = samples.length / this.sampleRate;
    this.quiet = voiced ? 0 : this.quiet + duration;
    if (!this.active) {
      this.onset = voiced ? this.onset + duration : 0;
      this.pre.push(samples.slice()); this.preSamples += samples.length;
      const maximum = Math.ceil(this.sampleRate * (.2 + this.onset));
      while (this.preSamples > maximum) {
        const first = this.pre[0], excess = this.preSamples - maximum;
        if (first.length <= excess) { this.pre.shift(); this.preSamples -= first.length; }
        else { this.pre[0] = first.slice(excess); this.preSamples -= excess; }
      }
      if (this.onset < .12) return;
      this.active = true; this.pre.forEach(chunk => this.keep(chunk, true));
      this.pre = []; this.preSamples = 0;
    } else this.keep(samples.slice(), voiced);
    if (this.quiet >= .5) {
      const chunks = this.chunks.some(chunk => chunk.voiced) ? this.chunks.map(chunk => chunk.pcm) : [];
      this.chunks = []; this.reset();
      return { chunks, sampleRate: this.sampleRate, goesOn: false };
    }
    if (this.samples < this.sampleRate * this.partSeconds) return;
    const part = this.chunks.splice(0, this.quietest());
    this.samples = this.chunks.reduce((sum, chunk) => sum + chunk.pcm.length, 0);
    return { chunks: part.map(chunk => chunk.pcm), sampleRate: this.sampleRate, goesOn: true };
  }
  private keep(pcm: Float32Array, voiced: boolean) {
    this.chunks.push({ pcm, voiced, power: pcm.reduce((sum, sample) => sum + sample * sample, 0) / pcm.length });
    this.samples += pcm.length;
  }
  /** Index after the calmest moment in the last third of the part. */
  private quietest(): number {
    const earliest = this.sampleRate * this.partSeconds * 2 / 3;
    let best = this.chunks.length, lowest = Infinity, start = 0;
    this.chunks.forEach((chunk, index) => {
      start += chunk.pcm.length;
      const power = [-2, -1, 0, 1, 2].reduce((sum, offset) => sum + (3 - Math.abs(offset)) * (this.chunks[index + offset] ?? chunk).power, 0);
      if (start >= earliest && power < lowest) { lowest = power; best = index + 1; }
    });
    return best;
  }
}
