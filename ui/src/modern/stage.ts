/**
 * The one frame that every screen shares. It never disappears between two screens: it moves, changes
 * its shape and pulls focus. All of it is drawn on one canvas, and only while something is changing.
 */
import { clamp, mix } from "../math.ts";
import { Spring, Springs, motion } from "../spring.ts";
import type { Photo } from "./photo.ts";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Patch { before: ImageBitmap; after: ImageBitmap; area: Rect }

export function fit(room: Rect, aspect: number): Rect {
  const w = Math.min(room.w, room.h * aspect), h = w / aspect;
  return { x: room.x + (room.w - w) / 2, y: room.y + (room.h - h) / 2, w, h };
}

export class Stage {
  private g: CanvasRenderingContext2D;
  private request = 0;
  private last = 0;
  private W = 1;
  private H = 1;
  private dpr = 1;
  readonly frame = new Springs({ x: 0, y: 0, w: 100, h: 100, r: 26, alpha: 1 }, 1.95, 1);
  /** 0 = sharp, 1 = as far out of focus as it goes. */
  readonly defocus = new Spring(0, 0.85, 1);
  /** Share of the frame, from the left, that shows the original. */
  readonly split = new Spring(0, 1.15, 0.86);
  readonly crop = new Springs({ k: 1, x: 0, y: 0 }, 2.1, 1);
  readonly scenery = new Spring(1, 1.2, 1);      // the landscape of the start screen in the frame
  readonly live = new Spring(0, 1.4, 1);         // the camera in the frame
  private fresh = new Spring(1, 1.2, 1);         // a new photo fades over the one before
  readonly bracket = new Springs({ x: 0, y: 0, w: 1, h: 1, alpha: 0 }, 2.2, 1);
  photo: Photo | null = null;
  private previous: Photo | null = null;
  landscape: HTMLCanvasElement | null = null;
  video: HTMLVideoElement | null = null;
  mirrored = false;
  hole = false;                                  // the native camera lies behind the page
  solid = "#17181a";
  patch: Patch | null = null;
  comparing = false;
  enhancing = false;
  grid = { columns: 1, rows: 1, value: new Float32Array(1) };
  private mask = document.createElement("canvas");
  private layer = document.createElement("canvas");
  private maskStale = true;
  /** Called for every drawn frame, so that handles and labels stay with the picture. */
  onFrame: (() => void) | null = null;
  onSlow: ((milliseconds: number) => void) | null = null;
  private times: number[] = [];

  constructor(readonly canvas: HTMLCanvasElement) { this.g = canvas.getContext("2d", { willReadFrequently: ((window as any).__skip ?? "").includes("p") })!; }

  resize(w: number, h: number) {
    this.W = w;
    this.H = h;
    this.dpr = Math.min(devicePixelRatio || 1, 2, 2600 / Math.max(w, h));
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.wake();
  }
  wake() { if (!this.request) { this.last = 0; this.request = requestAnimationFrame(this.tick); } }

  // ------------------------------------------------------------- the frame

  rect(): Rect { const f = this.frame; return { x: f.v("x"), y: f.v("y"), w: Math.max(1, f.v("w")), h: Math.max(1, f.v("h")) }; }
  goal(): Rect { const a = this.frame.all; return { x: a.x.target, y: a.y.target, w: a.w.target, h: a.h.target }; }
  move(r: Rect, radius = 18, now = false) {
    const goal = { ...r, r: radius };
    if (now) this.frame.set(goal); else this.frame.to(goal);
    this.wake();
  }
  show(photo: Photo | null, now = false) {
    if (photo === this.photo) return;
    if (this.previous && this.previous !== photo) this.previous.close();
    this.previous = now ? null : this.photo;
    this.photo = photo;
    this.patch = null;
    this.crop.set({ k: 1, x: 0, y: 0 });
    this.fresh.set(now ? 1 : 0);
    this.fresh.to(1);
    this.wake();
  }

  // ------------------------------------------------------------- tiles

