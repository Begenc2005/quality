import { clamp } from "./math.ts";

/** Set from the system's "reduce motion" setting: no bounce, no swing, short moves. */
export const motion = { reduced: false };

/**
 * A damped spring. Changing `target` in the middle of a movement keeps the current
 * speed, so every animation can be interrupted at any moment.
 */
export class Spring {
  value: number;
  target: number;
  speed = 0;
  constructor(value: number, public frequency = 1.6, public damping = 1) {
    this.value = this.target = value;
  }
  to(target: number) { this.target = target; }
  set(value: number) { this.value = this.target = value; this.speed = 0; }
  step(dt: number) {
    const w = 2 * Math.PI * (motion.reduced ? Math.max(this.frequency, 1.4) : this.frequency);
    const z = motion.reduced ? 1 : this.damping;
    // Small steps keep stiff springs stable when a frame takes long.
    const n = Math.ceil(clamp(dt, 0, 0.1) / 0.008);
    const h = clamp(dt, 0, 0.1) / Math.max(1, n);
    for (let i = 0; i < n; i++) {
      this.speed += (w * w * (this.target - this.value) - 2 * z * w * this.speed) * h;
      this.value += this.speed * h;
    }
  }
  get resting() { return Math.abs(this.target - this.value) < 0.0006 && Math.abs(this.speed) < 0.002; }
}

export class Springs<K extends string> {
  readonly all: Record<K, Spring>;
  constructor(values: Record<K, number>, frequency = 1.6, damping = 1) {
    this.all = {} as Record<K, Spring>;
    for (const key in values) this.all[key] = new Spring(values[key], frequency, damping);
  }
  to(targets: Partial<Record<K, number>>) { for (const k in targets) this.all[k].to(targets[k] as number); }
  set(values: Partial<Record<K, number>>) { for (const k in values) this.all[k].set(values[k] as number); }
  tune(frequency: number, damping: number) { for (const k in this.all) { this.all[k].frequency = frequency; this.all[k].damping = damping; } }
  step(dt: number) { for (const k in this.all) this.all[k].step(dt); }
  v(key: K) { return this.all[key].value; }
  get resting() { for (const k in this.all) if (!this.all[k].resting) return false; return true; }
}
