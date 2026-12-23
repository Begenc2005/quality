// A stand-in for the native app. It exists only in the tests and is never shipped.
// The tests put it into the page before the interface starts.
(() => {
  const cat = { id: "s1", name: "Kedi fotoğrafı.jpg", width: 451, height: 300, hasAlpha: false, preview: "/fixtures/cat.jpg" };
  const print = (id, name, file, w, h, days) => ({
    id, name, created: Date.UTC(2026, 11, 22 - days, 12), width: w * 2, height: h * 2, sourceWidth: w, sourceHeight: h, mode: "photo", scale: 2, seconds: 84,
    hasAlpha: false, before: `/fixtures/${file}`, after: `/fixtures/${file}`, thumb: `/fixtures/${file}`,
  });
  let history = [
    print("h1", "Morning coffee.jpg", "coffee.jpg", 600, 400, 1), print("h2", "Звёзды над домом.png", "stars.jpg", 480, 640, 2),
    print("h3", "Launch pad.jpg", "rocket.jpg", 640, 427, 4), print("h4", "Balkon kedisi.jpg", "cat.jpg", 451, 300, 6), print("h5", "Second cup.jpg", "coffee.jpg", 600, 400, 9),
  ];
  const options = Object.assign({ platform: "windows", nativeCamera: false, history: true, large: false, slowEstimate: 0, pick: null, tileDelay: 120, columns: 5, rows: 4, stopAt: 1e9 }, window.mockOptions);
  if (!options.history) history = [];
  const calls = (window.mockCalls = []);
  const deleted = new Map();
  let job = 0;
  const send = (message) => window.safelightReceive(JSON.parse(JSON.stringify(message)));
  window.mockEmit = (event, data) => send({ event, data });
  const blobs = {};
  const cut = async (name, x, y, w, h) => {
    blobs[name] ??= await createImageBitmap(await (await fetch(name)).blob());
    const b = blobs[name], c = new OffscreenCanvas(Math.max(1, Math.round(w * b.width)), Math.max(1, Math.round(h * b.height)));
    c.getContext("2d").drawImage(b, x * b.width, y * b.height, w * b.width, h * b.height, 0, 0, c.width, c.height);
    return URL.createObjectURL(await c.convertToBlob());
  };
  const running = new Set();
  let queue = new Promise((r) => setTimeout(r, 0));   // one photo after another, like the real apps
  async function work(id, source) {
    if (!running.has(id)) return;
    const total = options.columns * options.rows;
    window.mockEmit("progress", { job: id, phase: "preparing", percent: 0, done: 0, total: 0, secondsLeft: -1 });
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < total; i++) {
      if (!running.has(id) || i >= options.stopAt) return;
      const c = i % options.columns, r = Math.floor(i / options.columns), x = c / options.columns, y = r / options.rows, w = 1 / options.columns, h = 1 / options.rows;
      window.mockEmit("tile", { job: id, index: i, columns: options.columns, rows: options.rows, x, y, w, h, url: await cut("/fixtures/cat-4x.jpg", x, y, w, h) });
      window.mockEmit("progress", { job: id, phase: "developing", percent: ((i + 1) / total) * 100, done: i + 1, total, secondsLeft: (total - i - 1) * 4 });
      await new Promise((r2) => setTimeout(r2, options.tileDelay));
    }
    window.mockEmit("progress", { job: id, phase: "finishing", percent: 100, done: 0, total: 0, secondsLeft: 1 });
    if (options.hold) return;
    running.delete(id);
    if (options.fail) { window.mockEmit("failed", { job: id, code: options.fail }); return; }
    const item = { ...print("n" + id, source.name, "cat.jpg", 451, 300, 0), after: "/fixtures/cat-4x.jpg", width: 1804, height: 1200, thumb: "/fixtures/cat.jpg" };
    history.unshift(item);
    window.mockEmit("finished", { job: id, item });
  }
  let kept = {};
  window.mockKeep = (k) => { kept = k; };
  const answers = {
    setPreference: ({ key, value }) => { kept[key] = value; return null; },
    deviceInfo: () => ({
      platform: options.platform, version: "1.0.0", gpu: options.platform === "android" ? "Adreno (TM) 740" : "AMD Radeon(TM) Vega 8 Graphics", nativeCamera: options.nativeCamera, hasCamera: true,
      canShare: true, canPaste: options.platform === "windows", safeArea: options.platform === "android" ? { top: 40, right: 0, bottom: 24, left: 0 } : { top: 0, right: 0, bottom: 0, left: 0 },
      preferences: { ...options.preferences, ...kept }, jobs: [],
    }),
    pickImage: () => ({ images: options.pick ?? [options.large ? { ...cat, width: 4032, height: 2682 } : cat], problems: options.problems ?? [] }),
    pasteImage: () => ({ images: [cat], problems: [] }),
    estimate: async ({ scale, limit }) => {
      await new Promise((r) => setTimeout(r, options.slowEstimate));
      const w = options.large ? 4032 : 451, h = options.large ? 2682 : 300, less = options.large && limit > 0;
      return { seconds: less ? 176 : options.large ? 2460 : 42, fullSeconds: options.large ? 2460 : 42, aiWidth: less ? 1250 : w, aiHeight: less ? 831 : h, outWidth: options.reduced ? Math.min(w * scale, 8021) : w * scale, outHeight: options.reduced ? Math.min(h * scale, 5335) : h * scale, aiReduced: less, outputReduced: !!options.reduced && scale > 1, onProcessor: false };
    },
    enhance: ({ id }) => { const name = "j" + ++job; running.add(name); queue = queue.then(() => work(name, (options.pick ?? [cat]).find((s) => s.id === id) ?? cat)); return { job: name }; },
    cancel: ({ job: id }) => { running.delete(id); return null; },
    save: () => ({ saved: true, where: "Pictures\\Kedi fotoğrafı (Safelight).png" }),
    region: async ({ id, which, x, y, w, h }) => { const i = history.find((k) => k.id === id); return { url: await cut(which === "before" ? i.before : i.after, x, y, w, h) }; },
    listHistory: () => ({ items: history }),
    deleteHistory: ({ id }) => { deleted.set(id, history.find((h) => h.id === id)); history = history.filter((h) => h.id !== id); return null; },
    restoreHistory: ({ id }) => deleted.get(id),
    openCamera: () => ({ width: 3000, height: 4000, hasFlash: true, canSwitch: true, mirrored: false }),
    capture: () => ({ ...cat, id: "shot" }),
  };
  window.SafelightHost = {
    async postMessage(text) {
      const { id, method, params } = JSON.parse(text);
      calls.push({ method, params });
      try {
        if (options.errors?.[method]) throw new Error(options.errors[method]);
        const result = answers[method] ? await answers[method](params) : null;
        send({ id, result });
      } catch (e) { send({ id, error: e.message }); }
    },
  };
})();
