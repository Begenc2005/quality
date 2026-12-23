import { Bridge, HostError, type DeviceInfo, type Estimate, type Format, type HistoryItem, type Mode, type Picked, type Scale, type SourceImage } from "./bridge.ts";
import { date, duration, explain, megapixels, size } from "./copy.ts";
import { clear, cover, el, pin } from "./dom.ts";
import { clamp, mix, type Vec3 } from "./math.ts";
import { DIAL_STOPS } from "./lettering.ts";
import { Scene, TRAY, type Hanging, type Place, type PrintTextures } from "./scene.ts";
import { Sounds } from "./sound.ts";
import { motion } from "./spring.ts";
import { Webcam } from "./webcam.ts";

const MODES: Mode[] = ["photo", "illustration", "fast"];
const SCALES: Scale[] = [1, 2, 4];
const MODE_WORDS: Record<Mode, [string, string]> = {
  photo: ["Photo", "Best for real photographs"],
  illustration: ["Illustration", "Best for drawings and anime"],
  fast: ["Fast", "Quickest, with less detail"],
};
const TIME_LIMIT = 180;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

interface Task { source: SourceImage; job: string | null; item: HistoryItem | null; failed: string | null; textures: PrintTextures | null; afterSize: [number, number]; start: Promise<void> | null }

export class App {
  private scene: Scene;
  private bridge = new Bridge();
  private sounds = new Sounds();
  private webcam = new Webcam();
  private device!: DeviceInfo;

  private mode: Mode = "photo";
  private scale: Scale = 2;
  private limit = TIME_LIMIT;
  private format: Format = "png";
  private quality = 92;

  private sources: SourceImage[] = [];       // photos lying on the bench
  private tasks: Task[] = [];                // photos being developed
  private current = 0;
  private estimate: Estimate | null = null;
  private estimateTurn = 0;
  private impossible: string | null = null;  // why this device cannot develop the photo
  private item: HistoryItem | null = null;   // the print on the finishing table
  private history: HistoryItem[] = [];
  private thumbs = new Map<string, WebGLTexture>();
  private flash = false;
  private front = false;
  private cameraOpen = false;
  private capturing = false;
  private holding = false;
  private tongsHold = false;
  private sharpTurn = 0;
  private sharpTimer = 0;
  private noteTimer = 0;
  private lastFrame = 0;
  private places = {} as Record<Place, HTMLElement>;
  private ui = {} as Record<string, HTMLElement>;

  constructor(canvas: HTMLCanvasElement, private labels: HTMLElement) {
    const touch = matchMedia("(pointer: coarse)").matches;
    this.scene = new Scene(canvas, touch ? "TAP TO CHOOSE FROM YOUR GALLERY" : "CLICK TO CHOOSE A FILE\nOR DROP IT HERE, OR PRESS CTRL+V");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    motion.reduced = reduce.matches;
    reduce.addEventListener("change", () => (motion.reduced = reduce.matches));
  }

  // ---------------------------------------------------------------- start

