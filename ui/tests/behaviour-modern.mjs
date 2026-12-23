// Clicks through the modern look with a mock host and checks what it asks the app to do.
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { serve } from "./server.mjs";

const mock = await readFile(new URL("./mock-host.js", import.meta.url), "utf8");
const executablePath = process.env.CHROME_PATH ?? ["/opt/pw-browsers/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const site = await serve();
const browser = await chromium.launch({ executablePath, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const cat = (id) => ({ id, name: `Photo ${id}.jpg`, width: 451, height: 300, hasAlpha: false, preview: "/fixtures/cat.jpg" });
const only = process.argv[2];
let failed = 0;

async function test(name, options, steps, viewport = { width: 1000, height: 700 }) {
  if (only && !name.includes(only)) return;
  const context = await browser.newContext({ viewport, reducedMotion: "reduce", permissions: ["camera"] }), page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  // The preferences live on the device, so they survive a reload of the page.
  await page.addInitScript({ content: `window.mockOptions = ${JSON.stringify({ tileDelay: 5, columns: 2, rows: 2, ...options })};\n${mock}
    { const kept = JSON.parse(sessionStorage.getItem("kept") ?? "{}"); window.mockKeep(kept); window.addEventListener("pagehide", () => sessionStorage.setItem("kept", JSON.stringify(kept))); }` });
  const t = {
    page,
    press: (label) => page.locator(".place.here button:visible, .bar .swap:not(.off) button:visible, .menu.here button, .note.here button").filter({ hasText: label }).or(page.locator(`:is(.place.here, .bar) button[aria-label*="${label}"]:visible`)).first().click({ timeout: 20000 }),
    here: (label) => page.waitForSelector(`section[aria-label="${label}"].here`, { timeout: 40000 }),
    enhance: async () => { await t.here("Photo"); await page.locator(".place.here .sheet .main:visible").click({ timeout: 20000 }); },
    note: (text) => page.waitForSelector(`.note.here:has-text("${text}")`, { timeout: 20000 }),
    calls: (method) => page.evaluate((m) => window.mockCalls.filter((c) => c.method === m).map((c) => c.params), method),
    emit: (event, data) => page.evaluate(([e, d]) => window.mockEmit(e, d), [event, data]),
    equal: (what, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); },
    shows: (text) => page.waitForSelector(`.place.here:has-text("${text}"), .bar:has-text("${text}")`, { timeout: 20000 }),
  };
  try {
    await page.goto(site.url);
    await t.here("Start");
    await page.waitForFunction(() => window.mockCalls.some((c) => c.method === "listHistory"));
    await steps(t);
    if (errors.length) throw new Error("page errors: " + errors.join(" | "));
    console.log(`ok      ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAILED  ${name}: ${String(e.message).split("\n")[0]}\n        page: ${(await page.locator(".place.here").innerText().catch(() => "?")).replace(/\n/g, " / ").slice(0, 200)}`);
  }
  await context.close();
}

await test("choose, enhance, save as JPG", {}, async (t) => {
  await t.press("Choose a photo");
  await t.here("Photo");
  await t.press("Illustration");
  await t.press("4×");
  await t.enhance();
  await t.here("Result");
  t.equal("settings", (await t.calls("enhance"))[0], { id: "s1", mode: "illustration", scale: 4, limit: 180 });
  await t.press("JPG");
  await t.page.locator('input[type="range"]').fill("80");
  await t.press("Save");
  await t.note("Saved to");
  t.equal("save", (await t.calls("save"))[0], { id: "nj1", format: "jpg", quality: 80 });
  for (const [key, value] of [["mode", "illustration"], ["scale", "4"], ["format", "jpg"]]) t.equal("remembered " + key, (await t.calls("setPreference")).some((p) => p.key === key && p.value === value), true);
});
await test("percentage, text and picture show the same share", { columns: 5, rows: 4, stopAt: 9, pick: [cat("s1")] }, async (t) => {
  await t.press("Choose a photo");
  await t.enhance();
  await t.page.waitForFunction(() => document.querySelector(".running").textContent.includes("9 of 20 tiles done"), null, { timeout: 30000 });
  t.equal("text", await t.page.locator(".percent").textContent(), "45%");
  t.equal("bar", await t.page.locator('[role="progressbar"]').getAttribute("aria-valuenow"), "45");
  // The share of the picture that is sharp, measured on the canvas itself against a fully soft and a fully finished one.
  await t.page.waitForTimeout(2500);
  const strong = await t.page.evaluate(() => {
    const c = document.getElementById("stage"), g = c.getContext("2d"), r = c.width / innerWidth, b = document.querySelector(".brackets").getBoundingClientRect();
    // The brackets lie on the tenth tile: from that the grid of 5 x 4 follows.
    const w = (b.width + 6) * r, h = (b.height + 6) * r, x0 = (b.left - 3) * r - 4 * w, y0 = (b.top - 3) * r - h;
    return Array.from({ length: 20 }, (_, i) => {
      const d = g.getImageData(x0 + (i % 5) * w + w * 0.2, y0 + Math.floor(i / 5) * h + h * 0.2, w * 0.6, h * 0.6), n = d.width;
      let sum = 0;
      for (let p = 0; p < d.data.length - n * 4 - 4; p += 4) sum += Math.abs(d.data[p] - d.data[p + 4]) + Math.abs(d.data[p] - d.data[p + n * 4]);
      return sum / (n * d.height);
    });
  });
  const mean = (a) => a.reduce((x, y) => x + y) / a.length;
  if (mean(strong.slice(0, 9)) < 4 * mean(strong.slice(9)) || Math.max(...strong.slice(9)) > 2.5) throw new Error(`finished tiles must be sharper than the others: ${strong.map((v) => v.toFixed(1))}`);
});
await test("cancel stops at once and the photo is back", { tileDelay: 100000 }, async (t) => {
  await t.press("Choose a photo");
  await t.enhance();
  await t.here("Enhancing");
  await t.page.waitForFunction(() => window.mockCalls.some((c) => c.method === "enhance"));
  await t.press("Cancel");
  await t.here("Photo");
  t.equal("cancelled job", await t.calls("cancel"), [{ job: "j1" }]);
  await t.enhance();
  await t.here("Enhancing");
});
await test("several photos are enhanced one after another and end in the library", { pick: [cat("a"), cat("b"), cat("c")] }, async (t) => {
  await t.press("Choose a photo");
  await t.shows("3 photos");
  await t.enhance();
  await t.here("Library");
  t.equal("order", (await t.calls("enhance")).map((c) => c.id), ["a", "b", "c"]);
  await t.shows("8 enhanced photos");
  await t.note("3 photos enhanced");
});
await test("a large photo explains itself and can take longer for more detail", { large: true, reduced: true }, async (t) => {
  await t.press("Choose a photo");
  await t.shows("Large photo");
  await t.shows("is the largest result this device can hold");
  await t.press("More detail (41 min)");
  await t.shows("The AI reads every pixel");
  t.equal("limits", (await t.calls("estimate")).map((c) => c.limit), [180, 0]);
  await t.press("4×");
  await t.shows("2× larger, 8021");                     // not "4×", because the device cannot hold that
});
await test("the webcam takes a photo and it is enhanced without more clicks", {}, async (t) => {
  await t.press("Camera");
  await t.here("Camera");
  await t.page.waitForSelector(".shoot:not([disabled])", { timeout: 20000 });
  await t.press("Take the photo");
  await t.here("Result");
  t.equal("source", (await t.calls("enhance"))[0].id, "shot");
});
await test("the native camera gets a hole in the page, exactly where the frame is", { platform: "android", nativeCamera: true }, async (t) => {
  await t.press("Camera");
  await t.page.waitForSelector(".shoot:not([disabled])", { timeout: 20000 });
  await t.page.waitForTimeout(1500);
  const f = (await t.calls("cameraFrame")).at(-1);
  const alpha = await t.page.evaluate((f) => { const c = document.getElementById("stage"), g = c.getContext("2d"), r = c.width / innerWidth, a = (x, y) => g.getImageData(Math.round(x * r), Math.round(y * r), 1, 1).data[3]; return [a(f.x + f.w / 2, f.y + f.h / 2), a(f.x - 6, f.y + f.h / 2), a(f.x + f.w / 2, f.y + f.h + 6), getComputedStyle(document.body).backgroundColor]; }, f);
  t.equal("see-through only inside", alpha, [0, 255, 255, "rgba(0, 0, 0, 0)"]);
  await t.press("Back");
  await t.here("Start");
  t.equal("closed", (await t.calls("closeCamera")).length > 0, true);
}, { width: 385, height: 860 });
await test("a refused camera is explained", { platform: "android", nativeCamera: true, errors: { openCamera: "camera_blocked" } }, async (t) => {
  await t.press("Camera");
  await t.note("not allowed to use the camera");
  await t.here("Start");
});
for (const [code, words] of [["no_vulkan", "Vulkan"], ["out_of_memory", "not enough memory"], ["disk_full", "disk is full"], ["engine_missing", "could not be prepared"]])
  await test(`error ${code} is explained and nothing is lost`, { fail: code }, async (t) => {
    await t.press("Choose a photo");
    await t.enhance();
    await t.note(words);
    await t.here("Photo");
  });
await test("a device that cannot run the AI says so", { errors: { estimate: "no_vulkan" } }, async (t) => {
  await t.press("Choose a photo");
  await t.shows("Vulkan");
  await t.shows("not possible now");
});
await test("a damaged file is explained", { pick: [], problems: [{ name: "x.jpg", code: "damaged_file" }] }, async (t) => { await t.press("Choose a photo"); await t.note("damaged"); await t.here("Start"); });
await test("open from the library, compare, zoom, share, delete, undo", {}, async (t) => {
  await t.press("Library");
  await t.shows("5 enhanced photos");
  await t.press("Open Звёзды");
  await t.here("Result");
  await t.page.waitForFunction(() => document.querySelector(".divider").getAttribute("aria-valuenow") === "50");
  const b = await t.page.locator(".divider").boundingBox();
  await t.page.mouse.move(b.x + 24, b.y + b.height / 2);
  await t.page.mouse.down();
  await t.page.mouse.move(b.x + 24 + 90, b.y + b.height / 2, { steps: 4 });
  await t.page.mouse.up();
  const share = Number(await t.page.locator(".divider").getAttribute("aria-valuenow"));
  if (share < 60 || share > 90) throw new Error("the divider did not follow: " + share);
  await t.page.mouse.move(b.x - 60, b.y + b.height / 2);
  for (let i = 0; i < 6; i++) await t.page.mouse.wheel(0, -400);
  await t.page.waitForFunction(() => window.mockCalls.some((c) => c.method === "region"), null, { timeout: 8000 });
  await t.press("Share");
  t.equal("share", (await t.calls("share"))[0].id, "h2");
  await t.press("Delete");
  await t.here("Library");
  await t.shows("4 enhanced photos");
  await t.press("Undo");
  await t.shows("5 enhanced photos");
  t.equal("restored", (await t.calls("restoreHistory"))[0], { id: "h2" });
});
await test("a photo from another app and the back button", { platform: "android" }, async (t) => {
  await t.emit("received", { images: [cat("r")], problems: [] });
  await t.shows("Photo r.jpg");
  await t.emit("back", null);
  await t.here("Start");
  await t.emit("back", null);
  await t.page.waitForFunction(() => window.mockCalls.some((c) => c.method === "leave"));
});
await test("light, dark and the darkroom, and back again", {}, async (t) => {
  const theme = () => t.page.evaluate(() => document.documentElement.dataset.theme);
  await t.press("Appearance");
  await t.press("Dark");
  t.equal("dark", await theme(), "dark");
  await t.press("Light");
  t.equal("light", await theme(), "light");
  t.equal("window follows", (await t.calls("daylight")).at(-1).on, true);
  await t.press("Darkroom");
  await t.page.waitForSelector('section[aria-label="Bench"].here', { timeout: 30000 });
  await t.page.locator(".place.here button:has-text('Modern look')").click();
  await t.here("Start");
  t.equal("the theme was kept", await theme(), "light");
});
await test("no licences page in the interface", {}, async (t) => { await t.press("Appearance"); t.equal("text", /licen[cs]e/i.test(await t.page.evaluate(() => document.body.innerText)), false); });
for (const viewport of [{ width: 360, height: 640 }, { width: 385, height: 860 }, { width: 860, height: 385 }, { width: 1008, height: 681 }, { width: 1366, height: 640 }])
  await test(`everything fits and can be touched at ${viewport.width} x ${viewport.height}`, { platform: "android", large: true, reduced: true }, async (t) => {
    for (const step of [null, "Choose a photo", "Enhance"]) {
      if (step === "Enhance") await t.enhance(); else if (step) await t.press(step);
      if (step === "Enhance") { await t.here("Result"); await t.press("JPG"); }
      await t.page.waitForTimeout(900);
      const bad = await t.page.evaluate(() => {
        const buttons = [...document.querySelectorAll(".place.here button, .bar button")].filter((b) => b.offsetParent && !b.closest(".off, .remarks") && getComputedStyle(b).visibility === "visible");
        const wrong = [];
        for (const b of buttons) {
          const r = b.getBoundingClientRect(), name = b.textContent || b.getAttribute("aria-label");
          if (r.width < 44 || r.height < 44) wrong.push("small: " + name);
          const body = b.closest(".body");               // options may scroll, but the buttons below them must always be in view
          if (body && body.scrollHeight > body.clientHeight + 1) b.scrollIntoView({ block: "center" });
          else if (r.top < 0 || r.bottom > innerHeight) wrong.push("outside: " + name);
          const q = b.getBoundingClientRect(), top = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2);
          if (top !== b && !b.contains(top) && !b.classList.contains("whole")) wrong.push("covered: " + name);
        }
        return wrong;
      });
      t.equal(`${step ?? "start"}`, bad, []);
    }
  }, viewport);
await browser.close();
site.close();
process.exit(failed ? 1 : 0);
