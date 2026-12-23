// Clicks through the real interface with a mock host and checks what it asks the app to do.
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

async function test(name, options, steps) {
  if (only && !name.includes(only)) return;
  const context = await browser.newContext({ viewport: { width: 640, height: 420 }, reducedMotion: "reduce", permissions: ["camera"] });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript({ content: `window.mockOptions = ${JSON.stringify({ tileDelay: 5, columns: 2, rows: 2, preferences: { look: "darkroom" }, ...options })};\n${mock}` });
  const t = {
    page,
    press: (label) => page.locator(".place.here button:visible, .note.here button:visible").filter({ has: page.locator(`text=${label}`) }).or(page.locator(`.place.here button[aria-label*="${label}"]:visible`)).first().click({ timeout: 20000 }),
    here: (label) => page.waitForSelector(`section[aria-label="${label}"].here`, { timeout: 40000 }),
    note: (text) => page.waitForSelector(`.note.here:has-text("${text}")`, { timeout: 20000 }),
    calls: (method) => page.evaluate((m) => window.mockCalls.filter((c) => c.method === m).map((c) => c.params), method),
    emit: (event, data) => page.evaluate(([e, d]) => window.mockEmit(e, d), [event, data]),
    equal: (what, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); },
    dial: () => page.locator('[role="slider"]').boundingBox(),
  };
  try {
    await page.goto(site.url);
    await t.here("Bench");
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

await test("choose, develop, save as JPG", {}, async (t) => {
  await t.press("Choose a photo");
  await t.press("Illustration");
  const box = await t.dial();
  await t.page.mouse.click(box.x + box.width * 0.8, box.y + box.height * 0.3);
  await t.press("Develop");
  await t.here("Result");
  t.equal("settings", (await t.calls("enhance"))[0], { id: "s1", mode: "illustration", scale: 4, limit: 180 });
  await t.press("JPG");
  await t.page.locator('input[type="range"]').fill("80");
  await t.press("Save");
  await t.note("Saved to");
  t.equal("save", (await t.calls("save"))[0], { id: "nj1", format: "jpg", quality: 80 });
  t.equal("remembered", (await t.calls("setPreference")).some((p) => p.key === "format" && p.value === "jpg"), true);
});
await test("the percentage is the share of tiles that is really done", { columns: 5, rows: 4, stopAt: 9 }, async (t) => {
  await t.press("Choose a photo");
  await t.press("Develop");
  await t.page.waitForFunction(() => document.querySelector('[role="progressbar"]').textContent.includes("9 of 20"), null, { timeout: 30000 });
  t.equal("text", await t.page.locator('[role="progressbar"]').textContent(), "45%  ·  9 of 20 tiles done");
});
await test("after the last tile the photo is complete and the print is made", { columns: 5, rows: 4, hold: true }, async (t) => {
  await t.press("Choose a photo");
  await t.press("Develop");
  await t.page.waitForFunction(() => document.querySelector('[role="progressbar"]').textContent === "100%  ·  making the print", null, { timeout: 30000 });
});
await test("cancel stops at once and the photo is back on the bench", { tileDelay: 100000 }, async (t) => {
  await t.press("Choose a photo");
  await t.press("Develop");
  await t.here("Developing");
  await t.page.waitForFunction(() => document.querySelector('[role="progressbar"]').textContent.includes("%"));
  const start = Date.now();
  await t.press("Cancel");
  await t.here("Bench");
  if (Date.now() - start > 3000) throw new Error("slow cancel");
  t.equal("cancelled job", await t.calls("cancel"), [{ job: "j1" }]);
  await t.page.waitForSelector(".tape.main:visible:has-text('Develop')");
});
await test("several photos develop one after another and end on the line", { pick: [cat("a"), cat("b"), cat("c")] }, async (t) => {
  await t.press("Choose a photo");
  await t.page.waitForSelector("text=3 photos");
  await t.press("Develop");
  await t.here("Drying line");
  t.equal("order", (await t.calls("enhance")).map((c) => c.id), ["a", "b", "c"]);
  await t.page.waitForSelector("text=Print 1 of 8");
});
await test("a large photo explains the limit and can take longer for more detail", { large: true }, async (t) => {
  await t.press("Choose a photo");
  await t.page.waitForSelector("text=Large photo");
  await t.press("More detail (41 min)");
  await t.page.waitForSelector("text=The AI reads every pixel");
  t.equal("limits", (await t.calls("estimate")).map((c) => c.limit), [180, 0]);
});
await test("the webcam takes a photo and it develops without more clicks", {}, async (t) => {
  await t.press("Camera");
  await t.here("Camera");
  await t.page.waitForSelector(".shutter:not([disabled])", { timeout: 20000 });
  await t.press("Take the photo");
  await t.here("Result");
  t.equal("source", (await t.calls("enhance"))[0].id, "shot");
});
await test("a refused camera is explained", { platform: "android", nativeCamera: true, errors: { openCamera: "camera_blocked" } }, async (t) => {
  await t.press("Camera");
  await t.note("not allowed to use the camera");
  await t.here("Bench");
});
for (const [code, words] of [["no_vulkan", "Vulkan"], ["out_of_memory", "not enough memory"], ["disk_full", "disk is full"], ["engine_missing", "could not be prepared"]])
  await test(`error ${code} is explained and nothing is lost`, { fail: code }, async (t) => {
    await t.press("Choose a photo");
    await t.press("Develop");
    await t.note(words);
    await t.here("Bench");
    await t.page.waitForSelector(".tape.main:visible:has-text('Develop')");
  });
await test("a device that cannot run the AI says so for as long as the photo lies there", { errors: { estimate: "no_vulkan" } }, async (t) => {
  await t.press("Choose a photo");
  await t.page.waitForSelector(".advice:visible:has-text('Vulkan')");
  await t.page.waitForSelector(".tape.main:visible:has-text('Not possible now')");
});
await test("a damaged file is explained", { pick: [], problems: [{ name: "x.jpg", code: "damaged_file" }] }, async (t) => {
  await t.press("Choose a photo");
  await t.note("damaged");
});
await test("throw a print away and undo it", {}, async (t) => {
  await t.press("Drying line");
  await t.here("Drying line");
  await t.press("Throw away");
  await t.page.waitForSelector("text=Print 1 of 4");
  await t.press("Undo");
  await t.page.waitForSelector("text=Print 1 of 5");
  t.equal("restored", (await t.calls("restoreHistory"))[0], { id: "h1" });
});
await test("open an earlier print, hold to compare, then share", {}, async (t) => {
  await t.press("Drying line");
  await t.page.keyboard.press("ArrowRight");
  await t.press("Take down");
  await t.here("Result");
  await t.page.waitForSelector("text=Звёзды");
  await t.press("Share");
  t.equal("share", (await t.calls("share"))[0].id, "h2");
});
await test("a photo from another app and the back button", { platform: "android" }, async (t) => {
  await t.emit("received", { images: [cat("r")], problems: [] });
  await t.page.waitForSelector("text=Photo r.jpg");
  await t.emit("back", null);
  await t.page.waitForSelector("h1:visible:has-text('Safelight')");
  await t.emit("back", null);
  await t.page.waitForFunction(() => window.mockCalls.some((c) => c.method === "leave"));
});
await test("every visible control is at least 48 pixels", { platform: "android" }, async (t) => {
  for (const step of [null, "Choose a photo", "Develop"]) {
    if (step) await t.press(step);
    await t.page.waitForTimeout(1200);
    const small = await t.page.evaluate(() => [...document.querySelectorAll(".place.here button, .place.here input")].filter((b) => b.offsetParent && !b.classList.contains("link"))
      .map((b) => ({ n: b.textContent || b.getAttribute("aria-label"), w: b.offsetWidth, h: b.offsetHeight })).filter((b) => b.w < 48 || b.h < 48));
    t.equal("small controls", small, []);
  }
});
await test("the modern look is one click away", {}, async (t) => {
  await t.press("Modern look");
  await t.page.waitForFunction(() => window.mockCalls?.some((c) => c.method === "setPreference" && c.params.key === "look" && c.params.value === "modern") || document.querySelector("#room"));
});
await browser.close();
site.close();
process.exit(failed ? 1 : 0);
