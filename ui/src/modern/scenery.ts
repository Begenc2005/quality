/**
 * The picture behind the start screen: a lake at dusk, or in the morning for the light theme.
 * It is drawn twice, once sharp and once the way a lens shows it out of focus, where every
 * small light becomes a disc. The window shows the soft one and the frame cuts out the sharp one.
 */
import { clamp, mix } from "../math.ts";

export interface Scenery { sharp: HTMLCanvasElement; soft: HTMLCanvasElement }
type Rgb = [number, number, number];
const css = (c: Rgb, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

const DUSK = {
  sky: [[0, [13, 20, 42]], [0.42, [38, 52, 98]], [0.74, [118, 92, 134]], [0.92, [232, 140, 104]], [1, [255, 190, 128]]] as [number, Rgb][],
  far: [128, 96, 130] as Rgb, near: [10, 14, 24] as Rgb, water: [16, 23, 44] as Rgb, glow: [255, 178, 112] as Rgb,
  lights: [[255, 196, 120], [255, 170, 92], [255, 226, 176], [255, 120, 84], [132, 206, 230]] as Rgb[], stars: 150,
};
const MORNING = {
  sky: [[0, [92, 146, 200]], [0.45, [158, 196, 226]], [0.8, [226, 230, 228]], [1, [255, 226, 192]]] as [number, Rgb][],
  far: [168, 188, 206] as Rgb, near: [22, 44, 50] as Rgb, water: [94, 138, 168] as Rgb, glow: [255, 240, 206] as Rgb,
  lights: [[255, 252, 240], [255, 244, 214], [240, 250, 255]] as Rgb[], stars: 0,
};

function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Smooth noise in one dimension with finer and finer waves. */
function ridge(seed: number) {
  const r = random(seed), points = Array.from({ length: 512 }, () => r());
  const at = (x: number) => { const i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f); return mix(points[((i % 512) + 512) % 512], points[(((i + 1) % 512) + 512) % 512], s); };
  return (x: number) => at(x) * 0.55 + at(x * 2.3 + 40) * 0.25 + at(x * 5.1 + 90) * 0.12 + at(x * 13 + 9) * 0.05 + at(x * 31) * 0.03;
}

