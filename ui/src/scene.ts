import { createTexture, draw, fillTexture, Program, type GL, type Mesh, type Picture } from "./gl.ts";
import { blockMesh, gridMesh, outline, squareMesh, sweep } from "./meshes.ts";
import { clamp, mix, multiply, perspective, place, smooth, viewMatrix, type Mat4, type Vec3 } from "./math.ts";
import { motion, Spring, Springs } from "./spring.ts";
import { dialFace, DIAL_STOPS, filterCard, lensEngraving, noisePixels, sheetWords } from "./lettering.ts";
import common from "./shaders/common.glsl";
import worldVert from "./shaders/world.vert.glsl";
import roomFrag from "./shaders/room.frag.glsl";
import solidFrag from "./shaders/solid.frag.glsl";
import shadowFrag from "./shaders/shadow.frag.glsl";
import paperVert from "./shaders/paper.vert.glsl";
import paperFrag from "./shaders/paper.frag.glsl";
import liquidFrag from "./shaders/liquid.frag.glsl";
import wavesFrag from "./shaders/waves.frag.glsl";
import flatVert from "./shaders/flat.vert.glsl";
import lensFrag from "./shaders/lens.frag.glsl";
import loupeFrag from "./shaders/loupe.frag.glsl";
import glowFrag from "./shaders/glow.frag.glsl";

export type Place = "bench" | "enlarger" | "tray" | "daylight" | "line";

/** Where things stand. One long bench: enlarger, bench, tray, finishing table; the line hangs above. */
export const LENS: Vec3 = [-9, 6.5, 0];
export const TRAY: Vec3 = [8, 0, 0];
export const TABLE: Vec3 = [17, 0, 0];
const WIRE_Y = 7.1, WIRE_Z = -3.6, WALL_Z = -4.6, LINE_START = 0;
export const LINE_STEP = 2.45;
const LIQUID_Y = 0.36, FLOOR_Y = 0.06, FLOAT_Y = 0.2;
const BORDER = 0.055;
const WAVES: [number, number] = [224, 168];

interface Shot { target: Vec3; pitch: number; w: number; h: number }

type SheetKey = "x" | "y" | "z" | "turn" | "tilt" | "roll" | "w" | "h" | "curl" | "wet" | "developed" | "words";

export interface PrintTextures { before: WebGLTexture; after: WebGLTexture }

/** A sheet of paper that can fall, float, hang and be carried. */
export class Sheet {
  readonly s = new Springs<SheetKey>({ x: 0, y: 0, z: 0, turn: 0, tilt: 0, roll: 0, w: 2, h: 2, curl: 0.03, wet: 0, developed: 0, words: 0 }, 1.25, 0.92);
  textures: PrintTextures | null = null;
  aspect = 1;
  shown = false;
  private fall: { speed: number; landed: boolean } | null = null;
  onLand: (() => void) | null = null;

  drop(height: number) {
    this.s.all.y.set(motion.reduced ? 0.35 : height);
    this.s.all.y.to(0.012);
    this.fall = { speed: 0, landed: false };
  }
  get falling() { return this.fall !== null; }
  step(dt: number) {
    if (!this.fall) { this.s.step(dt); return; }
    const y = this.s.all.y, h = y.value;
    this.s.step(dt);
    // Gravity instead of a spring for the height: it lands with weight and bounces a little.
    let left = Math.min(dt, 0.1);
    let value = h;
    while (left > 0) {
      const t = Math.min(left, 0.006);
      left -= t;
      this.fall.speed -= 21 * t;
      value += this.fall.speed * t;
      if (value <= y.target) {
        value = y.target;
        if (!this.fall.landed) { this.fall.landed = true; this.onLand?.(); this.s.all.curl.speed += 1.1; }
        if (Math.abs(this.fall.speed) < 0.9) { this.fall = null; break; }
        this.fall.speed *= -0.24;
      }
    }
    y.value = value;
    y.speed = 0;
  }
  /** Size that fits the picture with its white border into a box. */
  fit(boxW: number, boxH: number): [number, number] {
    const f = Math.min((boxW - 2 * BORDER) / this.aspect, boxH - 2 * BORDER);
    return [f * this.aspect + 2 * BORDER, f + 2 * BORDER];
  }
}

export interface Hanging {
  id: string;
  texture: WebGLTexture | null;
  aspect: number;
  slot: Spring;
  angle: number;
  speed: number;
  pull: Spring;
  side: Spring;
  leaving: boolean;
}

export class Scene {
  readonly gl: GL;
  readonly hero = new Sheet();
  readonly blank = new Sheet();
  place: Place = "bench";
  loaded = false;
  wide = true;
  readonly day = new Spring(0, 0.55, 1);
  readonly iris = new Spring(0, 1.5, 0.9);
  readonly tools = new Spring(0, 1.1, 0.86);       // dial, filters and tongs slide into the light
  readonly guests = new Spring(1, 1.1, 0.86);      // lens and clip on the empty bench
  readonly dial = new Spring(DIAL_STOPS[1], 2.4, 0.42);
  readonly filters = [new Spring(1, 2.2, 0.6), new Spring(0, 2.2, 0.6), new Spring(0, 2.2, 0.6)];
  readonly tongs = new Springs({ x: 0, z: 0, y: 0, turn: 0, open: 0.16 }, 1.5, 0.85);
  readonly loupe = new Springs({ x: 0, z: 0, r: 0 }, 3.2, 0.72);
  readonly scroll = new Spring(0, 1.5, 1);
  readonly sharp = new Spring(0, 1.8, 1);
  readonly hanging: Hanging[] = [];
  waiting = 0;                                       // sheets still in the queue
  zoom = new Spring(1, 2.2, 1);
  pan = new Springs({ x: 0, z: 0 }, 2.2, 1);
  gate: [number, number] = [0.6, 0.8];
  live: "none" | "video" | "native" = "none";
  video: HTMLVideoElement | null = null;
  mirrored = false;
  flash = 0;
  heroInTray = false;
  heroHidden = false;
  busy = false;                                      // the AI is using the graphics processor
  time = 0;
  level = 0;
  safe = { top: 0, right: 0, bottom: 0, left: 0 };

  private cam = new Springs({ x: 0, y: 0, z: 0, pitch: -1, d: 8, fov: 0.55 }, 0.72, 1);
  private programs: Record<"room" | "solid" | "shadow" | "paper" | "liquid" | "waves" | "lens" | "loupe" | "glow", Program>;
  private meshes: Record<string, Mesh>;
  private textures: Record<string, WebGLTexture>;
  private words: { wide: WebGLTexture; tall: WebGLTexture };
  private grid = { columns: 1, rows: 1, value: new Float32Array(1), bytes: new Uint8Array(4) };
  private wave: { frame: WebGLFramebuffer; textures: WebGLTexture[]; now: number; wide: boolean } | null = null;
  private touches: { u: number; v: number; r: number; push: number }[] = [];
  private lamps = new Float32Array(16);
  private camera: Mat4 = new Float32Array(16);
  private eye: Vec3 = [0, 5, 5];
  private cssWidth = 1;
  private cssHeight = 1;
  private frameTimes: number[] = [];
  private frameSum = 0;
  private steady = 0;
  private best = 0;
  private lastScrollSpeed = 0;
  private lastInput = 0;
  private software = false;
  pause = 0;                                         // milliseconds to rest between two frames
  private videoTexture: WebGLTexture;
  private sharpTextures: PrintTextures | null = null;
  private sharpArea = [0, 0, 1, 1];
  private heroWasIn = false;