  async start() {
    this.build();
    this.scene.resize(innerWidth, innerHeight);
    addEventListener("resize", () => this.scene.resize(innerWidth, innerHeight));
    this.scene.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); setTimeout(() => location.reload(), 600); });
    this.pointer();
    this.keyboard();
    this.scene.hero.onLand = () => { this.sounds.play("land"); this.haptic("land"); };
    this.scene.onWater = () => this.sounds.play("water");
    this.arrive("bench");
    requestAnimationFrame((t) => { this.lastFrame = t; this.loop(t); });

    this.device = await this.bridge.call("deviceInfo", {});
    const p = this.device.preferences;
    if (MODES.includes(p.mode as Mode)) this.mode = p.mode as Mode;
    if (SCALES.includes(Number(p.scale) as Scale)) this.scale = Number(p.scale) as Scale;
    if (["png", "jpg", "webp"].includes(p.format)) this.format = p.format as Format;
    if (Number(p.quality)) this.quality = clamp(Number(p.quality), 50, 100);
    this.sounds.on = p.sound === "on";
    this.insets(this.device.safeArea);
    this.showChoices();
    clear(this.ui.engine, "Works offline", el("i", {}, this.device.gpu ? `, on your ${this.device.gpu}` : ", on this device's main processor"));
    this.ui.camera.classList.toggle("gone", !this.device.hasCamera);
    this.ui.share.classList.toggle("gone", !this.device.canShare);
    this.listen();
    this.history = (await this.bridge.call("listHistory", {})).items;
    this.history.forEach((h, i) => this.hang(h, i));
    this.showLine();
    if (this.device.jobs.length) await this.resume();
  }

  private listen() {
    const b = this.bridge;
    b.on("received", (picked) => this.receive(picked));
    b.on("receiving", ({ count }) => this.say(count > 1 ? `Opening ${count} photos` : "Opening the photo", { stay: true }));
    b.on("insets", (area) => this.insets(area));
    b.on("back", () => this.back());
    b.on("tile", (tile) => void this.tile(tile));
    b.on("progress", (p) => {
      const at = this.tasks.findIndex((t) => t.job === p.job);
      if (at < 0 || at !== this.current) return;
      const left = p.phase === "preparing" ? "Getting ready" : p.phase === "finishing" ? "Finishing" : p.secondsLeft < 0 ? "Developing" : p.secondsLeft < 8 ? "Almost done" : `${duration(p.secondsLeft)} left`;
      this.ui.timeLeft.textContent = left;
      const percent = Math.floor(p.percent + 1e-6);
      this.ui.progress.setAttribute("aria-valuenow", String(percent));
      // The same share of the photo that looks developed in the tray.
      this.ui.progress.textContent = p.total ? `${percent}%  ·  ${p.done} of ${p.total} tiles done` : p.phase === "finishing" ? `${percent}%  ·  making the print` : `${percent}%`;
    });
    b.on("finished", ({ job, item }) => void this.finished(job, item));
    b.on("failed", ({ job, code }) => this.failed(job, code));
  }

  private insets(area: DeviceInfo["safeArea"]) {
    this.scene.safe = area;
    for (const side of ["top", "right", "bottom", "left"] as const) document.documentElement.style.setProperty(`--${side}`, `${area[side]}px`);
    this.scene.relook();
  }

  // ---------------------------------------------------------------- labels

  private build() {
    const u = this.ui, call = (f: () => unknown) => () => void f();
    const keep = <T extends HTMLElement>(name: string, node: T) => ((u[name] = node), node);

    this.places.bench = el("section", { class: "place", "aria-label": "Bench" },
      keep("welcome", el("div", { class: "head" }, el("h1", {}, "Safelight"), el("p", {}, "Better photos, developed in the dark."))),
      keep("details", el("div", { class: "head gone" })),
      keep("advice", el("p", { class: "advice gone" })),
      keep("sheet", el("button", { class: "over", "aria-label": "Choose a photo", onclick: call(() => this.pick()) })),
      keep("camera", el("button", { class: "tape", onclick: call(() => this.openCamera()) }, "Camera")),
      keep("line", el("button", { class: "tape", onclick: call(() => this.toLine()) }, "Drying line")),
      keep("modes", el("div", { role: "radiogroup", "aria-label": "Kind of picture" }, ...MODES.map((m, i) =>
        el("button", { class: "over", role: "radio", "aria-label": `${MODE_WORDS[m][0]}. ${MODE_WORDS[m][1]}`, onclick: () => this.setMode(m), onkeydown: (e) => this.arrows(e as KeyboardEvent, i, 3, (n) => { this.setMode(MODES[n]); (u.modes.children[n] as HTMLElement).focus(); }) })))),
      keep("modeWords", el("div", { class: "tape" })),
      keep("dial", el("button", { class: "over round", role: "slider", "aria-label": "Output size", "aria-valuemin": 1, "aria-valuemax": 4,
        onkeydown: (e) => this.arrows(e as KeyboardEvent, SCALES.indexOf(this.scale), 3, (n) => this.setScale(SCALES[n])) })),
      keep("dialWords", el("div", { class: "tape" })),
      keep("develop", el("button", { class: "tape main", onclick: call(() => this.develop()) }, el("strong", {}, "Develop"), keep("cost", el("small", {})))),
      keep("away", el("button", { class: "tape corner", onclick: call(() => this.putAway()) }, "Put away")),
      keep("benchEdge", el("div", { class: "edge" }, keep("engine", el("span", {})), el("div", {},
        keep("sound", el("button", { class: "link", onclick: () => this.setSound(!this.sounds.on) })),
        el("button", { class: "link", onclick: call(() => this.licences()) }, "Licences")))));

    this.places.enlarger = el("section", { class: "place", "aria-label": "Camera" },
      el("button", { class: "tape corner", onclick: call(() => this.closeCamera()) }, "Back to bench"),
      keep("shutter", el("button", { class: "shutter", "aria-label": "Take the photo and develop it", onclick: call(() => this.capture()) })),
      keep("turn", el("button", { class: "tape", "aria-label": "Switch between front and back camera", onclick: call(() => this.switchCamera()) }, "Switch")),
      keep("flash", el("button", { class: "tape", "aria-pressed": "false", onclick: () => { this.flash = !this.flash; this.showFlash(); } }, "Flash off")));

    this.places.tray = el("section", { class: "place", "aria-label": "Developing" },
      el("div", { class: "head" }, keep("timeLeft", el("h1", { class: "small", "aria-live": "polite" }, "Getting ready")),
        el("p", {}, keep("progress", el("b", { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": 0 })), keep("queue", el("span", {})))),
      keep("cancel", el("button", { class: "tape", onclick: call(() => this.cancel()) }, "Cancel")));

    this.places.daylight = el("section", { class: "place", "aria-label": "Result" },
      el("div", { class: "head narrow" }, el("h1", { class: "small" }, "Ready"), keep("result", el("p", {}))),
      el("button", { class: "tape corner", onclick: call(() => this.newPhoto()) }, "New photo"),
      el("div", { class: "tools" },
        el("p", { class: "hint" }, "Inside the glass is the original. Hold the print to see all of it."),
        keep("formats", el("div", { class: "choice", role: "radiogroup", "aria-label": "File type" }, ...(["png", "jpg", "webp"] as Format[]).map((f, i, all) =>
          el("button", { role: "radio", onclick: () => this.setFormat(f), onkeydown: (e) => this.arrows(e as KeyboardEvent, i, 3, (n) => { this.setFormat(all[n]); (u.formats.children[n] as HTMLElement).focus(); }) }, f.toUpperCase())))),
        keep("quality", el("label", { class: "quality" }, "Quality", keep("qualityInput", el("input", { type: "range", min: 50, max: 100, value: this.quality, oninput: (e) => this.setQuality(Number((e.target as HTMLInputElement).value)) })), keep("qualityValue", el("output", {})))),
        keep("save", el("button", { class: "tape main", onclick: call(() => this.save()) }, el("strong", {}, "Save"))),
        keep("share", el("button", { class: "tape", onclick: call(() => this.share()) }, "Share")),
        keep("hangUp", el("button", { class: "tape", onclick: call(() => this.toLine()) }, "Drying line"))));

    this.places.line = el("section", { class: "place", "aria-label": "Drying line" },
      el("div", { class: "head" }, el("h1", { class: "small" }, "Drying line"), keep("count", el("p", {}))),
      el("button", { class: "tape corner", onclick: () => this.leaveLine() }, "Bench"),
      keep("lineTools", el("div", { class: "tools" },
        keep("open", el("button", { class: "tape main", onclick: call(() => this.openCentre()) }, el("strong", {}, "Take down"))),
        keep("discard", el("button", { class: "tape", onclick: call(() => this.throwCentre()) }, "Throw away")))));

    this.labels.append(...Object.values(this.places), keep("note", el("div", { class: "note", role: "status" })), keep("papers", el("div", { class: "papers", hidden: true })));
    this.showChoices();
  }

  private arrows(e: KeyboardEvent, at: number, count: number, set: (n: number) => void) {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    set(clamp(at + step, 0, count - 1));
  }

  /** Moves the labels with the room: they belong to the objects, not to the window. */
  private layout() {
    const s = this.scene, u = this.ui, at = (p: Vec3) => s.project(p), wide = s.wide;
    if (s.place === "bench") {
      if (!s.loaded) {
        const b = s.blank.s, w = b.v("w") / 2, h = b.v("h") / 2;
        const a = at([b.v("x") - w, 0, b.v("z") - h]), c = at([b.v("x") + w, 0, b.v("z") + h]);
        cover(u.sheet, a.x, a.y, c.x, c.y);
        const lens = s.spot("lens"), clip = s.spot("clip");
        const l = at([lens[0], 0, lens[2] + (wide ? 1.05 : 0.82)]), k = at([clip[0], 0, clip[2] + (wide ? 1.15 : 0.92)]);
        pin(u.camera, l.x, l.y, 0.5, 0.2, 12, -1.2);
        pin(u.line, k.x, k.y, 0.5, 0.2, 12, 0.9);
      } else {
        const dial = s.spot("dial"), r = wide ? 0.95 : 0.72;
        const a = at([dial[0] - r, 0.3, dial[2] - r]), c = at([dial[0] + r, 0.3, dial[2] + r]);
        cover(u.dial, a.x, a.y, c.x, c.y);
        const below = at(wide ? [dial[0], 0, dial[2] + 1.02] : [0.74, 0, dial[2] - 0.32]);
        pin(u.dialWords, below.x, below.y, 0.5, wide ? 0.1 : 0.5, 12, 0.7);
        const fk = wide ? 0.835 : 0.94;
        MODES.forEach((_, i) => {
          const p = s.filterSpot(i), n = at([p[0] - 0.46 * fk, p[1], p[2] - 0.57 * fk]), m = at([p[0] + 0.46 * fk, p[1], p[2] + 0.57 * fk]);
          cover(u.modes.children[i] as HTMLElement, n.x, n.y, m.x, m.y);
        });
        const drawer = s.spot("drawer"), words = at(wide ? [drawer[0] + 0.1, 0, drawer[2] + 1.68] : [drawer[0], 0, drawer[2] + 0.70]);
        pin(u.modeWords, words.x, words.y, 0.5, 0.1, 12, -0.6);
        const t = s.spot("tongs"), d = at(t);
        pin(u.develop, d.x, d.y, 0.5, 0.5, 14);
      }
    } else if (s.place === "tray") {
      const p = at(wide ? [TRAY[0] + 3.7, 0, 0.9] : [TRAY[0], 0, 2.62]);
      pin(u.cancel, p.x, p.y, 0.5, 0.5, 16, -0.6);
    } else if (s.place === "enlarger") {
      const [w, h] = s.size, safe = s.safe, right = wide ? w - 96 - safe.right : w / 2, y = wide ? h / 2 : h - safe.bottom - 92;
      u.shutter.style.transform = `translate(${right - 52}px, ${y - 52}px)`;
      if (wide) { pin(u.turn, 90 + safe.left, h / 2 + 34, 0.5, 0.5, 20, -0.7); pin(u.flash, 90 + safe.left, h / 2 - 34, 0.5, 0.5, 20, 0.8); }
      else { pin(u.turn, w - 70, y, 0.5, 0.5, 14, -0.7); pin(u.flash, 64, y, 0.5, 0.5, 14, 0.8); }
    }
  }

  /** The labels take the colours of the light in the room. */
  private tint() {
    const d = clamp(this.scene.day.value, 0, 1);
    const value = Math.round(d * 100);
    if (this.labels.dataset.day === String(value)) return;
    this.labels.dataset.day = String(value);
    if (this.device && value > 50 !== this.bright) {
      this.bright = value > 50;
      void this.bridge.call("daylight", { on: this.bright }).catch(() => undefined);
    }
    const blend = (a: number[], b: number[]) => `rgb(${a.map((v, i) => Math.round(mix(v, b[i], d))).join(",")})`;
    const root = document.documentElement.style;
    root.setProperty("--fg", blend([250, 205, 165], [28, 25, 23]));
    root.setProperty("--dim", blend([222, 160, 120], [92, 82, 74]));
    root.setProperty("--tape", blend([236, 190, 146], [222, 205, 170]));
  }

  private showChoices() {
    const u = this.ui, many = this.sources.length > 1;
    MODES.forEach((m, i) => {
      const on = m === this.mode;
      u.modes.children[i].setAttribute("aria-checked", String(on));
      (u.modes.children[i] as HTMLElement).tabIndex = on ? 0 : -1;
      this.scene.filters[i].to(on ? 1 : 0);
    });
    clear(u.modeWords, MODE_WORDS[this.mode][0], el("small", {}, MODE_WORDS[this.mode][1]));
    const at = SCALES.indexOf(this.scale);
    this.scene.dial.to(DIAL_STOPS[at]);
    const e = this.estimate;
    const words = this.scale === 1 ? "Same size, cleaner" : `${this.scale}× larger`;
    u.dial.setAttribute("aria-valuenow", String(this.scale));
    u.dial.setAttribute("aria-valuetext", words);
    clear(u.dialWords, words, el("small", {}, many ? "for every photo" : e ? size(e.outWidth, e.outHeight) : "Turn the dial"));
    (["png", "jpg", "webp"] as Format[]).forEach((f, i) => {
      u.formats.children[i].setAttribute("aria-checked", String(f === this.format));
      (u.formats.children[i] as HTMLElement).tabIndex = f === this.format ? 0 : -1;
    });
    u.quality.hidden = this.format === "png";
    u.qualityValue.textContent = String(this.quality);
    (u.qualityInput as HTMLInputElement).value = String(this.quality);
    u.sound.textContent = this.sounds.on ? "Sound on" : "Sound off";
    u.sound.setAttribute("aria-pressed", String(this.sounds.on));
    this.scene.wake();
  }

  private showDetails() {
    const u = this.ui, s = this.sources, on = s.length > 0;
    for (const name of ["details", "advice", "modes", "modeWords", "dial", "dialWords", "develop", "away"]) u[name].classList.toggle("gone", !on);
    for (const name of ["welcome", "sheet", "line", "benchEdge"]) u[name].classList.toggle("gone", on);
    u.camera.classList.toggle("gone", on || !this.device?.hasCamera);
    if (!on) return;
    const first = s[0], e = this.estimate;
    const name = s.length > 1 ? `${s.length} photos` : first.name;
    const facts = s.length > 1 ? "They develop one after another." : `${size(first.width, first.height)}, ${megapixels(first.width, first.height)}`;
    const lines: (Node | string)[] = [el("b", {}, name), el("br"), facts];
    const advice: (Node | string)[] = [];
    if (e && s.length === 1) {
      if (e.onProcessor) advice.push("No graphics processor found, so this runs on the main processor. ");
      if (e.aiReduced && this.limit > 0)
        advice.push(`Large photo: to finish in ${duration(e.seconds)}, the AI works at ${megapixels(e.aiWidth, e.aiHeight)} and fine detail comes from your original. `,
          el("button", { class: "link", onclick: () => this.setLimit(0) }, `Use every pixel (${duration(e.fullSeconds)})`));
      else if (e.aiReduced)
        advice.push(`The AI works at ${megapixels(e.aiWidth, e.aiHeight)}, the most that fits in memory. Fine detail comes from your original. `, el("button", { class: "link", onclick: () => this.setLimit(TIME_LIMIT) }, "Back to the quick way"));
      else if (this.limit === 0 && e.seconds > TIME_LIMIT)
        advice.push(`The AI reads every pixel. `, el("button", { class: "link", onclick: () => this.setLimit(TIME_LIMIT) }, "Back to the quick way"));
      if (e.outputReduced) advice.push(`The result is ${megapixels(e.outWidth, e.outHeight)}, the largest this device can hold.`);
    }
    if (this.impossible) advice.push(explain(this.impossible));
    clear(u.details, el("p", { style: "margin:0" }, ...lines));
    clear(u.advice, ...advice);
    u.cost.textContent = e ? (s.length > 1 ? `about ${duration(e.seconds)} each` : `about ${duration(e.seconds)}`) : this.impossible ? "Not possible now" : "Timing this device";
  }

  private say(text: string, options: { action?: [string, () => void]; stay?: boolean } = {}) {
    const n = this.ui.note;
    clearTimeout(this.noteTimer);
    clear(n, el("span", {}, text), options.action && el("button", { onclick: () => { this.hush(); options.action![1](); } }, options.action[0]),
      !options.action && !options.stay && el("button", { onclick: () => this.hush() }, "Close"));
    n.classList.add("here");
    if (!options.stay) this.noteTimer = window.setTimeout(() => this.hush(), options.action ? 7000 : Math.max(5000, text.length * 75));
  }
  private hush() { clearTimeout(this.noteTimer); this.ui.note.classList.remove("here"); }
  private trouble(error: unknown) {
    const code = error instanceof HostError ? error.code : "engine_failed";
    if (!(error instanceof HostError)) console.error(error);
    if (code !== "cancelled") this.say(explain(code));
  }
  private haptic(kind: "tick" | "land" | "shutter") { if (this.device?.platform === "android") void this.bridge.call("haptic", { kind }).catch(() => undefined); }
  private remember(key: string, value: string) { void this.bridge.call("setPreference", { key, value }).catch(() => undefined); }

  private arrive(place: Place) {
    this.scene.go(place);
    for (const name in this.places) this.places[name as Place].classList.toggle("here", name === place);
    this.showDetails();
  }

  // ---------------------------------------------------------------- bench

  private setMode(mode: Mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.remember("mode", mode);
    this.sounds.play("tick");
    this.haptic("tick");
    this.showChoices();
    void this.askEstimate();
  }
  private setScale(scale: Scale) {
    if (scale === this.scale) return;
    this.scale = scale;
    this.remember("scale", String(scale));
    this.sounds.play("tick");
    this.haptic("tick");
    this.showChoices();
    void this.askEstimate();
  }
  private setLimit(limit: number) { this.limit = limit; void this.askEstimate(); }
  private setFormat(format: Format) { this.format = format; this.remember("format", format); this.showChoices(); }
  private setQuality(quality: number) { this.quality = quality; this.remember("quality", String(quality)); this.showChoices(); }
  private setSound(on: boolean) { this.sounds.on = on; this.remember("sound", on ? "on" : "off"); this.sounds.play("tick"); this.showChoices(); }

  private async licences() {
    const p = this.ui.papers;
    const text = await fetch("THIRD_PARTY_LICENSES.md").then((r) => (r.ok ? r.text() : ""));
    clear(p, el("button", { class: "tape", onclick: () => (p.hidden = true) }, "Close"), el("pre", {}, text));
    p.hidden = false;
    p.scrollTop = 0;
  }

  private async pick() {
    try { await this.receive(await this.bridge.call("pickImage", {})); } catch (e) { this.trouble(e); }
  }
  private async paste() {
    if (!this.device.canPaste) return;
    try { await this.receive(await this.bridge.call("pasteImage", {})); } catch (e) { this.trouble(e); }
  }

  private async loadPicture(url: string, options?: ImageBitmapOptions): Promise<ImageBitmap> {
    const response = await fetch(url);
    if (!response.ok) throw new HostError("damaged_file");
    return createImageBitmap(await response.blob(), options);
  }
  private async prepare(source: SourceImage): Promise<PrintTextures> {
    const picture = await this.loadPicture(source.preview);
    const textures = { before: this.scene.makeTexture(picture), after: this.scene.makeTexture(picture) };
    picture.close();
    return textures;
  }

  /** New photos arrive: they fall onto the bench. */
  private async receive(picked: Picked, develop = false) {
    this.hush();
    if (picked.problems.length) this.say(picked.problems.length > 1 ? `${picked.problems.length} files could not be opened. ${explain(picked.problems[0].code)}` : explain(picked.problems[0].code));
    if (!picked.images.length) return;
    if (this.tasks.length) { this.say("Wait until the print in the tray is finished."); for (const s of picked.images) this.drop(s); return; }
    const previous = this.sources;
    this.sources = picked.images;
    previous.forEach((s) => this.drop(s));
    this.item = null;
    this.estimate = null;
    this.impossible = null;
    this.limit = TIME_LIMIT;
    const s = this.scene, h = s.hero, first = picked.images[0];
    let textures: PrintTextures;
    try { textures = await this.prepare(first); } catch (e) { this.sources = []; this.arrive("bench"); this.trouble(e); return; }
    s.free(h.textures?.before, h.textures?.after);
    h.textures = textures;
    h.aspect = first.width / first.height;
    h.shown = true;
    s.heroHidden = false;
    s.heroHiddenFor = null;
    s.heroInTray = false;
    s.waiting = 0;
    h.s.set({ developed: 0, wet: 0, tilt: 0, roll: 0, turn: 0.22, x: s.wide ? 0.5 : 0.1, z: -0.7 });
    this.arrive("bench");
    s.setLoaded(true);
    s.placeHero();
    const [w, d] = [h.s.all.w.target, h.s.all.h.target];
    h.s.set({ w, h: d, curl: 0.16 });
    h.drop(4.4);
    this.showChoices();
    this.showDetails();
    if (develop) {
      await wait(motion.reduced ? 100 : 950);
      await this.develop();
    } else void this.askEstimate();
  }
  private drop(source: SourceImage) { void this.bridge.call("discard", { id: source.id }).catch(() => undefined); }

  private putAway() {
    this.sources.forEach((s) => this.drop(s));
    this.sources = [];
    this.estimate = null;
    const s = this.scene;
    s.hero.s.to({ z: 7, turn: 0.4 });
    s.setLoaded(false);
    this.showDetails();
  }

  private async askEstimate() {
    if (!this.sources.length) return;
    const turn = ++this.estimateTurn;
    this.estimate = null;
    this.impossible = null;
    this.showDetails();
    try {
      const e = await this.bridge.call("estimate", { id: this.sources[0].id, mode: this.mode, scale: this.scale, limit: this.limit });
      if (turn !== this.estimateTurn) return;
      this.estimate = e;
      this.showDetails();
      this.showChoices();
    } catch (error) {
      if (turn !== this.estimateTurn) return;
      // This stays on the bench until something changes; a message that disappears would leave a riddle.
      this.impossible = error instanceof HostError ? error.code : "engine_failed";
      this.showDetails();
    }
  }

  // ---------------------------------------------------------------- tray

  private async develop() {
    if (this.tasks.length || !this.sources.length) return;
    this.hush();
    this.estimateTurn++;
    const settings = { mode: this.mode, scale: this.scale, limit: this.limit };
    this.tasks = this.sources.map((source) => ({ source, job: null, item: null, failed: null, textures: null, afterSize: [1, 1] as [number, number], start: null }));
    this.sources = [];
    this.current = 0;
    this.tasks[0].textures = this.scene.hero.textures;
    void this.carryToTray();
    try {
      for (const task of this.tasks) task.job = (await this.bridge.call("enhance", { id: task.source.id, ...settings })).job;
    } catch (error) { this.trouble(error); await this.cancel(); }
  }

  /** The tongs grip the print and carry it into the liquid. */
  private async carryToTray() {
    const s = this.scene, h = s.hero;
    s.busy = true;
    s.setTiles(1, 1);
    s.waiting = this.tasks.length - this.current - 1;
    this.ui.timeLeft.textContent = "Getting ready";
    this.ui.progress.textContent = "";
    this.showQueue();
    if (this.current === 0) {
      s.tongs.to({ x: h.s.v("x") + h.s.v("w") / 2 - 0.12, z: h.s.v("z") + h.s.v("h") / 2 - 0.35, y: 0.06, turn: 0.7, open: 0.13 });
      await wait(motion.reduced ? 50 : 420);
      s.tongs.to({ open: 0.02 });
      await wait(motion.reduced ? 0 : 130);
    }
    if (!this.tasks.length) return;
    this.tongsHold = true;
    this.arrive("tray");
    s.heroInTray = true;
    s.placeHero();
    h.s.to({ y: 1.0 });
    await wait(motion.reduced ? 100 : 700);
    if (!s.heroInTray) return;
    h.s.to({ y: 0.2, wet: 1 });
    await wait(motion.reduced ? 50 : 500);
    this.tongsHold = false;
    s.tongs.to({ open: 0.2 });
    s.tongs.to(s.wide ? { x: TRAY[0] + 2.75, z: 1.55, y: 0.03, turn: 0.35 } : { x: TRAY[0] + 3, z: 2.2, y: 0.03, turn: 0.35 });
  }
  private showQueue() {
    clear(this.ui.queue, this.tasks.length > 1 && el("br"), this.tasks.length > 1 && `Photo ${this.current + 1} of ${this.tasks.length}`);
  }

  private async tile(t: { job: string; index: number; columns: number; rows: number; x: number; y: number; w: number; h: number; url: string }) {
    const task = this.tasks.find((k) => k.job === t.job);
    if (!task) return;
    const s = this.scene;
    if (this.tasks[this.current] !== task) return;
    // The enhanced picture starts as a copy of the original, large enough for real detail.
    // Tiles that arrive in the meantime wait for it.
    task.start ??= (async () => {
      task.textures ??= await this.prepare(task.source);
      const f = Math.min(2048 / Math.max(task.source.width, task.source.height), 4);
      const [w, h] = (task.afterSize = [Math.max(1, Math.round(task.source.width * f)), Math.max(1, Math.round(task.source.height * f))]);
      s.setTiles(t.columns, t.rows);
      const copy = await this.loadPicture(task.source.preview, { resizeWidth: w, resizeHeight: h, resizeQuality: "medium" });
      s.replaceTexture(task.textures.after, copy);
      copy.close();
    })();
    try { await task.start; } catch { return; }
    if (this.tasks[this.current] !== task) return;
    const [w, h] = task.afterSize;
    const x0 = Math.round(t.x * w), y0 = Math.round(t.y * h), x1 = Math.round((t.x + t.w) * w), y1 = Math.round((t.y + t.h) * h);
    try {
      const picture = await this.loadPicture(t.url, { resizeWidth: Math.max(1, x1 - x0), resizeHeight: Math.max(1, y1 - y0), resizeQuality: "high" });
      if (this.tasks[this.current] === task && task.textures) s.putTile(task.textures.after, picture, x0, y0);
      picture.close();
      s.developTile(t.index);
    } catch { /* the finished picture replaces everything in the end */ }
  }

  private async finished(job: string, item: HistoryItem) {
    const task = this.tasks.find((t) => t.job === job);
    if (!task) return;
    task.item = item;
    this.history.unshift(item);
    this.hang(item, 0);
    this.showLine();
    await this.settleTask(task);
  }
  private failed(job: string, code: string) {
    const task = this.tasks.find((t) => t.job === job);
    if (!task) return;
    task.failed = code;
    void this.settleTask(task);
  }

  /** One photo is done, or has failed: bring in the next one or end the work. */
  private async settleTask(task: Task) {
    const s = this.scene, h = s.hero;
    if (this.tasks[this.current] !== task) return;
    if (task.item) {
      if (!task.textures) task.textures = await this.prepare(task.source);
      const after = await this.loadPicture(task.item.after).catch(() => null);
      if (after) { s.replaceTexture(task.textures.after, after); after.close(); }
      s.developAll();
      this.ui.timeLeft.textContent = "Done";
      this.ui.progress.textContent = "100%";
      await wait(motion.reduced ? 100 : 1300);
    }
    if (this.tasks[this.current] !== task) return;
    if (this.current + 1 < this.tasks.length) {
      this.current++;
      const next = this.tasks[this.current];
      h.s.to({ y: 1.2, x: TRAY[0] + 6, turn: 0.2 });
      await wait(motion.reduced ? 100 : 600);
      if (this.tasks[this.current] !== next) return;
      next.textures ??= await this.prepare(next.source);
      s.free(h.textures?.before, h.textures?.after);
      h.textures = next.textures;
      h.aspect = next.source.width / next.source.height;
      h.s.set({ x: TRAY[0] + (s.wide ? -3.4 : 0.95), z: s.wide ? 0.1 : 2.85, y: 0.3, w: 1.0, h: 0.8, developed: 0, turn: 0 });
      void this.carryToTray();
      if (next.item || next.failed) { await wait(1200); await this.settleTask(next); }
      return;
    }
    const done = this.tasks.filter((t) => t.item), bad = this.tasks.filter((t) => t.failed);
    this.tasks = [];
    s.busy = false;
    if (task.item && done.length === 1 && !bad.length) { this.showResult(task.item); return; }
    if (bad.length) this.say(bad.length > 1 ? `${bad.length} photos could not be developed. ${explain(bad[0].failed!)}` : explain(bad[0].failed!));
    if (done.length) {
      s.heroInTray = false;
      this.item = done[done.length - 1].item;
      h.s.set({ developed: 1 });
      this.toLine();
    } else this.backToBench(task);
  }

  /** The light goes on. */
  private showResult(item: HistoryItem) {
    const s = this.scene, h = s.hero;
    this.item = item;
    s.heroInTray = false;
    s.heroHiddenFor = item.id;
    h.s.to({ developed: 1, wet: 0 });
    this.arrive("daylight");
    s.placeHero();
    h.s.all.y.set(h.s.v("y"));
    h.s.to({ y: 1.1 });
    setTimeout(() => { if (s.place === "daylight") h.s.to({ y: 0.012 }); }, motion.reduced ? 50 : 700);
    this.sounds.play("lamp");
    this.showItem(item);
    s.loupe.set({ r: 0 });
    setTimeout(() => this.restLoupe(), motion.reduced ? 100 : 1100);
  }
  private showItem(item: HistoryItem) {
    clear(this.ui.result, el("b", {}, item.name), el("br"), `${size(item.sourceWidth, item.sourceHeight)} became ${size(item.width, item.height)}`, el("br"),
      `${MODE_WORDS[item.mode][0]}, ${duration(item.seconds)}`);
  }
  private restLoupe() {
    const s = this.scene;
    if (s.place !== "daylight" || !s.hero.textures) return;
    const a = s.hero.s.all;
    const r = Math.min(s.wide ? 0.62 : 0.44, a.w.target * 0.32, a.h.target * 0.32);
    s.loupe.set({ x: a.x.target - a.w.target * 0.1, z: a.z.target + a.h.target * 0.04 });
    s.loupe.to({ r });
    s.wake();
  }

  private async cancel() {
    const tasks = this.tasks;
    if (!tasks.length) return;
    this.tasks = [];
    this.scene.busy = false;
    const left = tasks.filter((t) => !t.item);
    for (const t of tasks) if (t.job && !t.item) void this.bridge.call("cancel", { job: t.job }).catch(() => undefined);
    this.backToBench(left[0] ?? tasks[0], left.map((t) => t.source));
  }
  private backToBench(task: Task, sources = [task.source]) {
    const s = this.scene;
    this.tongsHold = false;
    s.heroInTray = false;
    s.waiting = 0;
    this.sources = sources;
    if (task.textures && s.hero.textures !== task.textures) { s.hero.textures = task.textures; s.hero.aspect = task.source.width / task.source.height; }
    s.setTiles(1, 1);
    this.arrive("bench");
    s.setLoaded(true);
    s.hero.s.to({ developed: 0, wet: 0 });
    s.placeHero();
    s.hero.s.to({ y: 0.9 });
    setTimeout(() => { if (!s.heroInTray && s.place === "bench") s.hero.s.to({ y: 0.012 }); }, 600);
    void this.askEstimate();
    this.showChoices();
  }

  /** The app was closed and opened again while the engine kept working. */
  private async resume() {
    const jobs = this.device.jobs;
    this.tasks = jobs.map((j) => ({ source: j.source, job: j.job, item: null, failed: null, textures: null, afterSize: [1, 1] as [number, number], start: null }));
    this.current = 0;
    const s = this.scene, first = this.tasks[0];
    first.textures = await this.prepare(first.source);
    s.hero.textures = first.textures;
    s.hero.aspect = first.source.width / first.source.height;
    s.hero.shown = true;
    s.setLoaded(true);
    s.heroInTray = true;
    this.arrive("tray");
    s.placeHero(true);
    s.busy = true;
    s.waiting = jobs.length - 1;
    this.showQueue();
  }

  // ---------------------------------------------------------------- daylight

  private async save() {
    if (!this.item) return;
    const b = this.ui.save as HTMLButtonElement;
    b.disabled = true;
    try {
      const done = await this.bridge.call("save", { id: this.item.id, format: this.format, quality: this.quality });
      if (done.saved) this.say(`Saved to ${done.where}`);
    } catch (e) { this.trouble(e); }
    b.disabled = false;
  }
  private async share() {
    if (!this.item) return;
    try { await this.bridge.call("share", { id: this.item.id, format: this.format, quality: this.quality }); } catch (e) { this.trouble(e); }
  }
  private newPhoto() {
    const s = this.scene;
    if (this.item) this.heroHome();
    this.item = null;
    this.sources = [];
    s.setLoaded(false);
    this.arrive("bench");
  }
  /** The print flies to its clip on the line; from then on the line draws it. */
  private heroHome() {
    const s = this.scene, h = s.hanging.find((k) => k.id === this.item?.id);
    s.loupe.to({ r: 0 });
    s.setSharp(null, null, [0, 0, 1, 1]);
    if (!h) { s.heroHidden = true; return; }
    s.heroHiddenFor = h.id;
    s.heroToLine(h, false);
    const id = h.id;
    setTimeout(() => {
      if (s.heroHiddenFor !== id || s.place === "daylight" || s.heroInTray || this.sources.length) return;
      s.heroHiddenFor = null;
      s.heroHidden = true;
      h.speed += 0.5;
    }, motion.reduced ? 500 : 1500);
  }

  /** Real pixels for the part of the picture that is in view. */
  private wantSharp() {
    clearTimeout(this.sharpTimer);
    this.sharpTimer = window.setTimeout(async () => {
      const s = this.scene, item = this.item;
      if (!item || s.place !== "daylight" || !s.hero.textures) return;
      const [w, h] = s.size, p = s.printArea();
      const a = s.onTable(0, 0), b = s.onTable(w, h);
      if (!a || !b) return;
      const x0 = clamp((a.x - p.x) / p.w + 0.5, 0, 1), x1 = clamp((b.x - p.x) / p.w + 0.5, 0, 1), y0 = clamp((a.z - p.z) / p.h + 0.5, 0, 1), y1 = clamp((b.z - p.z) / p.h + 0.5, 0, 1);
      if (x1 - x0 < 0.001 || y1 - y0 < 0.001) return;
      const pixels = Math.max((x1 - x0) * p.w, (y1 - y0) * p.h) / s.unit * Math.min(devicePixelRatio, 2);
      const whole = Math.max((x1 - x0) * item.width, (y1 - y0) * item.height), preview = Math.max(item.width, item.height) > 2048 ? 2048 / Math.max(item.width, item.height) : 1;
      if (preview === 1 || pixels < whole * preview * 1.1) { s.setSharp(null, null, [0, 0, 1, 1]); return; }
      const turn = ++this.sharpTurn;
      const area = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, size: Math.min(2048, Math.ceil(pixels)) };
      try {
        const [before, after] = await Promise.all((["before", "after"] as const).map(async (which) => this.loadPicture((await this.bridge.call("region", { id: item.id, which, ...area })).url)));
        if (turn === this.sharpTurn && this.item === item) s.setSharp(before, after, [x0, y0, x1 - x0, y1 - y0]);
        before.close();
        after.close();
      } catch { /* the preview stays */ }
    }, 260);
  }
  private zoomAt(x: number, y: number, factor: number) {
    const s = this.scene, before = s.onTable(x, y);
    const old = s.zoom.target, now = clamp(old * factor, 1, this.maxZoom());
    if (!before || now === old) return;
    s.zoom.to(now);
    const [w, h] = s.size;
    const k = 1 / old - 1 / now, unit = s.unit * s.zoom.value;
    s.pan.to({ x: s.pan.all.x.target + (x - w / 2) * unit * k, z: s.pan.all.z.target + (y - h / 2) * unit * k });
    this.limitPan();
    this.moved();
  }
  private maxZoom() {
    // As far as one pixel of the result for two pixels of the screen, and at least 4 times.
    const s = this.scene, p = s.printArea();
    return this.item ? Math.max(4, (this.item.width / (p.w / (s.unit * s.zoom.value))) * 2) : 4;
  }
  private limitPan() {
    const s = this.scene, p = s.printArea(), z = s.zoom.target;
    const mx = (p.w / 2) * (1 - 1 / z), mz = (p.h / 2) * (1 - 1 / z) + 0.35 * (z > 1 ? 1 : 0);
    s.pan.to({ x: clamp(s.pan.all.x.target, -mx, mx), z: clamp(s.pan.all.z.target, -mz, mz) });
  }
  private moved() {
    const s = this.scene;
    const r = Math.min(s.wide ? 0.62 : 0.44, s.hero.s.v("w") * 0.32, s.hero.s.v("h") * 0.32) / Math.sqrt(s.zoom.target) / (s.zoom.target > 2 ? s.zoom.target / 2.8 + 0.286 : 1);
    s.loupe.to({ r });
    s.relook();
    this.wantSharp();
  }

  // ---------------------------------------------------------------- drying line

  private hang(item: HistoryItem, index: number) {
    this.scene.hang(item.id, item.width / item.height, this.thumbs.get(item.id) ?? null, index);
    if (!this.thumbs.has(item.id))
      this.loadPicture(item.thumb).then((p) => {
        const t = this.scene.makeTexture(p);
        p.close();
        this.thumbs.set(item.id, t);
        for (const h of this.scene.hanging) if (h.id === item.id) h.texture = t;
      }).catch(() => undefined);
  }
  private showLine() {
    const n = this.history.length;
    this.ui.lineTools.classList.toggle("gone", !n);
    if (!n) { clear(this.ui.count, "Nothing is hanging here yet. Finished prints dry on this wire."); return; }
    const c = this.centre();
    if (!c) return;
    clear(this.ui.count, el("b", {}, c.item.name), el("br"), `${size(c.item.width, c.item.height)}, ${date(c.item.created)}`, el("br"), n === 1 ? "1 print" : `Print ${c.index + 1} of ${n}`);
  }
  private centre(): { item: HistoryItem; index: number; hanging: Hanging } | null {
    const s = this.scene;
    let best: Hanging | null = null;
    for (const h of s.hanging) if (!h.leaving && (!best || Math.abs(h.slot.target - s.scroll.target) < Math.abs(best.slot.target - s.scroll.target))) best = h;
    const index = this.history.findIndex((i) => i.id === best?.id);
    return best && index >= 0 ? { item: this.history[index], index, hanging: best } : null;
  }
  private toLine() {
    const s = this.scene, index = Math.max(0, this.history.findIndex((h) => h.id === this.item?.id));
    s.scroll.set(s.slotX(index));
    if (this.item) { this.heroHome(); this.item = null; }
    this.arrive("line");
    this.showLine();
  }
  private leaveLine() { this.scene.setLoaded(false); this.sources = []; this.arrive("bench"); }

  private openCentre() { const c = this.centre(); if (c) void this.open(c.item, c.hanging); }
  private async open(item: HistoryItem, h: Hanging) {
    const s = this.scene, thumb = this.thumbs.get(item.id);
    if (!thumb) return;
    this.sounds.play("clip");
    this.haptic("tick");
    if (s.hero.textures) s.free(s.hero.textures.before, s.hero.textures.after);
    // The small picture is shown at once; the large ones replace it as soon as they are read.
    const small = await this.loadPicture(item.thumb);
    const textures = { before: s.makeTexture(small), after: s.makeTexture(small) };
    small.close();
    s.hero.textures = textures;
    s.hero.aspect = item.width / item.height;
    s.hero.shown = true;
    s.heroHidden = false;
    s.heroInTray = false;
    s.hero.s.set({ developed: 1, wet: 0 });
    s.heroToLine(h, true);
    s.heroHiddenFor = item.id;
    h.pull.set(0);
    this.showResult(item);
    try {
      const [before, after] = await Promise.all([this.loadPicture(item.before), this.loadPicture(item.after)]);
      if (s.hero.textures === textures) { s.replaceTexture(textures.before, before); s.replaceTexture(textures.after, after); }
      before.close();
      after.close();
    } catch { this.say(explain("gone")); }
  }
  private throwCentre() { const c = this.centre(); if (c) this.throwAway(c.item, c.hanging, 1); }
  private throwAway(item: HistoryItem, h: Hanging, side: number) {
    const s = this.scene, index = this.history.indexOf(item);
    if (index < 0) return;
    this.history.splice(index, 1);
    h.leaving = true;
    h.pull.frequency = 0.8;
    h.pull.to(10);
    h.side.to(side * 2.2);
    h.speed += side * 3;
    this.sounds.play("clip");
    s.settleLine();
    this.showLine();
    setTimeout(() => { const i = s.hanging.indexOf(h); if (i >= 0 && h.leaving) s.hanging.splice(i, 1); }, 1600);
    void this.bridge.call("deleteHistory", { id: item.id }).catch(() => undefined);
    this.say("Thrown away.", { action: ["Undo", () => void this.undo(item, index)] });
  }
  private async undo(item: HistoryItem, index: number) {
    try {
      const back = await this.bridge.call("restoreHistory", { id: item.id });
      const at = Math.min(index, this.history.length), old = this.scene.hanging.findIndex((h) => h.id === item.id);
      if (old >= 0) this.scene.hanging.splice(old, 1);
      this.history.splice(at, 0, back);
      this.hang(back, at);
      this.scene.hanging[at].pull.value = 3;
      this.showLine();
    } catch (e) { this.trouble(e); }
  }

  // ---------------------------------------------------------------- camera

  private async openCamera() {
    if (this.tasks.length) return;
    const s = this.scene;
    this.cameraOpen = true;
    s.iris.to(0);
    this.arrive("enlarger");
    (this.ui.shutter as HTMLButtonElement).disabled = true;
    await Promise.all([this.startCamera(false), wait(motion.reduced ? 50 : 850)]);
    if (this.cameraOpen && s.live !== "none") { s.iris.to(1); this.sounds.play("clip"); }
  }
  private async startCamera(next: boolean) {
    const s = this.scene;
    try {
      const state = this.device.nativeCamera ? await this.bridge.call("openCamera", { front: this.front }) : await this.webcam.open(next);
      if (!this.cameraOpen) { this.stopCamera(); return; }
      s.setGate(state.width / state.height);
      s.mirrored = state.mirrored && !this.device.nativeCamera;
      s.video = this.webcam.video;
      s.live = this.device.nativeCamera ? "native" : "video";
      document.body.classList.toggle("hole", this.device.nativeCamera);
      this.ui.turn.classList.toggle("gone", !state.canSwitch);
      this.ui.flash.classList.toggle("gone", !state.hasFlash);
      (this.ui.shutter as HTMLButtonElement).disabled = false;
    } catch (error) {
      this.closeCamera();
      this.trouble(error);
    }
  }
  private stopCamera() {
    this.scene.live = "none";
    document.body.classList.remove("hole");
    if (this.device.nativeCamera) void this.bridge.call("closeCamera", {}).catch(() => undefined);
    else this.webcam.close();
  }
  private closeCamera() {
    this.cameraOpen = false;
    this.scene.iris.to(0);
    setTimeout(() => { if (!this.cameraOpen) this.stopCamera(); }, 260);
    this.arrive("bench");
  }
  private async switchCamera() {
    this.scene.iris.to(0);
    this.sounds.play("clip");
    await wait(300);
    this.front = !this.front;
    await this.startCamera(true);
    this.scene.iris.to(1);
  }
  private showFlash() {
    this.ui.flash.textContent = this.flash ? "Flash on" : "Flash off";
    this.ui.flash.setAttribute("aria-pressed", String(this.flash));
    this.haptic("tick");
  }
  private async capture() {
    if (this.capturing || this.scene.live === "none") return;
    this.capturing = true;
    const s = this.scene, b = this.ui.shutter as HTMLButtonElement;
    b.disabled = true;
    try {
      this.haptic("shutter");
      this.sounds.play("shutter");
      const photo = this.device.nativeCamera ? this.bridge.call("capture", { flash: this.flash }) : this.webcam.capture(this.flash).then((p) => this.bridge.upload(p));
      photo.catch(() => undefined);
      await wait(this.flash ? 500 : 60);
      s.iris.frequency = 5;
      s.iris.to(0);
      const source = await photo;
      await wait(120);
      this.cameraOpen = false;
      this.stopCamera();
      await this.receive({ images: [source], problems: [] }, true);
    } catch (error) {
      s.iris.to(1);
      b.disabled = false;
      this.trouble(error);
    } finally {
      s.iris.frequency = 1.5;
      this.capturing = false;
    }
  }

  // ---------------------------------------------------------------- input

  back() {
    const u = this.ui, s = this.scene;
    if (!u.papers.hidden) { u.papers.hidden = true; return; }
    switch (s.place) {
      case "enlarger": this.closeCamera(); break;
      case "tray": void this.bridge.call("leave", {}).catch(() => undefined); break;   // work goes on in the background
      case "daylight": this.newPhoto(); break;
      case "line": this.leaveLine(); break;
      default: if (s.loaded) this.putAway(); else void this.bridge.call("leave", {}).catch(() => undefined);
    }
  }

  private keyboard() {
    addEventListener("keydown", (e) => {
      const s = this.scene;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && (s.place === "bench" || s.place === "daylight")) { e.preventDefault(); void this.paste(); }
      else if (e.key === "Escape" && !(s.place === "bench" && !s.loaded) && s.place !== "tray") this.back();
      else if (s.place === "line" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) this.scrollLine(Math.round((s.scroll.target + (e.key === "ArrowRight" ? 1 : -1) * s.slotX(1)) / s.slotX(1)) * s.slotX(1));
      else if (s.place === "daylight" && (e.key === "+" || e.key === "=" || e.key === "-")) { const [w, h] = s.size; this.zoomAt(w / 2, h / 2, e.key === "-" ? 0.7 : 1.4); }
      else if (e.key === " " && s.place === "enlarger" && e.target === document.body) void this.capture();
    });
    const over = (e: DragEvent) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; this.scene.blank.s.to({ curl: 0.22 }); this.scene.wake(); };
    addEventListener("dragover", over);
    addEventListener("dragleave", () => this.scene.blank.s.to({ curl: 0.05 }));
    addEventListener("drop", (e) => {
      e.preventDefault();
      this.scene.blank.s.to({ curl: 0.05 });
      const files = e.dataTransfer?.files;
      if (!files?.length || !this.bridge.canDrop || this.scene.place === "enlarger") return;
      this.bridge.drop(files).then((p) => this.receive(p)).catch((x) => this.trouble(x));
    });
    addEventListener("contextmenu", (e) => e.preventDefault());
  }
  private scrollLine(to: number) {
    const s = this.scene;
    s.scroll.to(clamp(to, 0, Math.max(0, s.slotX(this.history.length - 1))));
    s.wake();
    this.showLine();
  }

  /** Touch and mouse, for the objects that are drawn in the room. */
  private pointer() {
    const s = this.scene, points = new Map<number, { x: number; y: number }>();
    let grab: "loupe" | "pan" | "water" | "line" | "print" | "dial" | "sheet" | null = null;
    let from = { x: 0, y: 0, time: 0 }, last = { x: 0, y: 0, time: 0 }, offset = { x: 0, z: 0 }, pinch = 0, speed = 0, hold = 0, pulled: Hanging | null = null;
    const release = () => { clearTimeout(hold); if (this.holding) { this.holding = false; s.hero.s.to({ developed: 1 }); } };

    const down = (e: PointerEvent) => {
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      (e.target as Element).setPointerCapture?.(e.pointerId);
      from = { x: e.clientX, y: e.clientY, time: e.timeStamp };
      last = { ...from };
      speed = 0;
      s.wake();
      if (points.size === 2 && s.place === "daylight") {
        const [a, b] = [...points.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
        grab = null;
        release();
        return;
      }
      const t = s.onTable(e.clientX, e.clientY);
      if (s.place === "daylight" && t) {
        const l = s.loupe, near = Math.hypot(t.x - l.v("x"), t.z - l.v("z"));
        if (near < Math.max(l.v("r") * 1.2, 26 * s.unit)) { grab = "loupe"; offset = { x: l.v("x") - t.x, z: l.v("z") - t.z }; }
        else {
          grab = "pan";
          const p = s.printArea();
          if (Math.abs(t.x - p.x) < p.w / 2 && Math.abs(t.z - p.z) < p.h / 2)
            hold = window.setTimeout(() => { this.holding = true; grab = null; s.hero.s.to({ developed: 0 }); s.wake(); this.haptic("tick"); }, 260);
        }
      } else if (s.place === "tray") {
        const w = s.onTable(e.clientX, e.clientY, 0.36);
        grab = "water";
        if (w) s.touchWater(w.x, w.z, 0.12, -0.09);
      } else if (s.place === "line") {
        const w = s.onWall(e.clientX, e.clientY);
        grab = "line";
        pulled = null;
        if (w) for (const h of s.hanging) {
          const c = s.hangingCentre(h), [hw, hh] = s.hangingSize(h);
          if (!h.leaving && Math.abs(w.x - c.x) < hw / 2 && Math.abs(w.y - c.y) < hh / 2) pulled = h;
        }
      } else if (s.place === "bench" && s.loaded && t) {
        const p = s.printArea();
        if (Math.abs(t.x - p.x) < p.w / 2 && Math.abs(t.z - p.z) < p.h / 2 && !s.hero.falling) { grab = "sheet"; offset = { x: s.hero.s.v("x") - t.x, z: s.hero.s.v("z") - t.z }; s.hero.s.to({ y: 0.12 }); }
      }
    };
    const move = (e: PointerEvent) => {
      const known = points.get(e.pointerId);
      if (!known) {
        if (s.place === "tray" && e.pointerType === "mouse") { const w = s.onTable(e.clientX, e.clientY, 0.36); if (w && Math.hypot(e.movementX, e.movementY) > 2) s.touchWater(w.x, w.z, 0.08, -0.012); }
        return;
      }
      const dx = e.clientX - known.x, dy = e.clientY - known.y;
      known.x = e.clientX;
      known.y = e.clientY;
      s.wake();
      if (points.size === 2 && s.place === "daylight") {
        const [a, b] = [...points.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        s.pan.to({ x: s.pan.all.x.target - (dx / 2) * s.unit, z: s.pan.all.z.target - (dy / 2) * s.unit });
        if (pinch) this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch);
        pinch = d;
        return;
      }
      if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > 7) clearTimeout(hold);
      const t = s.onTable(e.clientX, e.clientY), a = s.hero.s.all;
      if (grab === "loupe" && t) {
        const w = a.w.value / 2, h = a.h.value / 2;
        s.loupe.to({ x: clamp(t.x + offset.x, a.x.value - w, a.x.value + w), z: clamp(t.z + offset.z, a.z.value - h, a.z.value + h) });
      } else if (grab === "pan" && s.zoom.target > 1.01) {
        s.pan.to({ x: s.pan.all.x.target - dx * s.unit, z: s.pan.all.z.target - dy * s.unit });
        this.limitPan();
        s.relook();
        this.wantSharp();
      } else if (grab === "water") {
        const w = s.onTable(e.clientX, e.clientY, 0.36);
        if (w) s.touchWater(w.x, w.z, 0.10, -0.035);
      } else if (grab === "line") {
        const tx = e.clientX - from.x, ty = e.clientY - from.y;
        if (pulled && ty > 14 && ty > Math.abs(tx) * 1.3 && Math.abs(speed) < 0.4) { pulled.pull.to(Math.min(ty * s.unit, 1.4)); return; }
        if (pulled && pulled.pull.target > 0) return;
        const now = e.timeStamp;
        speed = mix(speed, (-dx * s.unit) / Math.max((now - last.time) / 1000, 0.004), 0.4);
        last = { x: e.clientX, y: e.clientY, time: now };
        s.scroll.to(clamp(s.scroll.target - dx * s.unit, -0.8, Math.max(0, s.slotX(this.history.length - 1)) + 0.8));
        this.showLine();
      } else if (grab === "sheet" && t) {
        s.hero.s.to({ x: t.x + offset.x, z: t.z + offset.z });
      }
    };
    const up = (e: PointerEvent) => {
      if (!points.delete(e.pointerId)) return;
      const held = this.holding, tap = Math.hypot(e.clientX - from.x, e.clientY - from.y) < 8 && e.timeStamp - from.time < 400;
      release();
      pinch = 0;
      if (grab === "line") {
        if (pulled && pulled.pull.target > 0.55) { const h = pulled, item = this.history.find((i) => i.id === h.id); if (item) void this.open(item, h); }
        else if (pulled && tap) {
          const h = pulled, item = this.history.find((i) => i.id === h.id);
          if (item && Math.abs(h.slot.target - s.scroll.target) < 0.5) void this.open(item, h); else this.scrollLine(h.slot.target);
        } else {
          pulled?.pull.to(0);
          const step = s.slotX(1), end = clamp(speed, -14, 14) * 0.32;
          this.scrollLine(Math.round((s.scroll.target + end) / step) * step);
        }
      } else if (grab === "sheet") {
        // Carried far enough towards the tray: develop. Otherwise it goes back.
        if (s.hero.s.v("x") > (s.wide ? 2.4 : 1.1)) void this.develop();
        else s.placeHero();
      } else if (grab === "pan" && tap && !held && s.zoom.target > 1.01 && e.pointerType !== "touch") { /* a click changes nothing */ }
      if (s.place === "daylight" && s.zoom.target < 1.06 && s.zoom.target !== 1) { s.zoom.to(1); s.pan.to({ x: 0, z: 0 }); this.moved(); }
      grab = null;
      pulled = null;
    };
    const c = s.canvas;
    c.addEventListener("pointerdown", down);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    addEventListener("wheel", (e) => {
      s.wake();
      if (s.place === "daylight") this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016));
      else if (s.place === "line") {
        const step = s.slotX(1), d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.scrollLine(s.scroll.target + (Math.abs(d) >= 80 ? Math.sign(d) * step : (d / 100) * step));
      }
    }, { passive: true });

    // The dial is turned by dragging around its centre, or by touching a number.
    const dial = this.ui.dial;
    let turning = false;
    const turn = (e: PointerEvent) => {
      const r = dial.getBoundingClientRect();
      const a = Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2)) * (r.width / r.height));
      let best = 0;
      DIAL_STOPS.forEach((stop, i) => { if (Math.abs(a - stop) < Math.abs(a - DIAL_STOPS[best])) best = i; });
      this.setScale(SCALES[best]);
    };
    dial.addEventListener("pointerdown", (e) => { turning = true; dial.setPointerCapture(e.pointerId); turn(e); });
    dial.addEventListener("pointermove", (e) => { if (turning) turn(e); });
    dial.addEventListener("pointerup", () => (turning = false));
    dial.addEventListener("pointercancel", () => (turning = false));
  }

  // ---------------------------------------------------------------- every frame

  private bright = false;
  private drew = false;
  private lastCall = 0;
  private lastDrawn = 0;
  private lastGate = "";
  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    const s = this.scene;
    // The time from a drawn frame to the next call is what that frame has cost.
    if (this.drew) s.adapt(now - this.lastCall);
    this.drew = false;
    this.lastCall = now;
    // While the AI needs the graphics processor, draw only half as often.
    if (s.busy && s.place === "tray" && now - this.lastDrawn < Math.max(30, s.pause) && (s.still || s.pause > 0)) return;
    const real = (now - this.lastFrame) / 1000, dt = Math.min(real, 0.1);
    this.lastFrame = now;
    if (this.tongsHold) {
      const h = s.hero.s;
      s.tongs.set({ x: h.v("x") + h.v("w") / 2 - 0.12, z: h.v("z") + h.v("h") / 2 - 0.35, y: h.v("y") + 0.05 });
    }
    const drawn = s.frame(dt, real);
    if (drawn) {
      this.lastDrawn = now;
      this.drew = true;
    }
    this.layout();
    this.tint();
    if (this.device?.nativeCamera && this.cameraOpen) {
      const g = s.gateOnScreen(), key = [g.x, g.y, g.w, g.h].map((v) => Math.round(v)).join();
      if (key !== this.lastGate && s.place === "enlarger") { this.lastGate = key; void this.bridge.call("cameraFrame", g).catch(() => undefined); }
    }
  };
}
