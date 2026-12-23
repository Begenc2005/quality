// Walks through every screen of the modern look and saves pictures:  node tests/screens-modern.mjs [filter]
import { chromium } from "playwright-core";
import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "./server.mjs";

const out = fileURLToPath(new URL("../test-output/", import.meta.url));
await mkdir(out, { recursive: true });
const mock = await readFile(new URL("./mock-host.js", import.meta.url), "utf8");
const executablePath = process.env.CHROME_PATH ?? ["/opt/pw-browsers/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const only = process.argv[2], site = await serve();
const browser = await chromium.launch({ executablePath, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const sizes = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, options: { platform: "windows" } },
  phone: { viewport: { width: 385, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, options: { platform: "android" } },
  small: { viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, options: { platform: "android" } },
};
let failures = 0;
async function scene(size, theme, name, options, steps) {
  const label = `modern-${size}-${theme}-${name}`;
  if (only && !new RegExp(only).test(label)) return;
  const { options: base, ...device } = sizes[size];
  const context = await browser.newContext({ ...device, colorScheme: theme, permissions: ["camera"] }), page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript({ content: `window.mockOptions = ${JSON.stringify({ ...base, ...options })};\n${mock}` });
  const shot = async (more = "") => { await page.screenshot({ path: `${out}${label}${more}.png` }); console.log(label + more); };
  try {
    await page.goto(site.url);
    await page.waitForSelector(".place.here");
    await page.waitForTimeout(1500);
    await steps(page, shot);
    // Nothing may stick out of the window or lie on something else.
    const bad = await page.evaluate(() => {
      const all = [...document.querySelectorAll(".place.here .panel :is(button, output, p, h2, b), .place.here .hello *, .bar :is(button, b), .running *")].filter((n) => n.offsetParent && !n.closest(".off") && n.getClientRects().length);
      return all.filter((n) => { const r = n.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || n.scrollWidth > n.clientWidth + 2 && getComputedStyle(n).textOverflow !== "ellipsis" && getComputedStyle(n).display !== "inline"); }).map((n) => n.className + " " + n.textContent.slice(0, 40));
    });
    if (bad.length) errors.push("does not fit: " + bad.join(" / "));
  } catch (e) { errors.push(String(e.message).split("\n")[0]); await shot("-failed").catch(() => undefined); }
  if (errors.length) { failures++; console.log(`FAILED ${label}: ${errors.join(" | ")}`); }
  await context.close();
}
const press = (page, name) => page.locator(`.place.here button:visible, .bar button:visible, .menu.here button`).filter({ hasText: name }).or(page.locator(`button[aria-label*="${name}"]:visible`)).first().click();
const tall = (id) => ({ id, name: `Yıldızlı gece ${id}.jpg`, width: 480, height: 640, hasAlpha: false, preview: "/fixtures/stars.jpg" });

for (const size of ["desktop", "phone", "small"]) for (const theme of ["dark", "light"]) {
  if (size === "small" && theme === "light") continue;
  await scene(size, theme, "1-home", {}, async (page, shot) => { await shot(); await press(page, "Appearance"); await page.waitForTimeout(700); await shot("-menu"); });
  await scene(size, theme, "2-photo", { large: true, outputReduced: true }, async (page, shot) => { await press(page, "Choose a photo"); await page.waitForTimeout(1800); await shot(); });
  await scene(size, theme, "3-running", { stopAt: 9, tileDelay: 60 }, async (page, shot) => { await press(page, "Choose a photo"); await page.waitForTimeout(900); await press(page, "Enhance"); await page.waitForTimeout(3600); await shot(); });
  await scene(size, theme, "4-result", { tileDelay: 10 }, async (page, shot) => {
    await press(page, "Choose a photo"); await page.waitForTimeout(600); await press(page, "Enhance");
    await page.waitForSelector('section[aria-label="Result"].here'); await page.waitForTimeout(2200); await press(page, "JPG"); await page.waitForTimeout(900); await shot();
  });
  await scene(size, theme, "5-library", {}, async (page, shot) => { await press(page, "Library"); await page.waitForTimeout(1500); await shot(); });
  await scene(size, theme, "6-tall", { pick: [tall("1"), tall("2")], tileDelay: 100, stopAt: 5, columns: 3, rows: 4 }, async (page, shot) => { await press(page, "Choose a photo"); await page.waitForTimeout(1500); await shot(); await press(page, "Enhance"); await page.waitForTimeout(3000); await shot("-running"); });
  await scene(size, theme, "7-camera", {}, async (page, shot) => { await press(page, "Camera"); await page.waitForTimeout(3000); await shot(); });
  await scene(size, theme, "8-message", { fail: "no_vulkan", tileDelay: 1 }, async (page, shot) => { await press(page, "Choose a photo"); await page.waitForTimeout(600); await press(page, "Enhance"); await page.waitForSelector(".note.here"); await page.waitForTimeout(1200); await shot(); });
}
await browser.close();
site.close();
process.exit(failures ? 1 : 0);
