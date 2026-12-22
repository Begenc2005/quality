/** Soft sounds, made from noise and sine waves on the spot. Off until the user turns them on. */
export type SoundName = "land" | "shutter" | "water" | "tick" | "clip" | "lamp";

export class Sounds {
  on = false;
  private context: AudioContext | null = null;
  private noise: AudioBuffer | null = null;

  play(name: SoundName) {
    if (!this.on) return;
    const c = (this.context ??= new AudioContext());
    if (c.state === "suspended") void c.resume();
    switch (name) {
      case "land": this.hiss(0.16, 420, 0.7, 0.22); this.tone(92, 0.12, 0.16); break;
      case "shutter": this.hiss(0.03, 3200, 1.2, 0.22); this.hiss(0.05, 1900, 1.5, 0.20, 0.07); this.tone(150, 0.04, 0.10); break;
      case "water": for (let i = 0; i < 5; i++) this.tone(320 + Math.random() * 380, 0.09, 0.05, 0.04 * i, 1.6); this.hiss(0.5, 700, 0.6, 0.05); break;
      case "tick": this.hiss(0.015, 4200, 2, 0.12); this.tone(900, 0.02, 0.03); break;
      case "clip": this.hiss(0.02, 2400, 2, 0.16); this.tone(420, 0.05, 0.05); break;
      case "lamp": this.hiss(0.02, 2600, 2, 0.14); this.tone(118, 0.5, 0.03); break;
    }
  }
  private out(volume: number, length: number, delay: number) {
    const c = this.context!, g = c.createGain(), t = c.currentTime + delay;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(volume, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    g.connect(c.destination);
    return { g, t };
  }
  private hiss(length: number, frequency: number, q: number, volume: number, delay = 0) {
    const c = this.context!;
    if (!this.noise) {
      this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const s = c.createBufferSource(), f = c.createBiquadFilter(), { g, t } = this.out(volume, length, delay);
    s.buffer = this.noise;
    f.type = "bandpass";
    f.frequency.value = frequency;
    f.Q.value = q;
    s.connect(f).connect(g);
    s.start(t, Math.random() * 0.5, length + 0.05);
  }
  private tone(frequency: number, length: number, volume: number, delay = 0, rise = 1) {
    const o = this.context!.createOscillator(), { g, t } = this.out(volume, length, delay);
    o.frequency.setValueAtTime(frequency, t);
    o.frequency.exponentialRampToValueAtTime(frequency * rise, t + length);
    o.connect(g);
    o.start(t);
    o.stop(t + length + 0.05);
  }
}
