/** The modern look of Safelight: a normal program with a stage, a panel and a library. */
import { HostError, type Bridge, type DeviceInfo, type Estimate, type Format, type HistoryItem, type Mode, type Picked, type Scale, type SourceImage } from "../bridge.ts";
import { about, date, duration, enlargement, explain, megapixels, remarks, size } from "../copy.ts";
import { clear, el } from "../dom.ts";
import { clamp } from "../math.ts";
import { Sounds } from "../sound.ts";
import { motion } from "../spring.ts";
import { Webcam } from "../webcam.ts";
import { choice, icon, words, type Choice } from "./parts.ts";
import { Photo, load } from "./photo.ts";
import { scenery, type Scenery } from "./scenery.ts";
import { Stage, fit, type Rect } from "./stage.ts";

type Place = "home" | "editor" | "running" | "result" | "library" | "camera";
type Theme = "system" | "light" | "dark" | "darkroom";
const NAMES: Record<Place, string> = { home: "Start", editor: "Photo", running: "Enhancing", result: "Result", library: "Library", camera: "Camera" };
const MODES: { value: Mode; name: string; about: string }[] = [
  { value: "photo", name: "Photo", about: "Best for real photographs" },
  { value: "illustration", name: "Illustration", about: "Best for drawings and anime" },
  { value: "fast", name: "Fast", about: "Quickest, with less detail" },
];
const TIME_LIMIT = 180;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, motion.reduced ? Math.min(ms, 60) : ms));

interface Task { source: SourceImage; job: string | null; item: HistoryItem | null; failed: string | null; photo: Photo | null; start: Promise<void> | null }

export class ModernApp {
  private stage: Stage;
  private sounds = new Sounds();
  private webcam = new Webcam();
  private root = document.documentElement;
  private place: Place = "home";
  private ui = {} as Record<string, HTMLElement>;
  private places = {} as Record<Place, HTMLElement>;
  private modes!: Choice<Mode>;
  private scales!: Choice<Scale>;
  private formats!: Choice<Format>;
  private tabs!: Choice<string>;
  private looks!: Choice<Theme>;

  private mode: Mode = "photo";
  private scale: Scale = 2;
  private limit = TIME_LIMIT;
  private format: Format = "png";
  private quality = 92;
  private theme: Theme = "system";
  private dark = true;

  private sources: SourceImage[] = [];
  private tasks: Task[] = [];
  private current = 0;
  private estimate: Estimate | null = null;
  private estimateTurn = 0;
  private impossible: string | null = null;
  private item: HistoryItem | null = null;
  private fromLibrary = false;
  private history: HistoryItem[] = [];
  private zoom = 1;
  private patchTimer = 0;
  private patchTurn = 0;
  private noteTimer = 0;
  private air!: HTMLElement;
  private view: Scenery | null = null;
  private viewKey = "";
  private front = false;
  private flash = false;
  private cameraOpen = false;
  private capturing = false;
  private cameraAspect = 4 / 3;
  private lite = 0;

  constructor(private bridge: Bridge, private device: DeviceInfo) {
    const canvas = el("canvas", { id: "stage", "aria-hidden": "true" });
    this.air = el("div", { class: "air" });
    document.body.append(this.air, el("div", { class: "veil" }), canvas);
    this.stage = new Stage(canvas);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    motion.reduced = reduce.matches;
    reduce.addEventListener("change", () => (motion.reduced = reduce.matches));
  }

  // ---------------------------------------------------------------- start

