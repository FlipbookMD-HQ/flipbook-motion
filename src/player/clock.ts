/**
 * Plays the track and tells the time that is heard now. The picture always follows this clock, so
 * slow drawing skips frames and never delays the sound. Without a track, it is a silent clock.
 */
export class SoundClock {
  readonly #context = new AudioContext();
  #buffer: AudioBuffer | null = null;
  #source: AudioBufferSourceNode | null = null;
  /** The scene time when the sound last started, and the audio time when that was. */
  #from = 0;
  #startedAt = 0;
  playing = false;
  duration = 0;

  decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.#context.decodeAudioData(data);
  }

  /** Changes the track at the same moment of the scene, also while it plays. */
  load(buffer: AudioBuffer | null, duration: number) {
    const time = Math.min(this.time, duration);
    this.#buffer = buffer;
    this.duration = duration;
    this.seek(time);
  }

  get time(): number {
    if (!this.playing) return this.#from;
    // Sound reaches the speakers a little later than the context's own time.
    const heard = this.#context.currentTime - (this.#context.outputLatency || 0);
    return Math.min(this.duration, this.#from + Math.max(0, heard - this.#startedAt));
  }

  /** Returns false when the browser does not allow sound yet. */
  async play(): Promise<boolean> {
    // A blocked context never answers, so do not wait for it forever.
    const blocked = new Promise((resolve) => setTimeout(resolve, 1000));
    await Promise.race([this.#context.resume(), blocked]);
    if (this.#context.state !== "running") return false;
    if (this.#from >= this.duration) this.#from = 0;
    this.playing = true;
    this.#start();
    return true;
  }

  pause() {
    this.#from = this.time;
    this.playing = false;
    this.#stop();
  }

  seek(time: number) {
    this.#from = Math.min(Math.max(0, time), this.duration);
    if (this.playing) this.#start();
  }

  #start() {
    this.#stop();
    this.#startedAt = this.#context.currentTime;
    if (!this.#buffer || this.#from >= this.#buffer.duration) return;
    this.#source = this.#context.createBufferSource();
    this.#source.buffer = this.#buffer;
    this.#source.connect(this.#context.destination);
    this.#source.start(this.#startedAt, this.#from);
  }

  #stop() {
    this.#source?.stop();
    this.#source?.disconnect();
    this.#source = null;
  }
}