  constructor(readonly canvas: HTMLCanvasElement, hint: string) {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, powerPreference: "low-power", desynchronized: false });
    if (!gl) throw new Error("webgl2");
    this.gl = gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    this.software = !!names && /swiftshader|llvmpipe|softpipe|basic render/i.test(String(gl.getParameter(names.UNMASKED_RENDERER_WEBGL)));
    const world = (name: string, fragment: string, vertex = worldVert) => new Program(gl, name, vertex, common + fragment);
    this.programs = {
      room: world("room", roomFrag), solid: world("solid", solidFrag), shadow: world("shadow", shadowFrag),
      paper: world("paper", paperFrag, paperVert), liquid: world("liquid", liquidFrag), waves: new Program(gl, "waves", flatVert, wavesFrag),
      lens: world("lens", lensFrag), loupe: world("loupe", loupeFrag), glow: world("glow", glowFrag),
    };
    const circle = outline(1, 1, 1, 18);
    const tray = (w: number, h: number) => sweep(gl, outline(w * 2, h * 2, 0.34, 8), [
      [0.10, 0.0], [0.17, 0.40], [0.24, 0.46], [0.24, 0.50], [0.20, 0.52], [0.05, 0.52], [0.0, 0.49], [-0.05, 0.06],
    ], false);
    this.meshes = {
      ground: gridMesh(gl, 1, 1), sheet: gridMesh(gl, 24, 24), square: squareMesh(gl),
      dial: sweep(gl, circle, [[0.06, 0], [0.06, 0.05], [0.0, 0.10], [0.0, 0.24], [-0.012, 0.262], [-0.035, 0.27], [-0.045, 0.25]]),
      hub: sweep(gl, outline(0.2, 0.2, 0.1, 10), [[0, 0.24], [0, 0.40], [-0.015, 0.42], [-0.04, 0.425]]),
      hand: blockMesh(gl, 0.05, 0.05, 0.13, 0.012, 0.02), notch: blockMesh(gl, 0.022, 0.02, 0.09, 0.005, 0.01),
      card: blockMesh(gl, 0.92, 0.03, 1.15, 0.006, 0.05),
      gel: blockMesh(gl, 0.80, 0.012, 0.74, 0.003, 0.03),
      drawer: sweep(gl, outline(3.02, 1.32, 0.06, 4), [[0.07, 0], [0.07, 0.10], [0.055, 0.115], [0.015, 0.115], [0.0, 0.10], [0.0, 0.02]]),
      barrel: sweep(gl, circle, [[0.02, 0], [0.02, 0.06], [-0.02, 0.09], [-0.02, 0.30], [0.03, 0.33], [0.03, 0.52], [0.0, 0.56], [-0.06, 0.56], [-0.10, 0.47], [-0.14, 0.45]]),
      glass: sweep(gl, outline(0.72, 0.72, 0.36, 16), [[0, 0.42], [-0.05, 0.45], [-0.10, 0.472], [-0.16, 0.49], [-0.22, 0.50], [-0.28, 0.506], [-0.33, 0.508]], true, true),
      jaw: blockMesh(gl, 0.105, 0.17, 1.02, 0.012, 0.012),
      coil: sweep(gl, outline(0.27, 0.10, 0.05, 6), [[0, 0], [0, 0.175], [-0.02, 0.19]]),
      arm: blockMesh(gl, 0.075, 0.05, 1.9, 0.018, 0.035),
      tip: blockMesh(gl, 0.11, 0.075, 0.24, 0.025, 0.05),
      trayWide: tray(2.12, 1.55), trayTall: tray(1.4, 1.86),
    };
    this.textures = {
      noise: createTexture(gl, { repeat: true, mipmaps: true }), dial: createTexture(gl, { mipmaps: true }),
      photo: createTexture(gl, { mipmaps: true }), illustration: createTexture(gl, { mipmaps: true }), fast: createTexture(gl, { mipmaps: true }),
      engraving: createTexture(gl, { mipmaps: true }), tiles: createTexture(gl, { nearest: true }), clear: createTexture(gl),
    };
    gl.bindTexture(gl.TEXTURE_2D, this.textures.noise);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noisePixels());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.clear);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    fillTexture(gl, this.textures.dial, dialFace(), true);
    fillTexture(gl, this.textures.photo, filterCard("Photo", "No. 1"), true);
    fillTexture(gl, this.textures.illustration, filterCard("Illustration", "No. 2"), true);
    fillTexture(gl, this.textures.fast, filterCard("Fast", "No. 3"), true);
    fillTexture(gl, this.textures.engraving, lensEngraving(), true);
    this.words = { wide: createTexture(gl, { mipmaps: true }), tall: createTexture(gl, { mipmaps: true }) };
    fillTexture(gl, this.words.wide, sheetWords(3.0, 2.25, hint), true);
    fillTexture(gl, this.words.tall, sheetWords(2.4, 2.75, hint), true);
    this.videoTexture = createTexture(gl);
    this.startWaves();
    this.blank.shown = true;
    this.blank.s.all.words.set(1);
    this.setTiles(1, 1);
    this.arrange(true);
    this.look(true);
  }

  // ---------------------------------------------------------------- layout

  /** Called when the window changes. Wide windows and tall phones have different arrangements. */
  resize(width: number, height: number) {
    this.cssWidth = width;
    this.cssHeight = height;
    const wide = width / height > 0.95;
    const first = wide !== this.wide;
    this.wide = wide;
    if (first) { this.arrange(true); this.placeHero(true); }
    this.look(first);
    this.applyResolution();
  }
  private applyResolution() {
    const scale = Math.min(devicePixelRatio || 1, 2) * [1, 0.8, 0.62, 0.5][this.level];
    const w = Math.max(1, Math.round(this.cssWidth * scale)), h = Math.max(1, Math.round(this.cssHeight * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.wake();
  }
  get size(): [number, number] { return [this.cssWidth, this.cssHeight]; }

  private shot(where: Place): Shot {
    const w = this.wide;
    switch (where) {
      case "bench":
        if (this.loaded) return w ? { target: [0.05, 0, 0.16], pitch: -1.12, w: 8.1, h: 4.75 } : { target: [0, 0, 0.32], pitch: -1.30, w: 3.2, h: 6.9 };
        return w ? { target: [0, 0, 0.05], pitch: -1.02, w: 8.0, h: 4.4 } : { target: [0, 0, 0.42], pitch: -1.20, w: 3.15, h: 6.5 };
      case "enlarger": {
        return w ? { target: [LENS[0], LENS[1], LENS[2]], pitch: Math.PI / 2, w: 3.6, h: 2.8 }
          : { target: [LENS[0], LENS[1], LENS[2] - 0.16], pitch: Math.PI / 2, w: 2 * this.gate[0] / 0.94, h: 2.3 };
      }
      case "tray": return w ? { target: [TRAY[0] + 0.95, 0, 0.12], pitch: -1.08, w: 8.0, h: 4.3 } : { target: [TRAY[0], 0, 0.42], pitch: -1.28, w: 3.75, h: 7.0 };
      case "daylight": return w ? { target: [TABLE[0], 0, 0.34], pitch: -1.55, w: 7.2, h: 4.5 } : { target: [TABLE[0], 0, 0.42], pitch: -1.55, w: 3.0, h: 6.3 };
      case "line": return w ? { target: [this.scroll.value, WIRE_Y - 1.2, WIRE_Z], pitch: 0.02, w: 9.0, h: 4.9 } : { target: [this.scroll.value, WIRE_Y - 1.0, WIRE_Z], pitch: 0.02, w: 2.9, h: 5.6 };
    }
  }
  /** Points the camera at the current place. The camera itself glides there on springs. */
  private look(now = false) {
    const s = this.shot(this.place);
    const fov = this.wide ? 0.56 : 0.66;
    const t = Math.tan(fov / 2);
    const top = this.safe.top, bottom = this.safe.bottom;
    const kept = this.place === "bench" && this.loaded ? this.kept : 0;
    const usable = (this.cssHeight - top - bottom - kept) / this.cssHeight;
    const aspect = this.cssWidth / this.cssHeight;
    let d = Math.max(s.h / (2 * t * usable), s.w / (2 * t * aspect));
    let [x, y, z] = s.target;
    if (this.place === "daylight") {
      d /= this.zoom.target;
      x += this.pan.all.x.target;
      z = mix(z, 0, clamp(this.zoom.target - 1, 0, 1)) + this.pan.all.z.target;
    }
    z += (kept / this.cssHeight) * t * d / Math.max(0.2, Math.abs(Math.sin(s.pitch)));
    const goal = { x, y, z, pitch: s.pitch, d, fov };
    if (now) this.cam.set(goal);
    else this.cam.to(goal);
  }
  go(where: Place) {
    if (where !== this.place) { this.zoom.set(1); this.pan.set({ x: 0, z: 0 }); }
    this.place = where;
    this.cam.tune(0.72, 1);
    this.day.to(where === "daylight" ? 1 : 0);
    this.look();
    this.wake();
  }
  /** Boxes for the photo in each place. */
  private box(where: Place): { x: number; y: number; z: number; w: number; h: number } {
    const w = this.wide;
    switch (where) {
      case "tray": return { x: TRAY[0], y: FLOAT_Y, z: TRAY[2], w: w ? 3.75 : 2.42, h: w ? 2.62 : 3.3 };
      case "daylight": return { x: TABLE[0] + (w ? 0.30 : 0), y: 0.012, z: w ? -0.06 : 0.36, w: w ? 4.6 : 2.72, h: w ? 3.6 : 3.5 };
      default: return { x: w ? -0.05 : 0, y: 0.012, z: w ? 0.02 : -1.42, w: w ? 3.5 : 2.62, h: w ? 2.95 : 2.2 };
    }
  }
  /** Sends the photo to the place where it belongs now. */
  placeHero(now = false) {
    const h = this.hero;
    if (!h.textures) return;
    const where = this.heroInTray ? "tray" : this.place === "daylight" || this.place === "line" ? "daylight" : "bench";
    const b = this.box(where), [w, d] = h.fit(b.w, b.h);
    const goal = { x: b.x, z: b.z, w, h: d, y: b.y, turn: where === "bench" ? -0.025 : 0, tilt: 0, roll: 0, curl: where === "bench" ? 0.035 : 0.004 };
    if (now) h.s.set(goal);
    else h.s.to(goal);
    this.wake();
  }
  private arrange(now: boolean) {
    const b = this.blank, w = this.wide ? 3.0 : 2.4, h = this.wide ? 2.25 : 2.75;
    const away = this.loaded;
    const goal = { w, h, x: away ? (this.wide ? -1 : 0) : 0, z: away ? 6.5 : this.wide ? 0 : -0.45, y: 0.008, turn: away ? 0.5 : -0.03, curl: 0.05 };
    if (now) b.s.set(goal); else b.s.to(goal);
  }
  setLoaded(loaded: boolean) {
    this.loaded = loaded;
    this.tools.to(loaded ? 1 : 0);
    this.guests.to(loaded ? 0 : 1);
    this.arrange(false);
    this.restTongs();
    this.look();
    this.wake();
  }
  /** Positions of the objects on the bench, for drawing and for the labels. */
  spot(name: "lens" | "clip" | "dial" | "drawer" | "tongs" | "sheet"): Vec3 {
    const w = this.wide, out = (1 - this.tools.value) * 5, gone = (1 - this.guests.value) * 5;
    switch (name) {
      case "lens": return w ? [-2.85 - gone, 0, 0.2] : [-0.74, 0, 1.95 + gone];
      case "clip": return w ? [2.85 + gone, 0, 0.1] : [0.76, 0, 1.85 + gone];
      case "dial": return w ? [2.95 + out, 0, -0.62] : [-0.80, 0, 2.30 + out];
      case "drawer": return w ? [-3.02 - out * 1.2, 0, 0.12] : [0, 0, 0.42 + out * 1.1];
      case "tongs": return w ? [2.95 + out, 0, 1.22] : [0.74, 0, 2.66 + out];
      case "sheet": return [this.hero.s.v("x"), this.hero.s.v("y"), this.hero.s.v("z")];
    }
  }
  /** Lays the tongs beside the dial. */
  restTongs() {
    this.tongs.to(this.wide ? { x: 1.25, z: 2.05, y: 0.02, turn: 1.45, open: 0.13 } : { x: 0.1, z: 6, y: 0.02, turn: 1.3, open: 0.13 });
    if (!this.loaded) this.tongs.to(this.wide ? { x: 8.5 } : { z: 8 });
  }

  // ---------------------------------------------------------------- pictures

  makeTexture(picture: Picture | null, mipmaps = true): WebGLTexture {
    const texture = createTexture(this.gl, { mipmaps });
    if (picture) fillTexture(this.gl, texture, picture, mipmaps);
    this.wake();
    return texture;
  }
  replaceTexture(texture: WebGLTexture, picture: Picture) { fillTexture(this.gl, texture, picture, true); this.wake(); }
  free(...textures: (WebGLTexture | null | undefined)[]) { for (const t of textures) if (t) this.gl.deleteTexture(t); }
  /** Copies one finished tile into the enhanced picture. */
  putTile(texture: WebGLTexture, picture: ImageBitmap, x: number, y: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.wake();
  }
  setSharp(before: Picture | null, after: Picture | null, area: [number, number, number, number]) {
    if (!before || !after) { this.sharp.to(0); return; }
    this.sharpTextures ??= { before: createTexture(this.gl), after: createTexture(this.gl) };
    fillTexture(this.gl, this.sharpTextures.before, before);
    fillTexture(this.gl, this.sharpTextures.after, after);
    this.sharpArea = area;
    this.sharp.to(1);
    this.wake();
  }

  /** The grid of tiles that the engine works through. */
  setTiles(columns: number, rows: number) {
    const gl = this.gl;
    this.grid = { columns, rows, value: new Float32Array(columns * rows), bytes: new Uint8Array(columns * rows * 4) };
    this.uploadTiles();
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  developTile(index: number) {
    if (this.grid.value[index] === 0) this.grid.value[index] = 0.001;
    const c = index % this.grid.columns, r = Math.floor(index / this.grid.columns);
    const p = this.printArea();
    this.touchWater(p.x + ((c + 0.5) / this.grid.columns - 0.5) * p.w, p.z + ((r + 0.5) / this.grid.rows - 0.5) * p.h, 0.10, 0.030);
  }
  developAll() { this.grid.value.forEach((v, i) => { if (v === 0) this.grid.value[i] = 0.001; }); this.wake(); }
  private uploadTiles() {
    const gl = this.gl, g = this.grid;
    for (let i = 0; i < g.value.length; i++) { g.bytes[i * 4] = Math.round(clamp(g.value[i], 0, 1) * 255); g.bytes[i * 4 + 3] = 255; }
    gl.bindTexture(gl.TEXTURE_2D, this.textures.tiles);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, g.columns, g.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, g.bytes);
  }

  // ---------------------------------------------------------------- water

  private startWaves() {
    const gl = this.gl;
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return;
    const frame = gl.createFramebuffer()!;
    const textures = [0, 1].map(() => {
      const t = createTexture(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, WAVES[0], WAVES[1], 0, gl.RGBA, gl.HALF_FLOAT, null);
      return t;
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    let good = true;
    for (const t of textures) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      good &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (good) this.wave = { frame, textures, now: 0, wide: this.wide };
  }
  private trayHalf(): [number, number] { return this.wide ? [2.105, 1.535] : [1.385, 1.845]; }
  /** Touches the liquid at a point of the room. */
  touchWater(x: number, z: number, radius: number, push: number) {
    const [hw, hh] = this.trayHalf();
    const u = (x - TRAY[0]) / (2 * hw) + 0.5, v = (z - TRAY[2]) / (2 * hh) + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;
    if (this.touches.length < 12) this.touches.push({ u, v, r: radius / (2 * hh), push: motion.reduced ? push * 0.25 : push });
    this.wake();
    return true;
  }
  private stepWaves(steps: number) {
    const gl = this.gl, wave = this.wave;
    if (!wave) { this.touches.length = 0; return; }
    const p = this.programs.waves.use();
    const [hw, hh] = this.trayHalf();
    gl.bindFramebuffer(gl.FRAMEBUFFER, wave.frame);
    gl.viewport(0, 0, WAVES[0], WAVES[1]);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    for (let i = 0; i < Math.max(steps, this.touches.length ? 1 : 0); i++) {
      const touch = this.touches.shift();
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, wave.textures[1 - wave.now], 0);
      p.t("uWaves", 0, wave.textures[wave.now]).f("uTexel", 1 / WAVES[0], 1 / WAVES[1]).f("uAspect", hw / hh).f("uCalm", 0.988)
        .f("uTouch", touch?.u ?? 0, touch?.v ?? 0, touch?.r ?? 1, touch?.push ?? 0);
      draw(gl, this.meshes.square);
      wave.now = 1 - wave.now;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ---------------------------------------------------------------- drying line

  slotX(index: number) { return LINE_START + index * LINE_STEP; }
  hang(id: string, aspect: number, texture: WebGLTexture | null, index: number, swing = 0): Hanging {
    const h: Hanging = {
      id, aspect, texture, slot: new Spring(this.slotX(index), 1.1, 0.8), angle: 0, speed: swing,
      pull: new Spring(0, 1.8, 0.55), side: new Spring(0, 1.2, 0.8), leaving: false,
    };
    this.hanging.splice(index, 0, h);
    this.settleLine();
    this.wake();
    return h;
  }
  settleLine() {
    let i = 0;
    for (const h of this.hanging) if (!h.leaving) h.slot.to(this.slotX(i++));
    this.scroll.to(clamp(this.scroll.target, 0, Math.max(0, this.slotX(i - 1))));
  }
  hangingSize(h: Hanging): [number, number] {
    const f = Math.min(2.0 / h.aspect, 2.35);
    return [f * h.aspect + 2 * BORDER, f + 2 * BORDER];
  }
  hangingCentre(h: Hanging): { x: number; y: number; roll: number } {
    const [, height] = this.hangingSize(h);
    const top = WIRE_Y - 0.10 - h.pull.value;
    return { x: h.slot.value + h.side.value + Math.sin(h.angle) * height / 2, y: top - Math.cos(h.angle) * height / 2, roll: h.angle };
  }
  /** Moves the print from the finishing table up to its clip, or takes it down from there. */
  heroToLine(h: Hanging, now: boolean) {
    const c = this.hangingCentre(h), [w, height] = this.hangingSize(h);
    const goal = { x: c.x, y: c.y, z: WIRE_Z + 0.06, w, h: height, tilt: Math.PI / 2, roll: c.roll, turn: 0, curl: 0.02 };
    if (now) this.hero.s.set(goal); else this.hero.s.to(goal);
    this.wake();
  }
  private stepLine(dt: number) {
    const v = this.scroll.speed, a = clamp((v - this.lastScrollSpeed) / Math.max(dt, 0.004), -60, 60);
    this.lastScrollSpeed = v;
    let moving = false;
    for (const h of this.hanging) {
      h.slot.step(dt); h.pull.step(dt); h.side.step(dt);
      if (!motion.reduced) {
        // A pendulum on a wire that is being pulled along.
        const length = this.hangingSize(h)[1] * 0.75;
        const n = Math.ceil(dt / 0.008), t = dt / Math.max(1, n);
        for (let i = 0; i < n; i++) {
          const pull = -9.8 * 1.3 * Math.sin(h.angle) - a * 0.16 * Math.cos(h.angle) - v * 0.18;
          h.speed += (pull / length - h.speed * 1.35) * t;
          h.angle = clamp(h.angle + h.speed * t, -1.1, 1.1);
        }
      } else h.angle = h.speed = 0;
      if (Math.abs(h.speed) > 0.004 || Math.abs(h.angle) > 0.002 || !h.slot.resting || !h.pull.resting || !h.side.resting) moving = true;
    }
    return moving;
  }

  // ---------------------------------------------------------------- geometry for input and labels

  /** Screen position (CSS pixels) of a point in the room. */
  project(p: Vec3): { x: number; y: number; front: boolean } {
    const m = this.camera;
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    const x = (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w, y = (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w;
    return { x: (x * 0.5 + 0.5) * this.cssWidth, y: (0.5 - y * 0.5) * this.cssHeight, front: w > 0.1 };
  }
  private ray(sx: number, sy: number): Vec3 {
    const c = this.cam, t = Math.tan(c.v("fov") / 2);
    const x = ((sx / this.cssWidth) * 2 - 1) * t * (this.cssWidth / this.cssHeight), y = (1 - (sy / this.cssHeight) * 2) * t;
    const cp = Math.cos(c.v("pitch")), sp = Math.sin(c.v("pitch"));
    return [x, y * cp + sp, y * sp - cp];
  }
  /** Where a screen point meets a horizontal plane. */
  onTable(sx: number, sy: number, height = 0): { x: number; z: number } | null {
    const r = this.ray(sx, sy), t = (height - this.eye[1]) / r[1];
    return t > 0 ? { x: this.eye[0] + r[0] * t, z: this.eye[2] + r[2] * t } : null;
  }
  /** Where a screen point meets the upright plane of the drying line. */
  onWall(sx: number, sy: number): { x: number; y: number } | null {
    const r = this.ray(sx, sy), t = (WIRE_Z - this.eye[2]) / r[2];
    return t > 0 ? { x: this.eye[0] + r[0] * t, y: this.eye[1] + r[1] * t } : null;
  }
  /** The picture itself, without the white border. */
  printArea() {
    const s = this.hero.s;
    return { x: s.v("x"), z: s.v("z"), w: s.v("w") - 2 * BORDER, h: s.v("h") - 2 * BORDER };
  }
  get distance() { return this.cam.v("d"); }
  get still() { return this.cam.resting; }
  /** World units covered by one CSS pixel on the bench. */
  get unit() { return (2 * this.cam.v("d") * Math.tan(this.cam.v("fov") / 2)) / this.cssHeight; }
  gateOnScreen() {
    const a = this.project([LENS[0] - this.gate[0], LENS[1], LENS[2] + this.gate[1]]), b = this.project([LENS[0] + this.gate[0], LENS[1], LENS[2] - this.gate[1]]);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }
  setGate(aspect: number) {
    const f = 0.985 / Math.hypot(aspect, 1);
    this.gate = [aspect * f, f];
    this.look();
    this.wake();
  }

  // ---------------------------------------------------------------- frame

  wake() { this.lastInput = performance.now(); }
  relook() { this.look(); this.wake(); }
  /** Keeps this many pixels free below the objects of the bench. */
  reserve(pixels: number) { if (this.kept !== pixels) { this.kept = pixels; this.relook(); } }
  private kept = 0;

  /** Advances everything by `dt` seconds and draws. Returns false when nothing changed. */
  frame(dt: number, dtReal = dt): boolean {
    this.time += dt;
    let moving = false;
    const springs = [this.day, this.iris, this.tools, this.guests, this.dial, this.scroll, this.zoom, this.sharp, ...this.filters];
    for (const s of springs) { s.step(dt); moving ||= !s.resting; }
    for (const s of [this.cam, this.tongs, this.loupe, this.pan]) { s.step(dt); moving ||= !s.resting; }
    for (const s of [this.hero, this.blank]) { s.step(dt); moving ||= s.falling || !s.s.resting; }
    moving = this.stepLine(dt) || moving;
    if (this.place === "line") this.look();

    // The sheet meets the liquid.
    const wet = this.heroInTray && this.hero.s.v("y") < LIQUID_Y && Math.abs(this.hero.s.v("x") - TRAY[0]) < 1.5;
    if (wet !== this.heroWasIn) {
      this.heroWasIn = wet;
      const p = this.printArea();
      for (const [a, b] of [[-0.4, -0.4], [0.4, -0.35], [0, 0], [-0.38, 0.4], [0.42, 0.38]]) this.touchWater(p.x + a * p.w, p.z + b * p.h, 0.28, wet ? -0.13 : 0.10);
      this.onWater?.(wet);
    }
    let developing = false;
    for (let i = 0; i < this.grid.value.length; i++) {
      const v = this.grid.value[i];
      if (v > 0 && v < 1) { this.grid.value[i] = Math.min(1, v + dtReal / (motion.reduced ? 0.4 : 1.5)); developing = true; }
    }
    if (developing) this.uploadTiles();
    if (this.flash > 0) { this.flash = Math.max(0, this.flash - dt * 4); moving = true; }

    const c = this.cam, pitch = c.v("pitch"), d = c.v("d");
    this.eye = [c.v("x"), c.v("y") - Math.sin(pitch) * d, c.v("z") + Math.cos(pitch) * d];
    this.camera = multiply(perspective(c.v("fov"), this.cssWidth / this.cssHeight, 0.15, 60), viewMatrix(this.eye, pitch));

    const nearTray = Math.abs(this.eye[0] - TRAY[0]) < 6 && this.eye[1] < 12 && pitch < -0.3;
    const live = this.live === "video" && this.place === "enlarger";
    if (!moving && !developing && !nearTray && !live && performance.now() - this.lastInput > 400) return false;
    if (nearTray) this.stepWaves(clamp(Math.round(dt * 120), 1, 5));
    this.render(nearTray);
    return true;
  }
  onWater: ((inside: boolean) => void) | null = null;

  /** Lowers the resolution when frames take too long, and raises it again when there is room. */
  adapt(ms: number) {
    this.frameTimes.push(ms);
    this.frameSum += ms;
    // About a second of drawing is enough to judge, also when that is only a few slow frames.
    if (this.frameTimes.length < 5 || this.frameSum < 800) return;
    this.frameSum = 0;
    const sorted = [...this.frameTimes].sort((a, b) => a - b), typical = sorted[Math.floor(sorted.length * 0.6)];
    this.frameTimes.length = 0;
    const budget = this.busy ? 40 : 20;
    // While the AI works, leave it room: rest as long as a slow frame has taken. Where the page is drawn
    // by the processor, it would otherwise take all the power that the engine needs.
    this.pause = !this.busy ? 0 : this.software ? Math.min(typical * 5, 1200) : typical > 34 ? Math.min(typical, 250) : 0;
    if (typical > budget && this.level < 3) {
      // Just raised and already too slow: this is the best this device can do.
      if (this.steady < 0) this.best = this.level + 1;
      this.steady = 0;
      this.level++;
      this.applyResolution();
    } else if (typical < budget * 0.9) {
      this.steady++;
      if (this.steady > 10 && this.level > Math.max(this.best, this.busy ? 1 : 0)) { this.level--; this.steady = -6; this.applyResolution(); }
    }
  }

  private begin(name: keyof Scene["programs"], model?: Mat4) {
    const p = this.programs[name].use();
    p.m("uCamera", this.camera).f("uEye", ...this.eye).f("uDay", clamp(this.day.value, 0, 1)).f("uTime", motion.reduced ? 0 : this.time)
      .f("uView", this.canvas.width, this.canvas.height).fv4("uLamps", this.lamps).t("uNoise", 7, this.textures.noise).f("uFine", this.level < 2 ? 1 : 0);
    if (model) p.m("uModel", model);
    return p;
  }

  private solid(mesh: Mesh, model: Mat4, color: string, gloss: number, metal: number, extra: { face?: WebGLTexture; alpha?: number; glow?: number; knurl?: number; adapt?: number; level?: number } = {}) {
    const n = parseInt(color.slice(1), 16);
    this.begin("solid", model).f("uColor", (n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, extra.alpha ?? 1)
      .f("uGloss", gloss).f("uMetal", metal).f("uGlow", extra.glow ?? 0).f("uKnurl", extra.knurl ?? 0).f("uAdapt", extra.adapt ?? 0.3).f("uLevel", extra.level ?? 1)
      .f("uFaceAmount", extra.face ? 1 : 0).t("uFace", 0, extra.face ?? this.textures.clear);
    draw(this.gl, mesh);
  }

  /** Soft shadow on the bench. Higher objects throw wider, weaker and more distant shadows. */
  private shadow(x: number, z: number, w: number, h: number, height: number, round: number, strength: number, turn = 0) {
    const gl = this.gl, soft = 0.035 + height * 0.30, spread = soft * 1.2;
    const lampX = this.nearestLamp(x);
    const sx = x + (x - lampX) * 0.10 * height + 0.02, sz = z + height * mix(0.34, 0.16, this.day.value) + 0.02;
    const qw = w / 2 + spread, qh = h / 2 + spread;
    this.begin("shadow", place([sx, 0.004, sz], [qw * 2, 1, qh * 2], turn))
      .f("uBox", w / 2, h / 2, Math.min(round, w / 2, h / 2), soft).f("uQuad", qw, qh)
      .f("uStrength", (strength * mix(1, 0.42, this.day.value)) / (1 + height * 1.1));
    draw(gl, this.meshes.ground);
  }
  private nearestLamp(x: number) { return x < 4 ? 0 : TRAY[0]; }

  private paper(sheet: Sheet, model: Mat4, options: { photo: number; words?: WebGLTexture; loupe?: boolean; textures?: PrintTextures | null; w: number; h: number; curl: number; developed: number; wet?: number; wave?: number }) {
    const l = this.loupe, s = this.sharpArea;
    const t = options.textures;
    const p = this.begin("paper", model).f("uSize", options.w, options.h).f("uCurl", options.curl).f("uWave", options.wave ?? 0).f("uBorder", BORDER)
      .f("uPhoto", options.photo).f("uDeveloped", clamp(options.developed, 0, 1)).f("uWet", options.wet ?? 0)
      .t("uBefore", 0, t?.before ?? this.textures.clear).t("uAfter", 1, t?.after ?? this.textures.clear)
      .t("uWords", 2, options.words ?? this.textures.clear).f("uWordsAmount", options.words ? clamp(sheet.s.v("words"), 0, 1) : 0);
    const loupe = !!options.loupe && l.v("r") > 0.01;
    p.f("uLoupe", loupe ? l.v("x") - sheet.s.v("x") : 0, loupe ? l.v("z") - sheet.s.v("z") : 0, loupe ? l.v("r") : 1, loupe ? 1 : 0);
    const sharp = options.loupe && this.sharpTextures ? clamp(this.sharp.value, 0, 1) : 0;
    p.f("uSharp", sharp).f("uSharpArea", s[0], s[1], s[2], s[3])
      .t("uSharpBefore", 3, this.sharpTextures?.before ?? this.textures.clear).t("uSharpAfter", 4, this.sharpTextures?.after ?? this.textures.clear);
    draw(this.gl, this.meshes.sheet);
  }

  private render(nearTray: boolean) {
    const gl = this.gl, ex = this.eye[0];
    this.lamps.set([0, 4.4, -1.5, 1.5, TRAY[0], 4.4, -1.6, 1.45, this.cam.v("x"), 8.6, 0.4, 0.72 * smooth(3.4, 6.5, this.cam.v("y")) * smooth(1.2, 0.5, this.cam.v("pitch")), -9, 5, 2, 0.35]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.071 * (1 - this.day.value), 0.039 * (1 - this.day.value), 0.031 * (1 - this.day.value), 1);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const up = this.cam.v("pitch") > 0.9;      // looking into the lens: nothing else is in view
    if (!up) {
      this.begin("room", place([ex, 0, 1.4], [60, 1, 12])).f("uWall", 0);
      draw(gl, this.meshes.ground);
      this.begin("room", place([ex, 8, WALL_Z], [60, 16, 1])).f("uWall", 1);
      draw(gl, this.meshes.square);
      if (this.cam.v("y") > 2) this.renderLine();
      if (ex < 6.5 && this.eye[1] < 14) this.renderBench();
      if (nearTray) this.renderTray();
      this.renderHero();
    }
    if (ex < -2 && this.cam.v("pitch") > -0.4) this.renderLens();
  }

  private blend(on: boolean) {
    const gl = this.gl;
    if (on) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
    else { gl.disable(gl.BLEND); gl.depthMask(true); }
  }

  private renderBench() {
    const m = this.meshes, t = this.textures, wide = this.wide;
    const b = this.blank.s, blankShown = b.v("z") < 6;
    const lens = this.spot("lens"), clip = this.spot("clip"), dial = this.spot("dial"), drawer = this.spot("drawer");
    const guests = this.guests.value > 0.02, tools = this.tools.value > 0.02;
    const k = wide ? 1.22 : 0.98, dk = wide ? 1.62 : 1.26, fk = wide ? 0.72 : 0.94;
    this.blend(true);
    if (blankShown) this.shadow(b.v("x"), b.v("z"), b.v("w") * 0.99, b.v("h") * 0.99, 0.05, 0.02, 0.75, b.v("turn"));
    if (guests) {
      this.shadow(lens[0], lens[2], k * 1.05, k * 1.05, 0.38, 9, 0.95);
      this.shadow(clip[0], clip[2], 0.36, 1.1, 0.18, 0.05, 0.8, 0.5);
    }
    if (tools) {
      this.shadow(dial[0], dial[2], dk * 1.12, dk * 1.12, 0.24, 9, 0.95);
      this.shadow(drawer[0], drawer[2], (wide ? 1.4 : 3.1) * fk, (wide ? 3.1 : 1.4) * fk, 0.1, 0.05, 0.85);
    }
    this.blend(false);
    if (blankShown)
      this.paper(this.blank, place([b.v("x"), b.v("y"), b.v("z")], [1, 1, 1], b.v("turn")), { photo: 0, words: wide ? this.words.wide : this.words.tall, w: b.v("w"), h: b.v("h"), curl: b.v("curl"), developed: 0 });
    if (guests) {
      this.solid(m.barrel, place(lens, [k, k, k]), "#3a322e", 0.8, 0.55, { knurl: 260 });
      this.solid(m.glass, place(lens, [k, k, k]), "#1a0f12", 1, 0.2);
      const jaw = (side: number): Mat4 => place([clip[0] + Math.cos(0.5) * side * 0.072, 0.02, clip[2] - Math.sin(0.5) * side * 0.072], [1.15, 1.15, 1.15], 0.5 + side * 0.045);
      this.solid(m.jaw, jaw(1), "#b98a5c", 0.12, 0);
      this.solid(m.jaw, jaw(-1), "#b98a5c", 0.12, 0);
      this.solid(m.coil, place([clip[0], 0.03, clip[2] + 0.02], [1.25, 1.25, 1.25], 0.5), "#8d8580", 0.7, 0.8);
    }
    if (tools) {
      this.solid(m.dial, place(dial, [dk, dk, dk]), "#1b1715", 0.75, 0, { face: t.dial, adapt: 0.6 });
      const a = this.dial.value;
      this.solid(m.hand, place([dial[0] + Math.sin(a) * 0.435 * dk, 0.250 * dk, dial[2] - Math.cos(a) * 0.435 * dk], [dk, dk, dk], -a), "#FF9A3C", 0.4, 0, { glow: 0.7 * (1 - this.day.value) });
      this.solid(m.notch, place([dial[0] + Math.sin(a) * 0.045 * dk, 0.422 * dk, dial[2] - Math.cos(a) * 0.045 * dk], [dk, dk, dk], -a), "#FF9A3C", 0.4, 0, { glow: 0.5 * (1 - this.day.value) });
      this.solid(m.hub, place(dial, [dk, dk, dk]), "#2c2522", 0.8, 0.3, { knurl: 110 });
      this.renderFilters(drawer, fk);
    }
  }

  /** Three framed gels in a shallow wooden drawer. The chosen one stands out of it. */
  filterSpot(i: number): Vec3 {
    const d = this.spot("drawer"), fk = this.wide ? 0.72 : 0.94, up = clamp(this.filters[i].value, 0, 1.2);
    return this.wide
      ? [d[0] + up * 0.22, 0.05 + up * 0.14, d[2] + (i - 1) * 1.08]
      : [d[0] + (i - 1) * 0.98 * fk, 0.05 + up * 0.14, d[2] + up * 0.12];
  }
  private renderFilters(drawer: Vec3, fk: number) {
    const m = this.meshes, faces = [this.textures.photo, this.textures.illustration, this.textures.fast];
    const gels = ["#FF9A3C", "#E2371F", "#F3EEE3"];
    const w = this.wide ? 1.16 : 1;
    if (!this.wide) {
      this.solid(m.drawer, place([drawer[0], 0, drawer[2]], [fk, fk, fk]), "#6b4630", 0.15, 0);
      this.solid(m.ground, place([drawer[0], 0.012, drawer[2]], [3.02 * fk, 1, 1.32 * fk]), "#241612", 0, 0);
    }
    for (let i = 0; i < 3; i++) {
      const p = this.filterSpot(i), up = clamp(this.filters[i].value, 0, 1.2);
      this.blend(true);
      this.shadow(p[0], p[2], 0.92 * fk * w, 1.15 * fk * w, 0.03 + up * 0.22, 0.04, 0.6 + 0.3 * up, this.wide ? 0.02 * (i - 1) : 0);
      const model = place(p, [fk * w, fk * w, fk * w], this.wide ? 0.02 * (i - 1) : 0);
      this.gl.enable(this.gl.DEPTH_TEST);
      this.solid(m.gel, place([p[0], p[1] + 0.012, p[2] - 0.075 * fk * w], [fk * w, fk * w, fk * w]), gels[i], 0.5, 0, { alpha: 0.86, glow: 0.30 * up, level: 0.5 + 0.5 * up });
      this.gl.depthMask(true);
      // The card is drawn as a lid with a real hole in it.
      this.solid(m.ground, multiply(model, place([0, 0.034, 0], [0.92, 1, 1.15])), "#F3EEE3", 0.05, 0, { face: faces[i], alpha: 0, adapt: 0.55, level: 0.45 + 0.75 * up });
      this.blend(false);
    }
  }

  private renderTray() {
    const gl = this.gl, s = this.hero.s, m = this.meshes;
    const [hw, hh] = this.trayHalf();
    this.blend(true);
    this.shadow(TRAY[0], TRAY[2], hw * 2 + 0.55, hh * 2 + 0.55, 0.42, 0.4, 1.0);
    this.blend(false);
    this.solid(this.wide ? m.trayWide : m.trayTall, place(TRAY), "#efe9dc", 0.85, 0);
    // A thin black line along the rim, as on old enamel ware, comes from the lip's own shading.
    const inside = this.heroInTray && s.v("y") < LIQUID_Y + 0.02 ? 1 : 0;
    const p = this.begin("liquid", place([TRAY[0], LIQUID_Y, TRAY[2]], [hw * 2, 1, hh * 2]));
    p.t("uWaves", 0, this.wave ? this.wave.textures[this.wave.now] : this.textures.clear).f("uWaveSize", WAVES[0], WAVES[1])
      .f("uTray", TRAY[0], TRAY[2], hw, hh).f("uCorner", 0.33).f("uDepth", LIQUID_Y - FLOOR_Y)
      .f("uPrint", s.v("x"), s.v("z"), s.v("w") / 2, s.v("h") / 2).f("uPrintY", clamp(s.v("y") - FLOOR_Y, 0, LIQUID_Y - FLOOR_Y - 0.01)).f("uPrintIn", inside)
      .f("uBorder", BORDER).f("uGrid", this.grid.columns, this.grid.rows).f("uSlosh", motion.reduced ? 0.3 : 1)
      .t("uBefore", 1, this.hero.textures?.before ?? this.textures.clear).t("uAfter", 2, this.hero.textures?.after ?? this.textures.clear).t("uTiles", 3, this.textures.tiles);
    draw(gl, m.ground);
    // Sheets waiting for their turn beside the tray.
    for (let i = 0; i < Math.min(this.waiting, 5); i++) {
      const x = this.wide ? TRAY[0] - 3.35 : TRAY[0] + 0.95, z = this.wide ? 0.1 : 2.85, turn = Math.sin(i * 5.3) * 0.12;
      this.blend(true);
      this.shadow(x + i * 0.03, z, 1.0, 0.8, 0.03 + i * 0.012, 0.02, 0.5, turn);
      this.blend(false);
      this.paper(this.blank, place([x + i * 0.03, 0.012 + i * 0.014, z], [1, 1, 1], turn), { photo: 0, w: 1.0, h: 0.8, curl: 0.03, developed: 0 });
    }
  }

  private renderHero() {
    const h = this.hero, s = h.s;
    if (!h.shown || !h.textures || this.heroHidden) return;
    const y = s.v("y"), flat = Math.abs(s.v("tilt")) < 0.5;
    const under = this.heroInTray && y < LIQUID_Y && Math.abs(s.v("x") - TRAY[0]) < 2;
    if (flat) {
      this.blend(true);
      const over = Math.abs(s.v("x") - TRAY[0]) < 2.4;
      if (!over) this.shadow(s.v("x"), s.v("z"), s.v("w") * 0.985, s.v("h") * 0.985, 0.04 + Math.max(0, y) * 0.8, 0.02, 0.9, s.v("turn"));
      this.blend(false);
    }
    if (!under) {
      const day = this.place === "daylight" || this.day.value > 0.3;
      this.paper(h, place([s.v("x"), y, s.v("z")], [1, 1, 1], s.v("turn"), s.v("tilt"), s.v("roll")), { photo: 1, textures: h.textures, loupe: day, w: s.v("w"), h: s.v("h"), curl: s.v("curl"), developed: s.v("developed"), wet: s.v("wet") });
      if (day && this.loupe.v("r") > 0.02) {
        const l = this.loupe, r = l.v("r");
        this.blend(true);
        this.gl.disable(this.gl.DEPTH_TEST);
        this.begin("loupe", place([l.v("x"), 0.05, l.v("z")], [r * 2.7, 1, r * 2.7])).f("uShown", smooth(0.02, 0.2, r));
        draw(this.gl, this.meshes.ground);
        this.gl.enable(this.gl.DEPTH_TEST);
        this.blend(false);
      }
    }
    this.renderTongs();
  }

  private renderTongs() {
    if (this.tools.value < 0.02 && this.place === "bench") return;
    const t = this.tongs, m = this.meshes, turn = t.v("turn"), open = t.v("open");
    const x = t.v("x"), z = t.v("z"), y = t.v("y");
    this.blend(true);
    this.shadow(x + Math.sin(turn) * 0.9, z + Math.cos(turn) * 0.9, 0.24, 1.9, 0.08 + y * 0.6, 0.05, 0.7, turn);
    this.blend(false);
    for (const side of [-1, 1]) {
      const a = turn + side * open * 0.42;
      // Both arms start at the hinge, 1.95 behind the tips.
      const hinge: Vec3 = [x + Math.sin(turn) * 1.95, y, z + Math.cos(turn) * 1.95];
      const arm = (d: number, h: number): Vec3 => [hinge[0] - Math.sin(a) * d, hinge[1] + h, hinge[2] - Math.cos(a) * d];
      this.solid(m.arm, place(arm(0.95, 0.03), [1, 1, 1], a), "#c79a63", 0.25, 0);
      this.solid(m.tip, place(arm(1.85, 0.02), [1, 1, 1], a), "#B8301C", 0.45, 0);
    }
    this.solid(m.coil, place([x + Math.sin(turn) * 1.93, y + 0.0, z + Math.cos(turn) * 1.93], [0.75, 0.8, 1], turn + Math.PI / 2), "#8d8580", 0.8, 0.8);
  }

  private renderLine() {
    const gl = this.gl, m = this.meshes, x = this.cam.v("x"), width = this.wide ? 13 : 6;
    this.blend(true);
    this.begin("glow", place([x, WIRE_Y + 1.6, WALL_Z + 0.05], [16, 9, 1])).f("uKind", 0);
    gl.blendFunc(gl.ONE, gl.ONE);
    draw(gl, m.square);
    // Shadows of the prints on the wall behind them.
    const near = this.hanging.filter((h) => Math.abs(h.slot.value - x) < width && h.pull.value < 9);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const h of near) {
      const c = this.hangingCentre(h), [w, height] = this.hangingSize(h);
      const qw = w / 2 + 0.5, qh = height / 2 + 0.5;
      this.begin("shadow", place([c.x + (c.x - x) * 0.06, c.y - 0.28, WALL_Z + 0.06], [qw * 2, qh * 2, 1], 0, 0, c.roll))
        .f("uBox", w / 2, height / 2, 0.05, 0.34).f("uQuad", qw, qh).f("uStrength", 0.62);
      draw(gl, m.square);
    }
    this.blend(false);
    this.begin("glow", place([x, WIRE_Y, WIRE_Z], [40, 0.028, 1])).f("uKind", 1);
    draw(gl, m.square);
    for (const h of near) {
      if (this.heroHiddenFor === h.id || !h.texture) continue;
      const c = this.hangingCentre(h), [w, height] = this.hangingSize(h);
      this.paper(this.blank, place([c.x, c.y, WIRE_Z + 0.05], [1, 1, 1], h.speed * 0.05, Math.PI / 2, c.roll), { photo: 1, textures: { before: h.texture, after: h.texture }, w, h: height, curl: 0.05, developed: 1, wave: clamp(Math.abs(h.speed), 0, 1) });
    }
    for (const h of near) {
      if (h.leaving) continue;
      const pin: Vec3 = [h.slot.value, WIRE_Y - 0.06, WIRE_Z + 0.10];
      for (const side of [-1, 1])
        this.solid(m.jaw, place([pin[0] + side * 0.045, pin[1] + 0.12, pin[2]], [0.62, 0.62, 0.62], 0, Math.PI / 2, h.angle * 0.5 + side * 0.03), "#c2925f", 0.15, 0);
    }
  }
  heroHiddenFor: string | null = null;

  private renderLens() {
    const gl = this.gl;
    if (this.live === "video" && this.video && this.video.readyState >= 2) fillTexture(gl, this.videoTexture, this.video);
    const p = this.begin("lens", place(LENS, [12, 1, 12]));
    // The video is shown the right way up; a front camera is mirrored like a mirror.
    p.f("uOpen", clamp(this.iris.value, 0, 1.05)).f("uGate", this.gate[0], this.gate[1]).f("uLive", this.live === "none" ? 0 : this.live === "video" ? 1 : 2)
      .t("uVideo", 0, this.videoTexture).f("uCrop", this.mirrored ? 1 : 0, 1, this.mirrored ? -1 : 1, -1).t("uEngraving", 1, this.textures.engraving).f("uFlash", this.flash);
    gl.disable(gl.BLEND);
    draw(gl, this.meshes.ground);
  }
}
