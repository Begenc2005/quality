// Opens the real interface in Chromium with a mock host, walks through every place
// at desktop and phone size and saves screenshots:  node tests/screens.mjs [filter]
import { chromium } from "playwright-core";
import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "./server.mjs";

const out = fileURLToPath(new URL("../test-output/", import.meta.url));
await mkdir(out, { recursive: true });
const mock = await readFile(new URL("./mock-host.js", import.meta.url), "utf8");
const executablePath = process.env.CHROME_PATH ?? ["/opt/pw-browsers/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const only = process.argv[2];
const site = await serve();
const browser = await chromium.launch({ executablePath, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });

const sizes = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, options: { platform: "windows" } },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, options: { platform: "android" } },
};
let failures = 0;

async function open(size, options = {}) {
  const { options: base, ...device } = sizes[size];
  const context = await browser.newContext({ ...device, permissions: ["camera"] });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript({ content: `/* Without a graphics processor the app draws at half resolution. This makes the pictures sharp again. */
Object.defineProperty(window, "devicePixelRatio", { get: () => 2 });
window.mockOptions = ${JSON.stringify({ preferences: { look: "darkroom" }, ...base, ...options })};\n${mock}` });
  await page.goto(site.url);
  await page.waitForSelector(".place.here");
  await page.waitForTimeout(1200);
  return { page, context, errors };
}
async function scene(size, name, options, steps) {
  if (only && !`${size}-${name}`.includes(only)) return;
  const { page, context, errors } = await open(size, options);
  const shot = async (label = name) => { await page.screenshot({ path: `${out}${size}-${label}.png` }); console.log(`${size}-${label}`); };
  try { await steps(page, shot); } catch (e) { errors.push(String(e.message).split("\n")[0]); await shot(name + "-failed").catch(() => undefined); }
  if (errors.length) { failures++; console.log(`FAILED ${size}-${name}: ${errors.join(" | ")}`); }
  await context.close();
}
const press = (page, name) => page.getByRole("button", { name, exact: false }).locator("visible=true").first().click();

for (const size of ["desktop", "phone"]) {
  await scene(size, "1-bench", {}, async (page, shot) => { await page.waitForTimeout(1500); await shot(); });
  await scene(size, "1-bench-photo", { large: true }, async (page, shot) => {
    await press(page, "Choose a photo");
    await page.waitForTimeout(500);
    await shot("1-bench-falling");
    await page.waitForTimeout(4000);
    await shot();
  });
  // As on the phone that showed text under the button: several remarks at once.
  if (size === "phone") await scene(size, "1-bench-remarks", { large: true, reduced: true }, async (page, shot) => {
    await press(page, "Choose a photo");
    await page.waitForTimeout(5000);
    await shot();
    const at = await page.evaluate(() => [".advice", ".tape.main", ".round"].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }));
    if (at[0][0] < at[1][1] || at[0][0] < at[2][1] - 14 || at[0][1] > 844) throw new Error("the remarks lie on something else: " + JSON.stringify(at));
  });
  await scene(size, "2-enlarger", {}, async (page, shot) => {
    await press(page, "Camera");
    await page.waitForTimeout(1500);
    await shot("2-enlarger-opening");
    await page.waitForTimeout(3500);
    await shot();
  });
  if (size === "phone") await scene(size, "2-native-camera", { nativeCamera: true }, async (page, shot) => {
    // On Android the picture comes from a native view behind the page: a striped page stands in for it here.
    await page.addStyleTag({ content: "html,html:has(body.hole){background:repeating-linear-gradient(45deg,#7a94a8 0 30px,#9fb5c4 30px 60px)!important}" });
    await press(page, "Camera");
    await page.waitForTimeout(4500);
    await shot();
  });
  await scene(size, "3-tray", { tileDelay: 500, stopAt: 12 }, async (page, shot) => {
    await press(page, "Choose a photo");
    await page.waitForTimeout(3000);
    await press(page, "Develop");
    await page.waitForTimeout(1500);
    await shot("3-tray-carrying");
    await page.waitForTimeout(9000);
    await shot();
  });
  await scene(size, "4-daylight", { tileDelay: 10 }, async (page, shot) => {
    await press(page, "Choose a photo");
    await page.waitForTimeout(3000);
    await press(page, "Develop");
    await page.waitForSelector('section[aria-label="Result"].here', { timeout: 300000 });
    await page.waitForTimeout(300);
    await shot("4-daylight-coming");
    await page.waitForTimeout(6500);
    await shot();
  });
  // A tall photo, several photos in the queue and a message.
  const tall = (id) => ({ id, name: `Yıldızlı gece ${id}.jpg`, width: 480, height: 640, hasAlpha: false, preview: "/fixtures/stars.jpg" });
  await scene(size, "6-tall", { pick: [tall("1"), tall("2"), tall("3")], tileDelay: 400, stopAt: 9, columns: 3, rows: 4 }, async (page, shot) => {
    await press(page, "Choose a photo");
    await page.waitForTimeout(4000);
    await shot("6-tall-bench");
    await press(page, "Develop");
    await page.waitForTimeout(9000);
    await shot("6-tall-tray");
  });
  await scene(size, "7-message", { fail: "no_vulkan", tileDelay: 1, columns: 1, rows: 1 }, async (page, shot) => {
    await press(page, "Choose a photo");
    await page.waitForTimeout(3000);
    await press(page, "Develop");
    await page.waitForSelector(".note.here", { timeout: 120000 });
    await page.waitForTimeout(2500);
    await shot();
  });
  await scene(size, "5-line", {}, async (page, shot) => {
    await press(page, "Drying line");
    await page.waitForTimeout(4500);
    await shot();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(450);
    await shot("5-line-swinging");
  });
}
await browser.close();
site.close();
process.exit(failures ? 1 : 0);
