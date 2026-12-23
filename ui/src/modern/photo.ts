/** A photo in all the forms the window needs: sharp, more and more out of focus, and as a glow. */
import { grain } from "./scenery.ts";

export async function load(url: string, options?: ImageBitmapOptions): Promise<ImageBitmap> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("gone");
  return createImageBitmap(await response.blob(), options);
}
function sheet(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return [c, c.getContext("2d")!] as const;
}
type Picture = ImageBitmap | HTMLCanvasElement;

export class Photo {
  readonly aspect: number;
  after: Picture | null = null;
  /** Ever softer copies. They are small, so that drawing them costs next to nothing. */
  readonly soft: HTMLCanvasElement[] = [];
  readonly glow: HTMLCanvasElement;
  /** The enhanced picture while it is still arriving tile by tile. */
  work: HTMLCanvasElement | null = null;

  constructor(public before: Picture) {
    const w = before.width, h = before.height, long = Math.max(w, h);
    this.aspect = w / h;
    let last: Picture = before;
    for (const [side, radius] of [[640, 0.005], [420, 0.012], [260, 0.026], [150, 0.05]] as const) {
      const k = Math.min(1, side / long), cw = Math.max(8, w * k), ch = Math.max(8, h * k), r = radius * Math.max(cw, ch), m = r * 2;
      const [c, g] = sheet(cw, ch);
      g.imageSmoothingQuality = "high";
      g.drawImage(last, 0, 0, cw, ch);       // under the edge, where the blur would turn transparent
      g.filter = `blur(${r}px)`;
      g.drawImage(last, -m * 0.2, -m * 0.2, cw + m * 0.4, ch + m * 0.4);
      this.soft.push(c);
      last = c;
    }
    const k = 110 / long, gw = w * k, gh = h * k, pad = 38;
    const [c, g] = sheet(gw + pad * 2, gh + pad * 2);
    g.filter = "blur(14px) saturate(1.25)";
    g.drawImage(last, pad, pad, gw, gh);
    this.glow = c;
  }
  /** Fills a window with this photo, far out of focus. */
  ambient(width: number, height: number): HTMLCanvasElement {
    const w = 240, h = Math.max(40, Math.round((w * height) / width)), [c, g] = sheet(w, h);
    const iw = Math.max(w, h * this.aspect) * 1.3, last = this.soft[this.soft.length - 1];
    g.filter = "blur(9px) saturate(1.2)";
    g.drawImage(last, (w - iw) / 2, (h - iw / this.aspect) / 2, iw, iw / this.aspect);
    return grain(c);
  }
  begin(size: number) {
    const [c, g] = sheet(this.aspect >= 1 ? size : size * this.aspect, this.aspect >= 1 ? size / this.aspect : size);
    g.imageSmoothingQuality = "high";
    g.drawImage(this.before, 0, 0, c.width, c.height);
    this.work = c;
  }
  put(tile: ImageBitmap, x: number, y: number, w: number, h: number) {
    const c = this.work!, g = c.getContext("2d")!;
    const x0 = Math.round(x * c.width), y0 = Math.round(y * c.height), x1 = Math.round((x + w) * c.width), y1 = Math.round((y + h) * c.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(tile, x0, y0, x1 - x0, y1 - y0);
  }
  close() {
    for (const p of [this.before, this.after]) if (p instanceof ImageBitmap) p.close();
    this.work = this.after = null;
  }
}
