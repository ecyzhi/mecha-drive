// Everything you hear is synthesised with the Web Audio API: no audio files.

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private engineOsc: OscillatorNode[] = [];
  private engineFilter!: BiquadFilterNode;
  private boostGain!: GainNode;
  private musicGain!: GainNode;
  private noise!: AudioBuffer;
  private musicTimer = 0;
  private chordIndex = 0;
  muted = false;
  musicOn = true;

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    // Pink-ish noise buffer
    const len = ctx.sampleRate * 3;
    this.noise = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = this.noise.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.95 * b2 + w * 0.048;
        d[i] = (b0 + b1 + b2 + w * 0.02) * 2.2;
      }
    }

    // Wind
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.6;
    this.windFilter.frequency.value = 500;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
    wind.start();

    // Engine hum: detuned saws through a low-pass
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 300;
    this.engineFilter.Q.value = 2;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    for (const detune of [-8, 7, 1200]) {
      const o = ctx.createOscillator();
      o.type = detune === 1200 ? 'triangle' : 'sawtooth';
      o.frequency.value = 55;
      o.detune.value = detune;
      o.connect(this.engineFilter);
      o.start();
      this.engineOsc.push(o);
    }
    this.engineFilter.connect(this.engineGain).connect(this.master);

    // Boost roar
    const roar = ctx.createBufferSource();
    roar.buffer = this.noise;
    roar.loop = true;
    roar.playbackRate.value = 0.6;
    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'lowpass';
    roarFilter.frequency.value = 900;
    this.boostGain = ctx.createGain();
    this.boostGain.gain.value = 0;
    roar.connect(roarFilter).connect(this.boostGain).connect(this.master);
    roar.start();

    // Ambient music bus with a simple feedback delay for space
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.musicOn ? 0.22 : 0;
    const delay = ctx.createDelay(2);
    delay.delayTime.value = 0.42;
    const fb = ctx.createGain();
    fb.gain.value = 0.38;
    const wet = ctx.createGain();
    wet.gain.value = 0.5;
    this.musicGain.connect(this.master);
    this.musicGain.connect(delay);
    delay.connect(fb).connect(delay);
    delay.connect(wet).connect(this.master);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.1);
  }

  setMusic(on: boolean) {
    this.musicOn = on;
    if (this.ctx) this.musicGain.gain.setTargetAtTime(on ? 0.22 : 0, this.ctx.currentTime, 0.3);
  }

  update(dt: number, speed: number, throttle: number, boosting: boolean, landed: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const s = Math.min(1, speed / 260);
    this.windGain.gain.setTargetAtTime(landed ? 0.05 : 0.08 + s * 0.42, now, 0.2);
    this.windFilter.frequency.setTargetAtTime(300 + s * 1400, now, 0.2);
    const f = landed ? 40 : 50 + throttle * 40 + (boosting ? 30 : 0);
    for (const o of this.engineOsc) o.frequency.setTargetAtTime(f, now, 0.25);
    this.engineFilter.frequency.setTargetAtTime(200 + throttle * 600 + (boosting ? 900 : 0), now, 0.2);
    this.engineGain.gain.setTargetAtTime(landed ? 0.02 : 0.05 + throttle * 0.06, now, 0.3);
    this.boostGain.gain.setTargetAtTime(boosting ? 0.35 : 0, now, boosting ? 0.08 : 0.4);

    this.musicTimer -= dt;
    if (this.musicTimer <= 0 && this.musicOn) {
      this.playChord();
      this.musicTimer = 6.5;
    }
  }

  /** Slow pentatonic pads that drift through a few chords. */
  private playChord() {
    const ctx = this.ctx!;
    const chords = [
      [57, 64, 69, 71, 76],
      [53, 60, 65, 69, 72],
      [55, 62, 67, 71, 74],
      [52, 59, 64, 67, 71],
    ];
    const notes = chords[this.chordIndex % chords.length];
    this.chordIndex++;
    const t0 = ctx.currentTime + 0.05;
    notes.forEach((n, i) => {
      const freq = 440 * Math.pow(2, (n - 69) / 12);
      const o = ctx.createOscillator();
      o.type = i === 0 ? 'sine' : 'triangle';
      o.frequency.value = i === 0 ? freq / 2 : freq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(i === 0 ? 0.18 : 0.06, t0 + 2.2);
      g.gain.linearRampToValueAtTime(0, t0 + 7.5);
      o.connect(g).connect(this.musicGain);
      o.start(t0);
      o.stop(t0 + 7.6);
    });
    // A sparse plucked melody note
    const mel = notes[1 + Math.floor(Math.random() * (notes.length - 1))] + 12;
    this.pluck(440 * Math.pow(2, (mel - 69) / 12), t0 + 1.5 + Math.random() * 2, 0.07);
  }

  private pluck(freq: number, at: number, vol: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(vol, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 2.5);
    o.connect(g).connect(this.musicGain);
    o.start(at);
    o.stop(at + 2.6);
  }

  /** Bright chime for passing a ring; pitch rises with progress. */
  chime(step = 0) {
    const ctx = this.ctx;
    if (!ctx) return;
    const base = [72, 74, 76, 79, 81, 84][step % 6];
    const t = ctx.currentTime;
    [0, 7, 12].forEach((iv, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = 440 * Math.pow(2, (base + iv - 69) / 12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t + i * 0.06);
      g.gain.linearRampToValueAtTime(0.12, t + i * 0.06 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.06 + 1.2);
      o.connect(g).connect(this.master);
      o.start(t + i * 0.06);
      o.stop(t + i * 0.06 + 1.3);
    });
  }

  thud() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 220;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.7, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.6);
  }

  whoosh() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(2400, t + 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.4, t + 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 1);
  }
}
