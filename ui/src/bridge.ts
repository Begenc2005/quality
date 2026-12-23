/**
 * The only door between the interface and the native app. Both apps answer the same
 * calls. Images never pass through here: they travel as files behind local URLs.
 */
export type Mode = "photo" | "illustration" | "fast";
export type Scale = 1 | 2 | 4;
export type Format = "png" | "jpg" | "webp";

export interface SourceImage {
  id: string;
  name: string;
  width: number;
  height: number;
  hasAlpha: boolean;
  preview: string;
}
export interface Estimate {
  seconds: number;
  fullSeconds: number;
  aiWidth: number;
  aiHeight: number;
  outWidth: number;
  outHeight: number;
  aiReduced: boolean;
  outputReduced: boolean;
  onProcessor: boolean;
}
export interface HistoryItem {
  id: string;
  name: string;
  created: number;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  mode: Mode;
  scale: Scale;
  seconds: number;
  hasAlpha: boolean;
  before: string;
  after: string;
  thumb: string;
}
export interface Job { job: string; source: SourceImage; mode: Mode; scale: Scale }
export interface DeviceInfo {
  platform: "windows" | "android";
  version: string;
  gpu: string | null;
  nativeCamera: boolean;
  hasCamera: boolean;
  canShare: boolean;
  canPaste: boolean;
  safeArea: { top: number; right: number; bottom: number; left: number };
  preferences: Record<string, string>;
  jobs: Job[];
}
export interface Problem { name: string; code: string }
export interface Picked { images: SourceImage[]; problems: Problem[] }
export interface CameraState { width: number; height: number; hasFlash: boolean; canSwitch: boolean; mirrored: boolean }

interface Methods {
  deviceInfo: { params: Record<string, never>; result: DeviceInfo };
  pickImage: { params: Record<string, never>; result: Picked };
  pasteImage: { params: Record<string, never>; result: Picked };
  discard: { params: { id: string }; result: null };
  estimate: { params: { id: string; mode: Mode; scale: Scale; limit: number }; result: Estimate };
  enhance: { params: { id: string; mode: Mode; scale: Scale; limit: number }; result: { job: string } };
  cancel: { params: { job: string }; result: null };
  save: { params: { id: string; format: Format; quality: number }; result: { saved: boolean; where: string } };
  share: { params: { id: string; format: Format; quality: number }; result: null };
  region: { params: { id: string; which: "before" | "after"; x: number; y: number; w: number; h: number; size: number }; result: { url: string } };
  listHistory: { params: Record<string, never>; result: { items: HistoryItem[] } };
  deleteHistory: { params: { id: string }; result: null };
  restoreHistory: { params: { id: string }; result: HistoryItem };
  openCamera: { params: { front: boolean }; result: CameraState };
  cameraFrame: { params: { x: number; y: number; w: number; h: number; view?: number; radius?: number }; result: null };
  capture: { params: { flash: boolean }; result: SourceImage };
  closeCamera: { params: Record<string, never>; result: null };
  /** The room is bright or dark now: the system's own bars follow. */
  daylight: { params: { on: boolean; caption?: string; text?: string }; result: null };
  haptic: { params: { kind: "tick" | "land" | "shutter" }; result: null };
  leave: { params: Record<string, never>; result: null };
  setPreference: { params: { key: string; value: string }; result: null };
}
interface Events {
  /** `percent` is the finished share of the tiles, so that it agrees with what the tray shows. */
  progress: { job: string; phase: "preparing" | "developing" | "finishing"; percent: number; done: number; total: number; secondsLeft: number };
  /** One finished tile. Its place is given as fractions of the picture. */
  tile: { job: string; index: number; columns: number; rows: number; x: number; y: number; w: number; h: number; url: string };
  finished: { job: string; item: HistoryItem };
  failed: { job: string; code: string };
  received: Picked;
  receiving: { count: number };
  back: null;
  insets: DeviceInfo["safeArea"];
}

export class HostError extends Error {
  constructor(readonly code: string) { super(code); }
}

interface WebViewHost {
  postMessage(message: string): void;
  postMessageWithAdditionalObjects?(message: string, objects: ArrayLike<File>): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
}
declare global {
  interface Window {
    chrome?: { webview?: WebViewHost };
    SafelightHost?: { postMessage(message: string): void };
    safelightReceive?: (message: unknown) => void;
  }
}

export class Bridge {
  private next = 1;
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private listeners: { [K in keyof Events]?: Array<(data: Events[K]) => void> } = {};
  private windows = window.chrome?.webview;
  private early: { event: keyof Events; data: unknown }[] = [];

  constructor() {
    if (this.windows) this.windows.addEventListener("message", (e) => this.receive(e.data));
    else window.safelightReceive = (message) => this.receive(message);
  }
  get available() { return !!this.windows || !!window.SafelightHost; }

  call<K extends keyof Methods>(method: K, params: Methods[K]["params"]): Promise<Methods[K]["result"]> {
    return this.request((message) => (this.windows ?? window.SafelightHost)!.postMessage(message), method, params);
  }
  /** Files dropped on the window. On Windows the app reads them from their real place on the disk. */
  async drop(list: FileList): Promise<Picked> {
    const files = [...list];                       // the browser empties the list as soon as the event is over
    const picked = await this.request<Picked>((message) => this.windows!.postMessageWithAdditionalObjects!(message, files), "dropImages", {})
      .catch((): Picked => ({ images: [], problems: [] }));   // WebView2 refuses files that exist only in memory
    if (picked.images.length || picked.problems.length) return picked;
    // Pictures dragged out of a browser or a mail have no place on the disk: send their bytes.
    for (const file of files) {
      try { picked.images.push(await this.upload(file, file.name)); }
      catch (e) { picked.problems.push({ name: file.name, code: e instanceof HostError ? e.code : "damaged_file" }); }
    }
    return picked;
  }
  get canDrop() { return !!this.windows?.postMessageWithAdditionalObjects; }

  /** Sends a photo that is no file yet, for example from the webcam, as raw bytes. */
  async upload(photo: Blob, name = ""): Promise<SourceImage> {
    const response = await fetch("/upload", { method: "POST", body: photo, headers: { "X-Name": encodeURIComponent(name) } });
    const answer = await response.json();
    if (answer.error) throw new HostError(answer.error);
    return answer;
  }

  on<K extends keyof Events>(event: K, listener: (data: Events[K]) => void) {
    (this.listeners[event] ??= [] as never).push(listener as never);
    // What arrived before anybody listened, for example a photo that was opened with the app.
    const early = this.early.filter((m) => m.event === event);
    this.early = this.early.filter((m) => m.event !== event);
    for (const m of early) listener(m.data as Events[K]);
  }

  private request<T>(send: (message: string) => void, method: string, params: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve: resolve as never, reject });
      send(JSON.stringify({ id, method, params }));
    });
  }
  private receive(raw: unknown) {
    const message = (typeof raw === "string" ? JSON.parse(raw) : raw) as { id?: number; result?: never; error?: string; event?: keyof Events; data?: never };
    if (message.event) {
      if (!this.listeners[message.event]) { this.early.push({ event: message.event, data: message.data }); return; }
      for (const listener of this.listeners[message.event] ?? []) (listener as (d: never) => void)(message.data as never);
      return;
    }
    const waiting = this.waiting.get(message.id ?? 0);
    if (!waiting) return;
    this.waiting.delete(message.id!);
    if (message.error) waiting.reject(new HostError(message.error));
    else waiting.resolve(message.result as never);
  }
}