  async start() {
    const p = this.device.preferences;
    if (MODES.some((m) => m.value === p.mode)) this.mode = p.mode as Mode;
    if ([1, 2, 4].includes(Number(p.scale))) this.scale = Number(p.scale) as Scale;
    if (["png", "jpg", "webp"].includes(p.format)) this.format = p.format as Format;
    if (Number(p.quality)) this.quality = clamp(Number(p.quality), 50, 100);
    if (["light", "dark"].includes(p.theme)) this.theme = p.theme as Theme;
    this.sounds.on = p.sound === "on";
    this.build();
    this.insets(this.device.safeArea);
    this.applyTheme();
    matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (this.theme === "system") this.applyTheme(); });
    addEventListener("resize", () => this.resize());
    this.resize();
    this.stage.onFrame = () => this.follow();
    this.stage.onSlow = (ms) => this.slow(ms);
    this.stage.defocus.set(motion.reduced ? 0 : 1);
    this.go("home", true);
    this.pointer();
    this.keyboard();
    this.listen();
    this.history = (await this.bridge.call("listHistory", {})).items;
    this.showLibrary();
    if (this.device.jobs.length) await this.resume();
  }
  private listen() {
    const b = this.bridge;
    b.on("received", (picked) => void this.receive(picked));
    b.on("receiving", ({ count }) => this.say(count > 1 ? `Opening ${count} photos` : "Opening the photo", { stay: true }));
    b.on("insets", (area) => { this.insets(area); this.resize(); });
    b.on("back", () => this.back());
    b.on("tile", (tile) => void this.tile(tile));
    b.on("finished", ({ job, item }) => void this.finished(job, item));
    b.on("failed", ({ job, code }) => this.failed(job, code));
    b.on("progress", (p) => {
      const at = this.tasks.findIndex((t) => t.job === p.job);
      if (at < 0 || at !== this.current) return;
      const u = this.ui, percent = Math.floor(p.percent + 1e-6);
      words(u.left, p.phase === "preparing" ? "Getting ready" : p.phase === "finishing" ? "Finishing" : p.secondsLeft < 0 ? "Enhancing" : p.secondsLeft < 8 ? "Almost done" : `${duration(p.secondsLeft)} left`);
      u.tiles.textContent = p.total ? `${p.done} of ${p.total} tiles done` : p.phase === "finishing" ? "Putting the tiles together" : "The AI is starting";
      clear(u.percent, String(percent), el("i", {}, "%"));
      u.bar.style.transform = `scaleX(${p.percent / 100})`;
      u.track.setAttribute("aria-valuenow", String(percent));
    });
  }
  private insets(area: DeviceInfo["safeArea"]) {
    for (const side of ["top", "right", "bottom", "left"] as const) this.root.style.setProperty(`--${side}`, `${area[side]}px`);
    this.device.safeArea = area;
  }
  /** Measured while something moves: slow devices lose the costly effects, never the movement. */
  private slow(ms: number) {
    if (ms < 30 || this.lite >= 2 || document.hidden) return;
    this.lite++;
    this.root.classList.add(this.lite === 1 ? "lite" : "lite2");
  }

  // ---------------------------------------------------------------- the page

  private build() {
    const u = this.ui, call = (f: () => unknown) => () => void f();
    const keep = <T extends HTMLElement>(name: string, node: T) => ((u[name] = node), node);
    const place = (name: Place, ...children: (Node | false)[]) => (this.places[name] = el("section", { class: "place", "aria-label": NAMES[name] }, ...children));
    const touch = this.device.platform === "android";

    this.modes = choice<Mode>("Kind of picture", "list", MODES, (m) => this.setMode(m));
    this.scales = choice<Scale>("Output size", "segments", ([1, 2, 4] as Scale[]).map((s) => ({ value: s, name: `${s}×`, say: s === 1 ? "Same size" : `${s} times larger` })), (s) => this.setScale(s));
    this.formats = choice<Format>("File type", "segments", [{ value: "png", name: "PNG" }, { value: "jpg", name: "JPG" }, { value: "webp", name: "WebP" }], (f) => this.setFormat(f));
    this.tabs = choice<string>("Pages", "tabs swap", [{ value: "home", name: "Enhance" }, { value: "library", name: "Library" }], (t) => this.setTab(t));
    this.looks = choice<Theme>("Look", "looks", [{ value: "system", name: "System" }, { value: "light", name: "Light" }, { value: "dark", name: "Dark" }, { value: "darkroom", name: "Darkroom" }], (t) => void this.setTheme(t));

    place("home",
      el("button", { class: "whole", "aria-label": "Open a photo from this device", tabindex: "-1", onclick: call(() => this.pick()) }),
      el("div", { class: "hello" }, el("h1", {}, "Bring a photo into focus"),
        el("p", {}, this.device.canPaste ? "Drop it here or press Ctrl+V. It never leaves this device." : "Your photo never leaves this device."),
        el("div", { class: "row" }, el("button", { class: "main", onclick: call(() => this.pick()) }, "Choose a photo"),
          this.device.hasCamera && el("button", { class: "plain", onclick: call(() => this.openCamera()) }, icon("camera"), "Camera"))));

    place("editor", keep("editorSheet", el("div", { class: "panel sheet" }, el("div", { class: "body" },
      keep("editorHead", el("div", { class: "head" })),
      el("div", { class: "group" }, el("h2", {}, "Kind of picture"), this.modes.node, keep("modeAbout", el("output", { class: "under slim" }))),
      el("div", { class: "group" }, el("h2", {}, "Size"), this.scales.node, keep("sizeWords", el("output", { class: "under" }))),
      keep("remarks", el("div", { class: "remarks" }))),
      keep("enhance", el("button", { class: "main", onclick: call(() => this.enhance()) }, "Enhance", keep("cost", el("small", {})))))));

    place("running", keep("running", el("div", { class: "running" },
      keep("percent", el("div", { class: "percent" })),
      el("div", { class: "about" }, keep("queue", el("span", {})), keep("left", el("b", { "aria-live": "polite" })), keep("tiles", el("span", {}))),
      el("button", { class: "plain panel", onclick: call(() => this.cancel()) }, "Cancel"),
      keep("track", el("div", { class: "track", role: "progressbar", "aria-label": "Progress", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": 0 }, keep("bar", el("i", {})))))));

    place("result",
      keep("divider", el("div", { class: "divider", role: "slider", tabindex: 0, "aria-label": "Compare original and enhanced", "aria-valuemin": 0, "aria-valuemax": 100 }, el("span", {}, icon("grips")))),
      keep("tagBefore", el("div", { class: "tag" }, "Original")), keep("tagAfter", el("div", { class: "tag" }, "Enhanced")),
      keep("resultSheet", el("div", { class: "panel sheet" }, el("div", { class: "body" },
        keep("resultHead", el("div", { class: "head" })),
        el("div", { class: "group" }, el("h2", {}, "File type"), this.formats.node),
        keep("quality", el("div", { class: "quality" }, el("label", {}, "Quality", keep("qualityInput", el("input", { type: "range", min: 50, max: 100, oninput: (e) => this.setQuality(Number((e.target as HTMLInputElement).value)) })), keep("qualityValue", el("output", {})))))),
        el("div", { class: "row" }, keep("save", el("button", { class: "main", onclick: call(() => this.save()) }, "Save")),
          this.device.canShare && el("button", { class: "round", "aria-label": "Share", title: "Share", onclick: call(() => this.share()) }, icon("share")),
          el("button", { class: "round", "aria-label": "Delete", title: "Delete", onclick: call(() => this.remove()) }, icon("bin"))),
        el("button", { class: "plain", onclick: call(() => this.home()) }, icon("plus"), "New photo"))));

    place("library", keep("shelf", el("div", { class: "shelf" }, el("h1", {}, "Library"), keep("count", el("p", {})), keep("prints", el("div", { class: "prints" })))));

    place("camera",
      keep("turn", el("button", { class: "round lensside", "aria-label": "Switch between front and back camera", onclick: call(() => this.switchCamera()) }, icon("swap"))),
      keep("shoot", el("button", { class: "shoot", "aria-label": "Take the photo and enhance it", onclick: call(() => this.capture()) })),
      keep("flash", el("button", { class: "round lensside", "aria-label": "Flash", "aria-pressed": "false", onclick: () => { this.flash = !this.flash; u.flash.setAttribute("aria-pressed", String(this.flash)); this.haptic("tick"); } }, icon("flash"))));

    const bar = el("header", { class: "bar" },
      keep("mark", el("div", { class: "mark swap" }, "Safelight")),
      keep("back", el("button", { class: "round back swap", "aria-label": "Back", onclick: () => this.back() }, icon("back"))),
      keep("title", el("div", { class: "title swap" })),
      this.tabs.node,
      keep("settings", el("button", { class: "round settings swap", "aria-label": "Appearance and sound", "aria-expanded": "false", onclick: () => this.menu() }, icon("look"))));

    keep("menu", el("div", { class: "panel menu", role: "dialog", "aria-label": "Appearance and sound" },
      el("div", { class: "group" }, el("h2", {}, "Look"), this.looks.node),
      keep("sound", el("button", { class: "switch", role: "switch", onclick: () => this.setSound(!this.sounds.on) }, "Sounds", el("i", {}))),
      el("p", { class: "engine" }, `Works offline, ${this.device.gpu ? `on your ${this.device.gpu}` : "on this device's main processor"}. Version ${this.device.version}`)));

    document.body.append(...Object.values(this.places), keep("brackets", el("div", { class: "brackets" })), bar, u.menu, el("div", { class: "shade", onclick: () => this.menu(false) }),
      keep("note", el("div", { class: "panel note", role: "status" })), keep("flashing", el("div", { class: "flashing" })));
    for (const b of document.querySelectorAll<HTMLElement>(".body")) b.addEventListener("scroll", () => b.classList.toggle("more", b.scrollHeight - b.scrollTop > b.clientHeight + 4), { passive: true });
    if (touch) this.root.classList.add("touch");
    this.modes.set(this.mode); this.scales.set(this.scale); this.formats.set(this.format); this.tabs.set("home"); this.looks.set(this.theme);
    this.setSound(this.sounds.on, true);
    this.showFormat();
  }

  // ---------------------------------------------------------------- places

  private get wide() { return innerWidth >= innerHeight && innerWidth >= 700; }
  /** Room for the picture in each place. */
  private room(place: Place = this.place): Rect {
    const W = innerWidth, H = innerHeight, s = this.device.safeArea, top = s.top + 64, wide = this.wide;
    const box = (l: number, t: number, r: number, b: number): Rect => ({ x: s.left + l, y: t, w: Math.max(80, W - s.left - s.right - l - r), h: Math.max(80, H - t - s.bottom - b) });
    switch (place) {
      case "home": return wide ? box(Math.max(28, W * 0.055), top + 12, Math.max(28, W * 0.055), 36) : box(12, top + 2, 12, 84);
      case "editor": case "result": {
        const sheet = (place === "editor" ? this.ui.editorSheet : this.ui.resultSheet).offsetHeight;
        return wide ? box(32, top + 6, 392, 32) : box(16, top + 8, 16, sheet + 26);
      }
      case "running": return wide ? box(32, top - 34, 32, this.ui.running.offsetHeight + 54) : box(16, s.top + 26, 16, this.ui.running.offsetHeight + 50);
      case "camera": return wide ? box(90, top - 30, 150, 34) : box(12, top + 2, 12, 142);
      case "library": return box(40, top, 40, 40);
    }
  }
  private aim(now = false) {
    const st = this.stage, room = this.room(), photo = st.photo;
    if (this.place === "library") return;
    for (const b of document.querySelectorAll<HTMLElement>(".body")) b.classList.toggle("more", b.scrollHeight - b.scrollTop > b.clientHeight + 4);
    if (this.place === "home") st.move(room, 30, now);
    else if (this.place === "camera") st.move(fit(room, this.cameraAspect), 28, now);
    else if (photo) this.applyZoom(now);
    const g = st.goal();
    for (const [k, v] of [["--fx", g.x], ["--fy", g.y], ["--fw", g.w], ["--fh", g.h]] as const) this.root.style.setProperty(k, `${v}px`);
    if (this.place === "camera") this.layCamera(g);
  }
  private go(place: Place, now = false) {
    const u = this.ui;
    this.place = place;
    this.root.dataset.place = place;
    for (const name in this.places) this.places[name as Place].classList.toggle("here", name === place);
    const tabs = place === "home" || place === "library";
    this.tabs.node.classList.toggle("off", !tabs);
    this.tabs.set(place === "library" ? "library" : "home");
    u.mark.classList.toggle("off", !tabs);
    u.back.classList.toggle("off", tabs || place === "running");
    u.title.classList.toggle("off", place !== "editor" && place !== "result");
    u.settings.classList.toggle("off", !tabs);
    this.menu(false);
    const st = this.stage;
    st.enhancing = place === "running";
    st.comparing = place === "result";
    if (place !== "running") st.bracket.to({ alpha: 0 });
    st.scenery.to(place === "home" ? 1 : 0);
    if (place === "home" && !now) st.defocus.to(0.8);
    this.settle();
    this.aim(now);
    st.wake();
  }
  private settle() { for (const c of [this.modes, this.scales, this.formats, this.tabs, this.looks]) c.settle(); }
  private resize() {
    this.stage.resize(innerWidth, innerHeight);
    this.settle();
    this.aim(true);
    this.drawView();
  }
  /** Handles, labels and brackets stay with the moving picture. */
  private follow() {
    const st = this.stage, u = this.ui, f = st.rect();
    if (this.place === "result") {
      const share = clamp(st.split.value, 0, 1), x = f.x + share * f.w;
      u.divider.style.transform = `translate(${x}px, ${f.y}px)`;
      u.divider.style.height = `${f.h}px`;
      u.divider.setAttribute("aria-valuenow", String(Math.round(share * 100)));
      u.tagBefore.style.transform = `translate(${f.x + 14}px, ${f.y + 14}px)`;
      u.tagAfter.style.transform = `translate(${f.x + f.w - u.tagAfter.offsetWidth - 14}px, ${f.y + 14}px)`;
      u.tagBefore.style.opacity = share * f.w > u.tagBefore.offsetWidth + 30 ? "1" : "0";
      u.tagAfter.style.opacity = (1 - share) * f.w > u.tagAfter.offsetWidth + 30 ? "1" : "0";
    }
    const b = st.bracket, alpha = clamp(b.v("alpha"), 0, 1);
    u.brackets.style.opacity = String(alpha);
    if (alpha > 0.01 && st.photo) {
      const i = st.image(f), pad = 3;
      u.brackets.style.transform = `translate(${i.x + b.v("x") * i.w + pad}px, ${i.y + b.v("y") * i.h + pad}px)`;
      u.brackets.style.width = `${Math.max(20, b.v("w") * i.w - pad * 2)}px`;
      u.brackets.style.height = `${Math.max(20, b.v("h") * i.h - pad * 2)}px`;
    }
    if (this.place === "camera" && this.device.nativeCamera) this.reportCamera(f);
  }

  // ---------------------------------------------------------------- air and light

  private breathe(canvas: HTMLCanvasElement) {
    if (this.air.lastElementChild === canvas) return;
    const old = ([...this.air.children] as HTMLElement[]).filter((c) => c !== canvas);
    this.air.append(canvas);
    if (!old.length) return;
    const a = canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motion.reduced ? 10 : 800, easing: "ease-in-out" });
    a.onfinish = () => old.forEach((c) => c.remove());
  }
  private drawView() {
    const key = `${innerWidth}x${innerHeight}${this.dark}`;
    if (key !== this.viewKey) {
      this.viewKey = key;
      const view = (this.view = scenery(innerWidth, innerHeight, this.dark)), old = this.stage.landscape;
      this.stage.landscape = view.sharp;
      if (old instanceof ImageBitmap) old.close();
      // As a bitmap it stays on the graphics processor instead of being sent there for every frame.
      void createImageBitmap(view.sharp).then((b) => { if (this.view === view) this.stage.landscape = b; else b.close(); }).catch(() => undefined);
    } else if (this.place !== "home") return;
    if (this.place === "home" || this.place === "library") this.breathe(this.view!.soft);
    this.stage.wake();
  }
  private photoAir(photo: Photo) { this.breathe(photo.ambient(innerWidth, innerHeight)); }
  private applyTheme() {
    this.dark = this.theme === "dark" || (this.theme === "system" && !matchMedia("(prefers-color-scheme: light)").matches);
    this.root.dataset.theme = this.dark ? "dark" : "light";
    this.stage.solid = this.dark ? "#17181a" : "#e4e8eb";
    void this.bridge.call("daylight", { on: !this.dark, caption: this.dark ? "#17181A" : "#E4E8EB", text: this.dark ? "#F6F7F8" : "#15181B" }).catch(() => undefined);
    this.drawView();
  }
  private async setTheme(theme: Theme) {
    this.looks.set(theme);
    if (theme === "darkroom") {
      await this.bridge.call("setPreference", { key: "look", value: "darkroom" }).catch(() => undefined);
      document.body.classList.add("leaving");
      await wait(280);
      location.reload();
      return;
    }
    this.theme = theme;
    this.remember("theme", theme);
    this.applyTheme();
  }
  private menu(open = !this.ui.menu.classList.contains("here")) {
    this.ui.menu.classList.toggle("here", open);
    this.ui.settings.setAttribute("aria-expanded", String(open));
    if (open) this.looks.settle();
  }
  private setSound(on: boolean, quiet = false) {
    this.sounds.on = on;
    this.ui.sound.setAttribute("aria-checked", String(on));
    if (quiet) return;
    this.remember("sound", on ? "on" : "off");
    this.sounds.play("tick");
  }

  // ---------------------------------------------------------------- messages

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
  private haptic(kind: "tick" | "land" | "shutter") { if (this.device.platform === "android") void this.bridge.call("haptic", { kind }).catch(() => undefined); }
  private remember(key: string, value: string) { void this.bridge.call("setPreference", { key, value }).catch(() => undefined); }
  private tick() { this.sounds.play("tick"); this.haptic("tick"); }

  // ---------------------------------------------------------------- choosing

  private setTab(tab: string) {
    if (tab === "library" && this.place !== "library") { this.tick(); this.toLibrary(); }
    else if (tab === "home" && this.place === "library") { this.tick(); this.home(); }
  }
  private setMode(mode: Mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.modes.set(mode);
    this.remember("mode", mode);
    this.tick();
    void this.askEstimate();
  }
  private setScale(scale: Scale) {
    if (scale === this.scale) return;
    this.scale = scale;
    this.scales.set(scale);
    this.remember("scale", String(scale));
    this.tick();
    void this.askEstimate();
  }
  private setFormat(format: Format) { if (format === this.format) return; this.format = format; this.formats.set(format); this.remember("format", format); this.tick(); this.showFormat(); setTimeout(() => this.aim(), 420); }
  private setQuality(quality: number) { this.quality = quality; this.remember("quality", String(quality)); this.showFormat(); }
  private showFormat() {
    const u = this.ui, input = u.qualityInput as HTMLInputElement;
    u.quality.classList.toggle("off", this.format === "png");
    input.disabled = this.format === "png";
    input.value = String(this.quality);
    input.style.setProperty("--at", `${(this.quality - 50) * 2}%`);
    u.qualityValue.textContent = String(this.quality);
  }

  private async pick() { try { await this.receive(await this.bridge.call("pickImage", {})); } catch (e) { this.trouble(e); } }
  private async paste() { if (this.device.canPaste) try { await this.receive(await this.bridge.call("pasteImage", {})); } catch (e) { this.trouble(e); } }
  private drop(source: SourceImage) { void this.bridge.call("discard", { id: source.id }).catch(() => undefined); }

  private async receive(picked: Picked, enhance = false) {
    this.hush();
    if (picked.problems.length) this.say(picked.problems.length > 1 ? `${picked.problems.length} files could not be opened. ${explain(picked.problems[0].code)}` : explain(picked.problems[0].code));
    if (!picked.images.length) return;
    if (this.tasks.length) { this.say("Wait until this photo is finished."); picked.images.forEach((s) => this.drop(s)); return; }
    const previous = this.sources, first = picked.images[0];
    this.sources = picked.images;
    previous.forEach((s) => this.drop(s));
    this.item = null;
    this.estimate = null;
    this.impossible = null;
    this.limit = TIME_LIMIT;
    let photo: Photo;
    try { photo = new Photo(await load(first.preview)); } catch { this.sources = []; this.home(); this.say(explain("damaged_file")); return; }
    if (this.sources[0] !== first) { photo.close(); return; }
    const st = this.stage;
    st.show(photo, this.place === "home" || this.place === "library");
    st.frame.to({ alpha: 1 });
    // It arrives far out of focus and gets sharp while the frame takes its shape.
    st.defocus.set(motion.reduced ? 0 : 1);
    st.defocus.to(0);
    this.zoom = 1;
    this.photoAir(photo);
    this.showEditor();
    this.go("editor");
    this.sounds.play("land");
    this.haptic("land");
    if (enhance) { await wait(700); await this.enhance(); } else void this.askEstimate();
  }

  // ---------------------------------------------------------------- the panel

  private heading(node: HTMLElement, name: string, facts: string) {
    clear(node, el("b", {}, name), el("p", {}, facts));
    clear(this.ui.title, el("b", {}, name), el("small", {}, facts));
  }
  private showEditor() {
    const s = this.sources, u = this.ui, e = this.estimate, one = s.length === 1;
    if (!s.length) return;
    this.heading(u.editorHead, one ? s[0].name : `${s.length} photos`, one ? `${size(s[0].width, s[0].height)}, ${megapixels(s[0].width, s[0].height)}` : "They are enhanced one after another");
    words(u.modeAbout, MODES.find((m) => m.value === this.mode)!.about);
    words(u.sizeWords, one ? enlargement(this.scale, e, s[0]) + (e ? `, ${size(e.outWidth, e.outHeight)}` : "") : enlargement(this.scale, null, null));
    const all = e && one ? remarks(e, this.limit, TIME_LIMIT).map((r) => el("p", {}, r.text, r.action && " ", r.action && el("button", { onclick: () => { this.limit = r.action!.limit; void this.askEstimate(); } }, r.action.label))) : [];
    if (this.impossible) all.push(el("p", {}, explain(this.impossible)));
    if (e || this.impossible || !one) clear(u.remarks, ...all);
    words(u.cost, e ? `${about(e.seconds)}${one ? "" : " each"}` : this.impossible ? "not possible now" : "timing this device");
    if (this.place === "editor") this.aim();
  }
  private async askEstimate() {
    if (!this.sources.length) return;
    const turn = ++this.estimateTurn;
    this.estimate = null;
    this.impossible = null;
    this.showEditor();
    try {
      const e = await this.bridge.call("estimate", { id: this.sources[0].id, mode: this.mode, scale: this.scale, limit: this.limit });
      if (turn !== this.estimateTurn) return;
      this.estimate = e;
    } catch (error) {
      if (turn !== this.estimateTurn) return;
      this.impossible = error instanceof HostError ? error.code : "engine_failed";
    }
    this.showEditor();
  }

  // ---------------------------------------------------------------- enhancing

  private async enhance() {
    if (this.tasks.length || !this.sources.length) return;
    this.hush();
    this.estimateTurn++;
    const settings = { mode: this.mode, scale: this.scale, limit: this.limit };
    this.tasks = this.sources.map((source) => ({ source, job: null, item: null, failed: null, photo: null, start: null }));
    this.sources = [];
    this.current = 0;
    this.tasks[0].photo = this.stage.photo;
    this.sounds.play("clip");
    this.beginTask();
    this.go("running");
    try {
      for (const task of this.tasks) task.job = (await this.bridge.call("enhance", { id: task.source.id, ...settings })).job;
    } catch (error) { this.trouble(error); this.cancel(); }
  }
  /** The photo goes out of focus. Every finished tile brings its part back, sharper than before. */
  private beginTask() {
    const u = this.ui, st = this.stage;
    st.tiles(1, 1);
    st.enhancing = true;
    st.defocus.to(0.62);
    clear(u.percent, "0", el("i", {}, "%"));
    u.bar.style.transform = "scaleX(0)";
    u.left.textContent = "Getting ready";
    u.tiles.textContent = "The AI is starting";
    u.queue.textContent = this.tasks.length > 1 ? `Photo ${this.current + 1} of ${this.tasks.length}` : "";
    st.wake();
  }
  private async tile(t: { job: string; index: number; columns: number; rows: number; x: number; y: number; w: number; h: number; url: string }) {
    const task = this.tasks.find((k) => k.job === t.job);
    if (!task || this.tasks[this.current] !== task) return;
    task.start ??= (async () => {
      if (!task.photo) { task.photo = new Photo(await load(task.source.preview)); this.stage.show(task.photo); this.aim(); }
      const long = Math.max(task.source.width, task.source.height);
      task.photo.begin(Math.min(1800, long * 4));
      this.stage.tiles(t.columns, t.rows);
    })();
    try {
      await task.start;
      const picture = await load(t.url);
      if (this.tasks[this.current] === task && task.photo?.work) { task.photo.put(picture, t.x, t.y, t.w, t.h); this.stage.finish(t.index); }
      picture.close();
    } catch { /* the finished picture replaces everything in the end */ }
  }
  private async finished(job: string, item: HistoryItem) {
    const task = this.tasks.find((t) => t.job === job);
    if (!task) return;
    task.item = item;
    this.history.unshift(item);
    this.showLibrary();
    await this.settleTask(task);
  }
  private failed(job: string, code: string) {
    const task = this.tasks.find((t) => t.job === job);
    if (!task) return;
    task.failed = code;
    void this.settleTask(task);
  }
  private async settleTask(task: Task) {
    if (this.tasks[this.current] !== task) return;
    const st = this.stage;
    if (task.item) {
      const after = await load(task.item.after).catch(() => null);
      task.photo ??= st.photo;
      if (after && task.photo) {
        if (!task.photo.work) { task.photo.begin(600); st.tiles(1, 1); }
        const w = task.photo.work!;
        task.photo.after = after;
        if (st.grid.value.every((v) => v >= 1)) { w.width = w.width; w.getContext("2d")!.drawImage(after, 0, 0, w.width, w.height); }
        else w.getContext("2d")!.drawImage(after, 0, 0, w.width, w.height);
      }
      st.finishAll();
      words(this.ui.left, "Done");
      await wait(900);
    }
    if (this.tasks[this.current] !== task) return;
    if (this.current + 1 < this.tasks.length) {
      this.current++;
      const next = this.tasks[this.current];
      try { next.photo = new Photo(await load(next.source.preview)); } catch { /* its tiles bring it along */ }
      if (this.tasks[this.current] !== next) return;
      if (next.photo) { st.show(next.photo); st.defocus.set(0.2); this.photoAir(next.photo); this.aim(); }
      this.beginTask();
      if (next.item || next.failed) await this.settleTask(next);
      return;
    }
    const done = this.tasks.filter((t) => t.item), bad = this.tasks.filter((t) => t.failed);
    this.tasks = [];
    if (bad.length) this.say(bad.length > 1 ? `${bad.length} photos could not be enhanced. ${explain(bad[0].failed!)}` : explain(bad[0].failed!));
    if (done.length === 1 && !bad.length) this.showResult(done[0].item!);
    else if (done.length) { this.item = done[done.length - 1].item; this.toLibrary(); if (!bad.length) this.say(`${done.length} photos enhanced`); }
    else this.backToEditor([task.source]);
  }
  private cancel() {
    const tasks = this.tasks;
    if (!tasks.length) return;
    this.tasks = [];
    const left = tasks.filter((t) => !t.item);
    for (const t of left) if (t.job) void this.bridge.call("cancel", { job: t.job }).catch(() => undefined);
    this.backToEditor((left.length ? left : tasks).map((t) => t.source));
  }
  private backToEditor(sources: SourceImage[]) {
    this.sources = sources;
    this.stage.tiles(1, 1);
    this.stage.defocus.to(0);
    this.zoom = 1;
    this.showEditor();
    this.go("editor");
    void this.askEstimate();
  }
  /** The app was closed and opened again while the engine kept working. */
  private async resume() {
    this.tasks = this.device.jobs.map((j) => ({ source: j.source, job: j.job, item: null, failed: null, photo: null, start: null }));
    this.current = 0;
    const photo = new Photo(await load(this.tasks[0].source.preview));
    this.tasks[0].photo = photo;
    this.stage.show(photo, true);
    this.photoAir(photo);
    this.beginTask();
    this.go("running");
  }

  // ---------------------------------------------------------------- result

  private showResult(item: HistoryItem, fromLibrary = false) {
    const st = this.stage;
    this.item = item;
    this.fromLibrary = fromLibrary;
    this.zoom = 1;
    this.heading(this.ui.resultHead, item.name, `${size(item.sourceWidth, item.sourceHeight)} became ${size(item.width, item.height)}`);
    this.ui.resultHead.append(el("p", {}, `${MODES.find((m) => m.value === item.mode)?.name ?? ""}, ${duration(item.seconds)}`));
    st.defocus.to(0);
    st.split.set(0);
    this.go("result");
    this.sounds.play("lamp");
    // The original slides in from the left, so that the difference explains itself.
    setTimeout(() => { if (this.item === item) { st.split.to(0.5); st.wake(); } }, motion.reduced ? 0 : 420);
  }
  private async save() {
    if (!this.item) return;
    const b = this.ui.save as HTMLButtonElement;
    b.disabled = true;
    try {
      const done = await this.bridge.call("save", { id: this.item.id, format: this.format, quality: this.quality });
      if (done.saved) {
        this.say(`Saved to ${done.where}`);
        this.haptic("land");
        clear(b, icon("check"), "Saved");
        setTimeout(() => clear(b, "Save"), 2200);
      }
    } catch (e) { this.trouble(e); }
    b.disabled = false;
  }
  private async share() {
    if (this.item) try { await this.bridge.call("share", { id: this.item.id, format: this.format, quality: this.quality }); } catch (e) { this.trouble(e); }
  }
  private remove() {
    const item = this.item, index = this.history.findIndex((h) => h.id === item?.id);
    if (!item || index < 0) return;
    this.history.splice(index, 1);
    this.showLibrary();
    void this.bridge.call("deleteHistory", { id: item.id }).catch(() => undefined);
    this.item = null;
    this.stage.comparing = false;
    this.stage.defocus.to(1);
    this.stage.frame.to({ alpha: 0 });
    this.go("library");
    this.backdrop();
    this.say("Photo deleted", { action: ["Undo", async () => {
      try {
        const back = await this.bridge.call("restoreHistory", { id: item.id });
        this.history.splice(Math.min(index, this.history.length), 0, back);
        this.showLibrary();
      } catch (e) { this.trouble(e); }
    }] });
  }
  private home() {
    const st = this.stage;
    this.sources.forEach((s) => this.drop(s));
    this.sources = [];
    this.item = null;
    this.estimateTurn++;
    st.frame.to({ alpha: 1 });
    if (this.place === "library") { st.scenery.set(1); st.defocus.set(0); st.frame.set({ alpha: 0 }); st.move({ x: innerWidth * 0.2, y: innerHeight * 0.24, w: innerWidth * 0.6, h: innerHeight * 0.5 }, 30, true); st.frame.to({ alpha: 1 }); }
    this.zoom = 1;
    st.crop.to({ k: 1, x: 0, y: 0 });
    this.go("home");
    this.backdrop();
  }
  /** The landscape is the air of the start screen and of the library. */
  private backdrop() { if (this.view && this.air.lastElementChild !== this.view.soft) this.breathe(this.view.soft); }

  // ---------------------------------------------------------------- looking closer

  private applyZoom(now = false) {
    const st = this.stage, photo = st.photo!, room = this.room(), base = fit(room, photo.aspect), z = this.place === "result" ? this.zoom : 1;
    const w = Math.min(room.w, base.w * z), h = Math.min(room.h, base.h * z), r = { x: room.x + (room.w - w) / 2, y: room.y + (room.h - h) / 2, w, h };
    st.move(r, clamp(Math.min(base.w, base.h) * 0.06, 10, 22), now);
    const cover = Math.max(w, h * photo.aspect), k = Math.max(1, (base.w * z) / cover), iw = cover * k, ih = iw / photo.aspect;
    const mx = Math.max(0, (1 - w / iw) / 2), my = Math.max(0, (1 - h / ih) / 2), c = st.crop.all;
    const goal = { k, x: clamp(c.x.target, -mx, mx), y: clamp(c.y.target, -my, my) };
    if (now) st.crop.set(goal); else st.crop.to(goal);
    st.wake();
    if (this.place === "result") this.wantPatch();
  }
  private zoomAt(x: number, y: number, factor: number) {
    const st = this.stage, photo = st.photo;
    if (!photo || !this.item) return;
    const most = Math.max(4, (this.item.width / fit(this.room(), photo.aspect).w) * 2), next = clamp(this.zoom * factor, 1, most);
    if (next === this.zoom) return;
    const before = st.image(st.goal(), photo.aspect, false), u = (x - before.x) / before.w, v = (y - before.y) / before.h;
    this.zoom = next;
    this.applyZoom();
    const after = st.image(st.goal(), photo.aspect, false), c = st.crop.all;
    c.x.to(c.x.target + (x - (after.x + u * after.w)) / after.w);
    c.y.to(c.y.target + (y - (after.y + v * after.h)) / after.h);
    this.applyZoom();
  }
  private pan(dx: number, dy: number) {
    const st = this.stage, i = st.image(st.goal(), st.photo!.aspect, false), c = st.crop.all;
    c.x.to(c.x.target + dx / i.w);
    c.y.to(c.y.target + dy / i.h);
    this.applyZoom();
  }
  /** Real pixels of the file for the part that is in view, as soon as the preview is not fine enough. */
  private wantPatch() {
    clearTimeout(this.patchTimer);
    this.patchTimer = window.setTimeout(async () => {
      const st = this.stage, item = this.item, photo = st.photo;
      if (this.place !== "result" || !item || !photo?.after) return;
      const f = st.goal(), i = st.image(f, photo.aspect, false), area = { x: clamp((f.x - i.x) / i.w, 0, 1), y: clamp((f.y - i.y) / i.h, 0, 1), w: Math.min(1, f.w / i.w), h: Math.min(1, f.h / i.h) };
      const pixels = Math.max(f.w, f.h) * Math.min(devicePixelRatio, 2);
      if (photo.after.width >= item.width || pixels < Math.max(area.w * photo.after.width, area.h * photo.after.height) * 1.1) { this.setPatch(null); return; }
      const turn = ++this.patchTurn;
      try {
        const [before, after] = await Promise.all((["before", "after"] as const).map(async (which) => load((await this.bridge.call("region", { id: item.id, which, ...area, size: Math.min(2048, Math.ceil(pixels)) })).url)));
        if (turn === this.patchTurn && this.item === item) this.setPatch({ before, after, area });
        else { before.close(); after.close(); }
      } catch { /* the preview stays */ }
    }, 280);
  }
  private setPatch(patch: Stage["patch"]) {
    const old = this.stage.patch;
    this.stage.patch = patch;
    old?.before.close();
    old?.after.close();
    this.stage.wake();
  }

  // ---------------------------------------------------------------- library

  private showLibrary() {
    const u = this.ui, n = this.history.length, have = new Map(([...u.prints.children] as HTMLElement[]).map((c) => [c.dataset.id, c]));
    u.count.textContent = n ? (n === 1 ? "1 enhanced photo" : `${n} enhanced photos`) : "Photos you enhance are kept here.";
    clear(u.prints, ...this.history.map((h) => have.get(h.id) ?? this.print(h)));
  }
  private print(item: HistoryItem) {
    const picture = el("img", { src: item.thumb, alt: "", loading: "lazy", decoding: "async", class: "soft", onload: () => picture.classList.remove("soft") });
    const node = el("button", { class: "print", style: `--a:${(item.width / item.height).toFixed(4)}`, "data-id": item.id, "aria-label": `Open ${item.name}`, onclick: () => void this.open(item, node) },
      el("div", {}, picture), el("b", {}, item.name), el("small", {}, date(item.created)));
    return node;
  }
  private async open(item: HistoryItem, node: HTMLElement) {
    const st = this.stage;
    let small: ImageBitmap;
    try { small = await load(item.thumb); } catch { this.say(explain("gone")); return; }
    const r = node.querySelector("div")!.getBoundingClientRect(), photo = new Photo(small);
    photo.after = small;
    st.show(photo, true);
    st.scenery.set(0);
    st.defocus.set(0);
    st.crop.set({ k: 1, x: 0, y: 0 });
    st.frame.set({ x: r.x, y: r.y, w: r.width, h: r.height, r: 14, alpha: 1 });
    node.classList.add("away");
    this.sounds.play("clip");
    this.haptic("tick");
    this.showResult(item, true);
    this.photoAir(photo);
    setTimeout(() => node.classList.remove("away"), 700);
    try {
      const [before, after] = await Promise.all([load(item.before), load(item.after)]);
      if (st.photo === photo) { photo.before = before; photo.after = after; st.wake(); this.wantPatch(); } else { before.close(); after.close(); }
    } catch { this.say(explain("gone")); }
  }
  /** The picture flies to its place among the others. */
  private toLibrary() {
    const st = this.stage, id = this.item?.id;
    this.sources.forEach((s) => this.drop(s));
    this.sources = [];
    this.item = null;
    this.estimateTurn++;
    const node = id ? (this.ui.prints.querySelector(`[data-id="${CSS.escape(id)}"]`) as HTMLElement | null) : null;
    this.zoom = 1;
    st.split.to(0);
    const comparing = st.comparing;
    this.go("library");
    this.backdrop();
    if (!node) { st.frame.to({ alpha: 0 }); st.wake(); return; }
    st.comparing = comparing;
    node.scrollIntoView({ block: "nearest" });
    // The library itself still moves a little, so its resting place is measured, not its present one.
    const box = node.querySelector("div") as HTMLElement, shelf = this.ui.shelf;
    let x = box.offsetLeft, y = box.offsetTop;
    for (let p = box.offsetParent as HTMLElement | null; p && p !== shelf; p = p.offsetParent as HTMLElement | null) { x += p.offsetLeft; y += p.offsetTop; }
    node.classList.add("away");
    st.crop.to({ k: 1, x: 0, y: 0 });
    st.move({ x, y: y - shelf.scrollTop, w: box.offsetWidth, h: box.offsetHeight }, 14);
    setTimeout(() => { node.classList.remove("away"); if (this.place === "library") { st.comparing = false; st.frame.set({ alpha: 0 }); st.wake(); } }, motion.reduced ? 250 : 720);
  }

  // ---------------------------------------------------------------- camera

  private async openCamera() {
    if (this.tasks.length) return;
    const st = this.stage;
    this.cameraOpen = true;
    (this.ui.shoot as HTMLButtonElement).disabled = true;
    st.show(null, true);
    st.live.set(0);
    this.go("camera");
    if (this.device.nativeCamera) { st.scenery.set(0); document.body.classList.add("hole"); this.root.classList.add("hole"); st.hole = true; }
    st.defocus.set(1);
    await this.startCamera(false);
  }
  private async startCamera(next: boolean) {
    const st = this.stage, u = this.ui;
    try {
      const state = this.device.nativeCamera ? await this.bridge.call("openCamera", { front: this.front }) : await this.webcam.open(next);
      if (!this.cameraOpen) { this.stopCamera(); return; }
      this.cameraAspect = state.width / state.height;
      st.mirrored = state.mirrored;
      st.video = this.device.nativeCamera ? null : this.webcam.video;
      u.turn.hidden = !state.canSwitch;
      u.flash.hidden = !state.hasFlash;
      this.aim();
      if (this.device.nativeCamera) await wait(260);
      (u.shoot as HTMLButtonElement).disabled = false;
      st.live.to(1);
      st.defocus.to(0);
      st.wake();
    } catch (error) { this.closeCamera(); this.trouble(error); }
  }
  private stopCamera() {
    const st = this.stage;
    st.live.set(0);
    st.video = null;
    st.hole = false;
    document.body.classList.remove("hole");
    this.root.classList.remove("hole");
    if (this.device.nativeCamera) void this.bridge.call("closeCamera", {}).catch(() => undefined);
    else this.webcam.close();
    st.wake();
  }
  private closeCamera() {
    this.cameraOpen = false;
    this.stopCamera();
    this.home();
  }
  private async switchCamera() {
    const st = this.stage;
    this.tick();
    st.defocus.to(1);
    if (this.device.nativeCamera) st.live.to(0);
    st.wake();
    await wait(380);
    this.front = !this.front;
    await this.startCamera(true);
  }
  private async capture() {
    if (this.capturing || !this.cameraOpen) return;
    this.capturing = true;
    const b = this.ui.shoot as HTMLButtonElement, st = this.stage;
    b.disabled = true;
    try {
      this.haptic("shutter");
      this.sounds.play("shutter");
      const photo = this.device.nativeCamera ? this.bridge.call("capture", { flash: this.flash }) : this.webcam.capture(this.flash).then((p) => this.bridge.upload(p));
      if (!motion.reduced) this.ui.flashing.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 380, easing: "ease-out" });
      const source = await photo;
      this.cameraOpen = false;
      this.stopCamera();
      st.frame.set({ alpha: 1 });
      await this.receive({ images: [source], problems: [] }, true);
    } catch (error) { b.disabled = false; this.trouble(error); } finally { this.capturing = false; }
  }
  private layCamera(f: Rect) {
    const u = this.ui, put = (n: HTMLElement, x: number, y: number, s: number) => { n.style.left = `${x - s / 2}px`; n.style.top = `${y - s / 2}px`; }, s = this.device.safeArea;
    if (this.wide) { const x = innerWidth - s.right - 78, y = f.y + f.h / 2; put(u.shoot, x, y, 84); put(u.turn, x, y - 104, 48); put(u.flash, x, y + 104, 48); }
    else { const y = Math.min(innerHeight - s.bottom - 68, f.y + f.h + 78), x = innerWidth / 2; put(u.shoot, x, y, 84); put(u.turn, x + 118, y, 48); put(u.flash, x - 118, y, 48); }
  }
  private lastHole = "";
  private reportCamera(f: Rect) {
    const r = { x: Math.floor(f.x), y: Math.floor(f.y), w: Math.ceil(f.w), h: Math.ceil(f.h) }, key = Object.values(r).join();
    if (key !== this.lastHole) { this.lastHole = key; void this.bridge.call("cameraFrame", { ...r, view: innerWidth, radius: 28 }).catch(() => undefined); }
  }

  // ---------------------------------------------------------------- input

  back() {
    if (this.ui.menu.classList.contains("here")) { this.menu(false); return; }
    switch (this.place) {
      case "camera": this.closeCamera(); break;
      case "running": void this.bridge.call("leave", {}).catch(() => undefined); break;     // work goes on in the background
      case "result": if (this.fromLibrary) this.toLibrary(); else this.home(); break;
      case "editor": case "library": this.home(); break;
      default: void this.bridge.call("leave", {}).catch(() => undefined);
    }
  }
  private keyboard() {
    addEventListener("keydown", (e) => {
      const open = this.ui.menu.classList.contains("here"), middle = [this.stage.goal()].map((f) => [f.x + f.w / 2, f.y + f.h / 2] as const)[0];
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && this.place !== "running" && this.place !== "camera") { e.preventDefault(); void this.paste(); }
      else if (e.key === "Escape" && (open || (this.place !== "home" && this.place !== "running"))) this.back();
      else if (this.place === "result" && ["+", "=", "-"].includes(e.key)) this.zoomAt(...middle, e.key === "-" ? 0.7 : 1.4);
      else if (this.place === "result" && (e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.target as HTMLElement).getAttribute("role") !== "radio" && (e.target as HTMLElement).tagName !== "INPUT") {
        this.stage.split.to(clamp(this.stage.split.target + (e.key === "ArrowLeft" ? -0.08 : 0.08), 0, 1));
        this.stage.wake();
      } else if (e.key === " " && this.place === "camera" && e.target === document.body) void this.capture();
    });
    let dragging = false;
    const over = (on: boolean) => {
      if (on === dragging) return;
      dragging = on;
      if (this.place !== "home") return;
      // The part that is in focus opens up for the photo.
      const r = this.room(), k = on ? 16 : 0;
      this.stage.move({ x: r.x - k, y: r.y - k, w: r.w + k * 2, h: r.h + k * 2 }, 30 + k);
    };
    addEventListener("dragover", (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; over(true); });
    addEventListener("dragleave", (e) => { if (!e.relatedTarget) over(false); });
    addEventListener("drop", (e) => {
      e.preventDefault();
      over(false);
      const files = e.dataTransfer?.files;
      if (!files?.length || !this.bridge.canDrop || this.place === "camera") return;
      this.bridge.drop(files).then((p) => this.receive(p)).catch((x) => this.trouble(x));
    });
    addEventListener("contextmenu", (e) => e.preventDefault());
  }
  /** Comparing and looking closer, with mouse and fingers. */
  private pointer() {
    const st = this.stage, c = st.canvas, d = this.ui.divider, points = new Map<number, { x: number; y: number }>();
    const slide = (x: number) => { const f = st.rect(); st.split.set(clamp((x - f.x) / f.w, 0, 1)); st.wake(); };
    let pinch = 0, tapped = 0, start = { x: 0, y: 0, time: 0 }, line = false;
    d.addEventListener("pointerdown", (e) => { e.preventDefault(); d.setPointerCapture(e.pointerId); line = true; });
    d.addEventListener("pointermove", (e) => { if (line) slide(e.clientX); });
    for (const end of ["pointerup", "pointercancel"] as const) d.addEventListener(end, () => (line = false));

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (points.size === 2) { const [a, b] = [...points.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
      else start = { x: e.clientX, y: e.clientY, time: e.timeStamp };
    });
    c.addEventListener("pointermove", (e) => {
      const p = points.get(e.pointerId);
      if (!p || this.place !== "result") return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (points.size === 2) {
        const [a, b] = [...points.values()], now = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.zoom > 1) this.pan(dx / 2, dy / 2);
        if (pinch) this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, now / pinch);
        pinch = now;
      } else if (points.size === 1 && !pinch) {
        if (this.zoom > 1.01) this.pan(dx, dy);
        else if (Math.abs(e.clientX - start.x) > 5) slide(e.clientX);
      }
    });
    const up = (e: PointerEvent) => {
      if (!points.delete(e.pointerId)) return;
      const tap = !pinch && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 8 && e.timeStamp - start.time < 300;
      if (!points.size) pinch = 0;
      if (tap) {
        if (e.timeStamp - tapped < 320) { if (this.zoom > 1.05) this.zoomAt(e.clientX, e.clientY, 1 / this.zoom); else this.zoomAt(e.clientX, e.clientY, 3); tapped = 0; } else tapped = e.timeStamp;
      } else if (this.zoom < 1.06 && this.zoom !== 1) { this.zoom = 1; this.applyZoom(); }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener("wheel", (e) => { if (this.place === "result") this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016)); }, { passive: true });
  }
}