  tiles(columns: number, rows: number) {
    this.grid = { columns, rows, value: new Float32Array(columns * rows) };
    this.maskStale = true;
    this.bracket.to({ alpha: 0 });
  }
  finish(index: number) {
    const v = this.grid.value;
    if (v[index] === 0) v[index] = 0.001;
    this.maskStale = true;
    this.point();
    this.wake();
  }
  finishAll() { this.grid.value.forEach((v, i) => { if (v === 0) this.grid.value[i] = 0.001; }); this.maskStale = true; this.bracket.to({ alpha: 0 }); this.wake(); }
  /** The brackets lie on the tile that the AI is reading now. */
  point() {
    const at = this.grid.value.indexOf(0), b = this.bracket;
    if (at < 0) { b.to({ alpha: 0 }); return; }
    const { columns, rows } = this.grid, goal = { x: (at % columns) / columns, y: Math.floor(at / columns) / rows, w: 1 / columns, h: 1 / rows };
    if (b.v("alpha") < 0.02) b.set(goal);
    b.to({ ...goal, alpha: 1 });
    this.wake();
  }
  /** How developed every place is, small and soft. The edge lies exactly on the border of the finished tiles. */
  private drawMask() {
    const { columns, rows, value } = this.grid, n = clamp(Math.floor(220 / Math.max(columns, rows)), 6, 28), w = columns * n, h = rows * n, m = this.mask;
    if (m.width !== w || m.height !== h) { m.width = w; m.height = h; }
    const g = m.getContext("2d")!, d = g.createImageData(w, h), p = d.data, soft = 0.12;
    const ramp = (v: number) => { const t = clamp((v + soft) / (2 * soft), 0, 1); return t * t * (3 - 2 * t); };
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const gx = (x + 0.5) / n, gy = (y + 0.5) / n, cx = Math.floor(gx), cy = Math.floor(gy);
        let settled = 1, unsettled = 1, started = 1, waiting = 1, coming = 0;
        for (let j = Math.max(0, cy - 1); j <= Math.min(rows - 1, cy + 1); j++)
          for (let i = Math.max(0, cx - 1); i <= Math.min(columns - 1, cx + 1); i++) {
            const t = value[j * columns + i], dx = Math.max(Math.abs(gx - i - 0.5) - 0.5, 0), dy = Math.max(Math.abs(gy - j - 0.5) - 0.5, 0), away = Math.hypot(dx, dy);
            if (t >= 1) settled = Math.min(settled, away); else unsettled = Math.min(unsettled, away);
            if (t > 0) started = Math.min(started, away); else waiting = Math.min(waiting, away);
            if (t > 0 && t < 1 && away < 0.5) coming = Math.max(coming, t * t * (3 - 2 * t));
          }
        p[(y * w + x) * 4 + 3] = 255 * Math.max(ramp(unsettled - settled), ramp(waiting - started) * coming);
      }
    g.putImageData(d, 0, 0);
    this.maskStale = false;
  }

  // ------------------------------------------------------------- zoom

  /** Where the whole picture lies on the screen, also the part outside the frame. */
  image(r = this.rect(), aspect = this.photo?.aspect ?? 1, moving = true): Rect {
    const c = this.crop.all, k = moving ? c.k.value : c.k.target, w = Math.max(r.w, r.h * aspect) * k, h = w / aspect;
    return { x: r.x + r.w / 2 + (moving ? c.x.value : c.x.target) * w - w / 2, y: r.y + r.h / 2 + (moving ? c.y.value : c.y.target) * h - h / 2, w, h };
  }

  // ------------------------------------------------------------- drawing

  private tick = (now: number) => {
    this.request = 0;
    const real = this.last ? (now - this.last) / 1000 : 1 / 60, dt = Math.min(real, 0.1);
    if (this.last && !this.enhancing) this.measure(now - this.last);
    this.last = now;
    let moving = this.live.value > 0.001 && !!this.video && !this.hole;
    for (const s of [this.defocus, this.split, this.scenery, this.live, this.fresh]) { s.step(dt); moving ||= !s.resting; }
    this.frame.step(dt); this.crop.step(dt); this.bracket.step(dt);
    const a = this.frame.all;
    moving ||= [a.x, a.y, a.w, a.h, a.r].some((s) => Math.abs(s.target - s.value) > 0.15 || Math.abs(s.speed) > 2) || !a.alpha.resting || !this.crop.resting || !this.bracket.resting;
    const v = this.grid.value;
    for (let i = 0; i < v.length; i++) if (v[i] > 0 && v[i] < 1) { v[i] = Math.min(1, v[i] + real / (motion.reduced ? 0.2 : 0.9)); this.maskStale = true; moving = true; }
    if (!moving) {
      for (const k in a) { const s = a[k as keyof typeof a]; s.set(s.target); }
      if (this.previous && this.fresh.value > 0.99) { this.previous.close(); this.previous = null; }
    }
    this.draw(!moving);
    this.onFrame?.();
    if (moving) this.request = requestAnimationFrame(this.tick); else this.times = [];
  };
  private measure(ms: number) {
    this.times.push(ms);
    if (this.times.length < 24) return;
    const middle = [...this.times].sort((a, b) => a - b)[12];
    this.times = [];
    this.onSlow?.(middle);
  }

  private path(r: Rect, radius: number) {
    const g = this.g, q = Math.min(radius, r.w / 2, r.h / 2);
    g.beginPath();
    g.moveTo(r.x + q, r.y);
    g.arcTo(r.x + r.w, r.y, r.x + r.w, r.y + r.h, q); g.arcTo(r.x + r.w, r.y + r.h, r.x, r.y + r.h, q);
    g.arcTo(r.x, r.y + r.h, r.x, r.y, q); g.arcTo(r.x, r.y, r.x + r.w, r.y, q);
    g.closePath();
  }
  /** The photo at a given focus: between two soft copies, the way a lens turns. */
  private focus(photo: Photo, amount: number, i: Rect) {
    const g = this.g, all = [photo.before, ...photo.soft], at = clamp(amount, 0, 1) * (all.length - 1), k = Math.floor(at), alpha = g.globalAlpha;
    g.drawImage(all[k], i.x, i.y, i.w, i.h);
    if (at - k > 0.004 && all[k + 1]) { g.globalAlpha = alpha * (at - k); g.drawImage(all[k + 1], i.x, i.y, i.w, i.h); g.globalAlpha = alpha; }
  }
  private draw(still: boolean) {
    const g = this.g, f = this.rect(), alpha = clamp(this.frame.v("alpha"), 0, 1), radius = this.frame.v("r");
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, this.W, this.H);
    if (this.hole) {
      g.fillStyle = this.solid;
      g.fillRect(0, 0, this.W, this.H);
      g.globalCompositeOperation = "destination-out";
      this.path(f, radius);
      g.globalAlpha = clamp(this.live.value, 0, 1);
      g.fill();
      return;
    }
    if (alpha <= 0.002 || ((window as any).__skip ?? "").includes("s")) return;
    g.imageSmoothingQuality = still ? "high" : "medium";
    const photo = this.photo, scene = clamp(this.scenery.value, 0, 1);

    // The photo lights up what lies behind it.
    if (photo && scene < 0.99) {
      const e = photo.glow, k = 1.02, gw = f.w * k * (e.width / (e.width - 76)), gh = f.h * k * (e.height / (e.height - 76));
      g.globalAlpha = alpha * 0.62 * (1 - scene);
      g.drawImage(e, f.x + f.w / 2 - gw / 2, f.y + f.h / 2 - gh / 2 + f.h * 0.035, gw, gh);
    }
    g.save();
    this.path(f, radius);
    if (!((window as any).__skip ?? "").includes("c")) g.clip();
    g.globalAlpha = alpha;
    if (photo && scene < 1) {
      const old = this.previous, fresh = clamp(this.fresh.value, 0, 1);
      if (old && fresh < 1) this.focus(old, 1, this.image(f, old.aspect));
      g.globalAlpha = alpha * (old ? fresh : 1);
      const i = this.image(f, photo.aspect), blur = this.defocus.value;
      if (this.enhancing) {
        this.focus(photo, blur, i);
        if (photo.work && this.grid.value.some((v) => v > 0)) this.developed(photo, f, i);
      } else if (this.comparing && photo.after) {
        const line = f.x + clamp(this.split.value, 0, 1) * f.w;
        g.drawImage(photo.after, i.x, i.y, i.w, i.h);
        const p = this.patch, lay = (b: ImageBitmap) => g.drawImage(b, i.x + p!.area.x * i.w, i.y + p!.area.y * i.h, p!.area.w * i.w, p!.area.h * i.h);
        if (p) lay(p.after);
        if (line > f.x + 0.2) {
          g.save();
          g.beginPath(); g.rect(f.x, f.y, line - f.x, f.h); g.clip();
          g.drawImage(photo.before, i.x, i.y, i.w, i.h);
          if (p) lay(p.before);
          g.restore();
        }
      } else this.focus(photo, blur, i);
    }
    if (this.video && this.live.value > 0.002 && this.video.videoWidth) this.camera(f, alpha);
    if (scene > 0.002 && this.landscape) {
      const l = this.landscape;
      g.globalAlpha = alpha * scene;
      g.drawImage(l, 0, 0, this.W, this.H);
      // Darker towards the words.
      const shade = g.createLinearGradient(0, f.y + f.h, 0, f.y + f.h * 0.42);
      shade.addColorStop(0, "rgba(8,12,18,.62)");
      shade.addColorStop(0.5, "rgba(8,12,18,.34)");
      shade.addColorStop(1, "rgba(8,12,18,0)");
      g.fillStyle = shade;
      g.fillRect(f.x, f.y, f.w, f.h);
    }
    g.restore();
    g.globalAlpha = alpha * 0.14;
    g.strokeStyle = "#fff";
    g.lineWidth = 1;
    this.path({ x: f.x + 0.5, y: f.y + 0.5, w: f.w - 1, h: f.h - 1 }, radius - 0.5);
    g.stroke();
  }
  /** The finished tiles, sharp, over the soft photo. */
  private developed(photo: Photo, f: Rect, i: Rect) {
    const l = this.layer, w = Math.min(photo.work!.width, Math.round(f.w * this.dpr)), h = Math.max(1, Math.round((w * i.h) / i.w)), g = l.getContext("2d")!;
    if (l.width !== w || l.height !== h) { l.width = w; l.height = h; }
    if (this.maskStale) this.drawMask();
    g.globalCompositeOperation = "copy";
    g.drawImage(photo.work!, 0, 0, w, h);
    g.globalCompositeOperation = "destination-in";
    g.imageSmoothingQuality = "medium";
    g.drawImage(this.mask, 0, 0, w, h);
    this.g.drawImage(l, i.x, i.y, i.w, i.h);
  }
  private camera(f: Rect, alpha: number) {
    const g = this.g, v = this.video!, aspect = v.videoWidth / v.videoHeight, w = Math.max(f.w, f.h * aspect), h = w / aspect, blur = clamp(this.defocus.value, 0, 1);
    g.save();
    g.translate(f.x + f.w / 2, f.y + f.h / 2);
    if (this.mirrored) g.scale(-1, 1);
    g.globalAlpha = alpha * clamp(this.live.value, 0, 1);
    if (blur > 0.02) {
      // A small copy is soft by itself: cheap enough for every frame.
      const l = this.layer, s = Math.round(mix(360, 26, Math.sqrt(blur))), t = l.getContext("2d")!;
      l.width = s; l.height = Math.max(1, Math.round(s / aspect));
      t.drawImage(v, 0, 0, l.width, l.height);
      g.drawImage(l, -w / 2, -h / 2, w, h);
    } else g.drawImage(v, -w / 2, -h / 2, w, h);
    g.restore();
  }
}
