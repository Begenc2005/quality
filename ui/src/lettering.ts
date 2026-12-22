/** Everything that is printed, engraved or painted on objects in the scene. */
export const SERIF = '"Gloock", serif';
export const MONO = '"Martian Mono", monospace';
export const INK = "#1C1917", PAPER = "#F3EEE3", RED = "#E2371F", AMBER = "#FF9A3C";

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.textBaseline = "alphabetic";
  return { c, g };
}
const spaced = (g: CanvasRenderingContext2D, em: string) => { if ("letterSpacing" in g) (g as { letterSpacing: string }).letterSpacing = em; };

/** The words on the blank sheet. */
export function sheetWords(width: number, height: number, hint: string) {
  const w = 1024, h = Math.round((w * height) / width);
  const { c, g } = canvas(w, h);
  g.fillStyle = INK;
  g.textAlign = "left";
  const size = w * 0.158;
  g.font = `${size}px ${SERIF}`;
  const x = w * 0.085, y = h * 0.5 - size * 0.62;
  g.fillText("Lay a", x, y);
  g.fillText("photo here", x, y + size * 1.02);
  g.font = `500 ${w * 0.0275}px ${MONO}`;
  spaced(g, "1px");
  hint.split("\n").forEach((line, i) => g.fillText(line, x + 4, y + size * 1.62 + i * w * 0.05));
  // Corner marks, as on the back of photo paper.
  g.strokeStyle = INK;
  g.lineWidth = 2.5;
  const m = w * 0.05, l = w * 0.045;
  for (const [cx, cy, sx, sy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) {
    g.beginPath();
    g.moveTo(cx + l * sx, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + l * sy);
    g.stroke();
  }
  return c;
}

/** Face of the timer dial with its three stops. The top of the canvas points away from the viewer. */
export const DIAL_STOPS = [-0.95, 0, 0.95];
export function dialFace() {
  const s = 1024, { c, g } = canvas(s, s);
  g.translate(s / 2, s / 2);
  g.strokeStyle = PAPER;
  g.fillStyle = PAPER;
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2, major = i % 5 === 0;
    g.save();
    g.rotate(a);
    g.globalAlpha = major ? 0.8 : 0.38;
    g.lineWidth = major ? 6 : 3;
    g.beginPath();
    g.moveTo(0, -s * 0.462);
    g.lineTo(0, -s * (major ? 0.42 : 0.44));
    g.stroke();
    g.restore();
  }
  g.textAlign = "center";
  g.textBaseline = "middle";
  ["1×", "2×", "4×"].forEach((label, i) => {
    const a = DIAL_STOPS[i];
    g.font = `${s * 0.17}px ${SERIF}`;
    g.fillText(label, Math.sin(a) * s * 0.315, -Math.cos(a) * s * 0.315);
  });
  g.globalAlpha = 0.75;
  g.font = `500 ${s * 0.031}px ${MONO}`;
  spaced(g, "4px");
  g.fillText("ENLARGE", 0, s * 0.27);
  return c;
}

/** Card frame of a filter, with a hole for the gel. */
export function filterCard(label: string, mark: string) {
  const w = 512, h = 640, { c, g } = canvas(w, h);
  g.fillStyle = PAPER;
  g.fillRect(0, 0, w, h);
  g.fillStyle = INK;
  g.textAlign = "left";
  g.font = `${label.length > 8 ? 62 : 92}px ${SERIF}`;
  g.fillText(label, 40, h - 62);
  g.font = `500 26px ${MONO}`;
  g.fillText(mark, 42, 58);
  g.globalCompositeOperation = "destination-out";
  g.beginPath();
  g.roundRect(40, 84, w - 80, h - 250, 14);
  g.fill();
  return c;
}

/** Text engraved around the lens barrel. */
export function lensEngraving() {
  const s = 2048, { c, g } = canvas(s, s);
  g.translate(s / 2, s / 2);
  g.fillStyle = "#fff";
  g.font = `500 ${s * 0.023}px ${MONO}`;
  g.textAlign = "center";
  const radius = (s * 1.185) / 2.8;
  const write = (text: string, middle: number) => {
    const step = 0.0445;
    [...text].forEach((letter, i) => {
      const a = middle + (i - (text.length - 1) / 2) * step;
      g.save();
      g.rotate(a);
      g.fillText(letter, 0, -radius);
      g.restore();
    });
  };
  write("SAFELIGHT  1:2.8  f=50mm", 0);
  write("MADE FOR THE DARK", Math.PI);
  return c;
}

/** A 256 x 256 tile of four independent soft noises that repeats without a seam. */
export function noisePixels() {
  const n = 256, out = new Uint8Array(n * n * 4);
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let channel = 0; channel < 4; channel++) {
    const sum = new Float32Array(n * n);
    for (let cells = 8, weight = 1; cells <= 128; cells *= 2, weight *= 0.55) {
      const grid = Float32Array.from({ length: cells * cells }, random);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const u = (x * cells) / n, v = (y * cells) / n, x0 = Math.floor(u), y0 = Math.floor(v);
          let fx = u - x0, fy = v - y0;
          fx = fx * fx * (3 - 2 * fx);
          fy = fy * fy * (3 - 2 * fy);
          const at = (i: number, j: number) => grid[((y0 + j) % cells) * cells + ((x0 + i) % cells)];
          sum[y * n + x] += weight * ((at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy);
        }
    }
    let low = Infinity, high = -Infinity;
    for (const v of sum) { low = Math.min(low, v); high = Math.max(high, v); }
    for (let i = 0; i < sum.length; i++) out[i * 4 + channel] = ((sum[i] - low) / (high - low)) * 255;
  }
  return out;
}