export function scenery(width: number, height: number, dark: boolean): Scenery {
  const P = dark ? DUSK : MORNING, zoom = Math.min(1.5, devicePixelRatio || 1, 2200 / Math.max(width, height));
  const W = Math.round(width * zoom), H = Math.round(height * zoom), u = Math.min(H, W * 0.9) / 900;   // u: one design pixel
  const make = (w: number, h: number) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return [c, c.getContext("2d", { willReadFrequently: ((window as any).__skip ?? "").includes("w") })!] as const; };
  const [sharp, g] = make(W, H);
  if (((window as any).__skip ?? "").includes("v")) return { sharp, soft: make(60, 60)[0] };
  const tall = H > W;
  const shore = Math.round(H * (tall ? 0.5 : 0.555)), sunX = W * 0.64;

  const sky = g.createLinearGradient(0, 0, 0, shore);
  for (const [at, c] of P.sky) sky.addColorStop(at, css(c));
  g.fillStyle = sky;
  g.fillRect(0, 0, W, shore + 1);
  const r = random(11);
  for (let i = 0; i < P.stars; i++) {
    const y = r() * r() * shore * 0.75;
    g.fillStyle = css([255, 250, 240], (1 - y / shore) * (0.25 + r() * 0.7));
    g.beginPath(); g.arc(r() * W, y, (0.5 + r() * r() * 1.1) * u, 0, 7); g.fill();
  }
  const halo = g.createRadialGradient(sunX, shore * 0.93, 0, sunX, shore * 0.93, H * 0.42);
  halo.addColorStop(0, css(P.glow, dark ? 0.75 : 0.95)); halo.addColorStop(0.25, css(P.glow, 0.32)); halo.addColorStop(1, css(P.glow, 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, W, shore + 1);
  // Thin clouds that catch the last light.
  for (let i = 0; i < 26; i++) {
    const y = shore * (0.28 + r() * 0.55), x = r() * W, w = (150 + r() * 330) * u, h = (5 + r() * 13) * u;
    const c = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    c.addColorStop(0, css(blend(P.glow, [255, 255, 255], dark ? 0 : 0.6), 0.17 * (0.4 + r() * 0.6))); c.addColorStop(1, css(P.glow, 0));
    g.save(); g.translate(x, y); g.scale(w, h); g.fillStyle = c; g.fillRect(-1, -1, 2, 2); g.restore();
  }

  // Mountains, each nearer one darker.
  const layers = 4;
  for (let k = 0; k < layers; k++) {
    const t = k / (layers - 1), line = ridge(70 + k * 17), base = shore - (1 - t) * 46 * u, high = (210 - 130 * t) * u;
    const c = blend(P.far, P.near, 0.12 + t * 0.62), top = base - high;
    const fill = g.createLinearGradient(0, top, 0, base);
    fill.addColorStop(0, css(c)); fill.addColorStop(1, css(blend(c, P.glow, (1 - t) * 0.42 + 0.05)));
    g.fillStyle = fill;
    g.beginPath(); g.moveTo(0, shore + 2);
    for (let x = 0; x <= W + 2; x += 2) g.lineTo(x, base - line(x / ((330 - 150 * t) * u) + k * 31) * high);
    g.lineTo(W, shore + 2); g.fill();
  }

  // The lake mirrors what stands above it.
  const depth = H - shore;
  g.save();
  g.beginPath(); g.rect(0, shore, W, depth); g.clip();
  g.translate(0, shore); g.scale(1, -0.72); g.globalAlpha = 0.86;
  g.drawImage(sharp, 0, 0, W, shore, 0, -shore, W, shore);
  g.restore();
  const water = g.createLinearGradient(0, shore, 0, H);
  water.addColorStop(0, css(P.water, 0.16)); water.addColorStop(0.55, css(P.water, 0.66)); water.addColorStop(1, css(P.water, 0.95));
  g.fillStyle = water;
  g.fillRect(0, shore, W, depth);
  for (let i = 0; i < 520; i++) {
    const t = r() ** 1.6, y = shore + 2 * u + t * depth * 0.62, near = Math.exp(-(((r() - 0.5) * 2.4) ** 2) * 2);
    const x = sunX + (r() - 0.5) * W * (0.10 + t * 0.7), w = (5 + t * 46) * u * (0.4 + r());
    g.fillStyle = r() < 0.6 ? css(P.glow, 0.34 * near * (1 - t * 0.6)) : css(P.water, 0.35);
    g.fillRect(x - w / 2, y, w, Math.max(1, (0.7 + t * 2) * u));
  }

  // A village on the far shore. On the morning lake the lights are the sun on the waves.
  const lights = Array.from({ length: dark ? 84 : 60 }, () => {
    const group = r() < 0.62 ? 0.27 + (r() + r() + r() - 1.5) * 0.15 : r();
    return dark
      ? { x: group * W, y: shore - (1.5 + r() * r() * 34) * u, size: 0.7 + r() * 1.1, c: P.lights[Math.floor(r() * r() * P.lights.length)] }
      : { x: sunX + (r() + r() - 1) * W * 0.36, y: shore + (6 + r() * r() * 190) * u, size: 0.6 + r(), c: P.lights[Math.floor(r() * P.lights.length)] };
  });

  // The hill in front, with pines. It stays dark, because the words of the start screen stand on it.
  const front = ridge(303), hill = (x: number) => H * (tall ? 0.70 : 0.80) - (front(x / (520 * u)) - 0.5) * 190 * u - Math.max(0, 1 - x / (W * 0.45)) * 36 * u;
  const pine = (x: number, y: number, tall: number, c: string) => {
    g.fillStyle = c;
    g.fillRect(x - tall * 0.012, y - tall * 0.16, tall * 0.024, tall * 0.2);
    const n = Math.max(7, Math.round(tall / (6 * u)));
    g.beginPath();
    g.moveTo(x, y - tall);
    for (let i = 1; i <= n; i++) { const t = i / n, w = tall * 0.20 * t ** 0.85 * (0.75 + r() * 0.45); g.lineTo(x + w, y - tall * (1 - t * 0.92)); g.lineTo(x + w * 0.42, y - tall * (1 - t * 0.92) - tall * 0.012); }
    for (let i = n; i >= 1; i--) { const t = i / n, w = tall * 0.20 * t ** 0.85 * (0.75 + r() * 0.45); g.lineTo(x - w * 0.42, y - tall * (1 - t * 0.92) - tall * 0.012); g.lineTo(x - w, y - tall * (1 - t * 0.92)); }
    g.fill();
  };
  const back = css(blend(P.near, P.water, 0.34)), fore = css(P.near);
  for (let i = 0; i < 90; i++) { const x = r() * W; pine(x, hill(x) + 8 * u, (26 + r() * 52) * u, back); }
  g.fillStyle = fore;
  g.beginPath(); g.moveTo(0, H);
  for (let x = 0; x <= W + 2; x += 2) g.lineTo(x, hill(x));
  g.lineTo(W, H); g.fill();
  for (let i = 0; i < 46; i++) { const x = r() < 0.5 ? r() * W * 0.36 : W * (0.72 + r() * 0.3), s = r(); pine(x, hill(x) + (6 + s * 40) * u, (60 + s * s * 170) * u, fore); }
  g.strokeStyle = fore; g.lineWidth = Math.max(1, 1.1 * u);
  g.beginPath();
  for (let x = 0; x < W; x += 2.6 * u) { const y = hill(x) + 2 * u; g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 7 * u, y - (4 + r() * 11) * u); }
  g.stroke();

  // Out of focus: the land melts, and each light opens into a disc.
  const sw = Math.min(W, 900), sh = Math.round((sw * H) / W), [soft, s] = make(sw, sh), wide = sh * 0.02;
  if (!((window as any).__skip ?? "").includes("b")) s.filter = `blur(${wide}px)`;
  s.drawImage(sharp, -wide * 2, -wide * 2, sw + wide * 4, sh + wide * 4);
  s.filter = "none";
  s.globalCompositeOperation = "screen";
  const q = sw / W;
  for (const l of lights) {
    const x = l.x * q, y = l.y * q, size = sh * (dark ? 0.019 : 0.016) * (0.75 + l.size * 0.35);
    const disc = s.createRadialGradient(x, y, 0, x, y, size);
    disc.addColorStop(0, css(l.c, dark ? 0.24 : 0.28)); disc.addColorStop(0.82, css(l.c, dark ? 0.30 : 0.34)); disc.addColorStop(0.93, css(l.c, dark ? 0.44 : 0.46)); disc.addColorStop(1, css(l.c, 0));
    s.fillStyle = disc;
    s.beginPath(); s.arc(x, y, size, 0, 7); s.fill();
    if (dark) { s.globalAlpha = 0.5; s.beginPath(); s.save(); s.translate(0, 2 * shore * q - 2 * y + size * 2.4); s.arc(x, y, size, 0, 7); s.fill(); s.restore(); s.globalAlpha = 1; }
  }

  g.globalCompositeOperation = "screen";
  for (const l of lights) {
    const size = l.size * 1.5 * u, shine = g.createRadialGradient(l.x, l.y, 0, l.x, l.y, size * 5);
    shine.addColorStop(0, css(l.c, 0.5)); shine.addColorStop(1, css(l.c, 0));
    g.fillStyle = shine; g.fillRect(l.x - size * 5, l.y - size * 5, size * 10, size * 10);
    g.fillStyle = css(blend(l.c, [255, 255, 255], 0.55));
    g.beginPath(); g.arc(l.x, l.y, size * 0.8, 0, 7); g.fill();
    if (!dark) continue;
    const long = (30 + l.size * 60) * u, streak = g.createLinearGradient(0, shore, 0, shore + long);
    streak.addColorStop(0, css(l.c, 0.55)); streak.addColorStop(1, css(l.c, 0));
    g.fillStyle = streak;
    for (let y = 0; y < long; y += 2.4 * u) g.fillRect(l.x - size * (0.4 + r()), shore + y, size * (0.8 + r() * 1.8), 1.3 * u);
  }
  return { sharp, soft: grain(soft, clamp(sw, 1, 900)) };
}

/** A trace of noise, so that soft gradients show no steps. */
export function grain(canvas: HTMLCanvasElement, seed = 5): HTMLCanvasElement {
  if (((window as any).__skip ?? "").includes("r")) return canvas;
  const g = canvas.getContext("2d")!, r = random(seed), d = g.getImageData(0, 0, canvas.width, canvas.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) { const n = (r() - 0.5) * 5; p[i] += n; p[i + 1] += n; p[i + 2] += n; }
  g.putImageData(d, 0, 0);
  return canvas;
}
