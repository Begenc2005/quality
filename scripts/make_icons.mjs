// Draws the app icon and writes every size both platforms need:  node scripts/make_icons.mjs
// The motif is the iris of the enlarger with the red light of the darkroom behind it.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const { chromium } = createRequire(root + "ui/package.json")("playwright-core");

const BLADES = 7;
const at = (r, a) => [r * Math.cos(a), r * Math.sin(a)].map((v) => v.toFixed(2)).join(" ");
/** The iris in a circle of radius 100 around 0,0. */
function iris() {
  const step = (2 * Math.PI) / BLADES, start = -Math.PI / 2 + 0.22, inner = 50, outer = 100;
  const corner = (i) => start + i * step;
  const hole = Array.from({ length: BLADES }, (_, i) => at(inner, corner(i))).join(" L ");
  let blades = "";
  for (let i = 0; i < BLADES; i++) {
    // Every blade edge runs on from one side of the opening out to the barrel.
    const a = corner(i), b = corner(i + 1);
    const dx = inner * (Math.cos(b) - Math.cos(a)), dy = inner * (Math.sin(b) - Math.sin(a)), l = Math.hypot(dx, dy);
    const ux = dx / l, uy = dy / l, px = inner * Math.cos(b), py = inner * Math.sin(b);
    const k = px * ux + py * uy, t = -k + Math.sqrt(k * k - (px * px + py * py) + outer * outer);
    blades += `<path d="M ${at(inner, b)} L ${(px + ux * t).toFixed(2)} ${(py + uy * t).toFixed(2)}" stroke="url(#edge)" stroke-width="3.2"/>`;
  }
  return `
    <circle r="100" fill="url(#metal)"/>
    ${blades}
    <path d="M ${hole} Z" fill="url(#light)" stroke="#FFC07E" stroke-width="2.4" stroke-linejoin="round"/>
    <circle r="98.5" fill="none" stroke="#B4572C" stroke-width="3"/>`;
}
const defs = `<defs>
  <radialGradient id="light" gradientUnits="userSpaceOnUse" cx="-9" cy="-13" r="66"><stop offset="0" stop-color="#FFE3B8"/><stop offset=".28" stop-color="#FF9A3C"/><stop offset=".72" stop-color="#E2371F"/><stop offset="1" stop-color="#A81F0E"/></radialGradient>
  <radialGradient id="metal" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="100"><stop offset=".42" stop-color="#7A2A17"/><stop offset=".62" stop-color="#3A1710"/><stop offset="1" stop-color="#1F100C"/></radialGradient>
  <radialGradient id="edge" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="100"><stop offset=".5" stop-color="#FFB26B"/><stop offset="1" stop-color="#8A3A1F"/></radialGradient>
  <radialGradient id="room" gradientUnits="userSpaceOnUse" cx="0" cy="-10" r="150"><stop offset="0" stop-color="#3B150D"/><stop offset="1" stop-color="#120A08"/></radialGradient>
</defs>`;
const svg = (box, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-box} ${-box} ${2 * box} ${2 * box}" width="100%" height="100%">${defs}${body}</svg>`;
const full = svg(128, `<rect x="-128" y="-128" width="256" height="256" rx="58" fill="url(#room)"/><g transform="scale(.94)">${iris()}</g>`);
const small = svg(108, iris());                                    // no frame at 16 to 32 px
const foreground = svg(182, iris());                               // Android crops the outer third
const background = svg(100, `<rect x="-100" y="-100" width="200" height="200" fill="url(#room)"/>`);

const executablePath = process.env.CHROME_PATH ?? ["/opt/pw-browsers/chromium", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const browser = await chromium.launch({ executablePath });
const page = await browser.newPage();
async function png(markup, size) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block}</style>${markup}`);
  return page.screenshot({ omitBackground: true });
}
const save = (path, data) => { mkdirSync(root + path.slice(0, path.lastIndexOf("/")), { recursive: true }); writeFileSync(root + path, data); };

// Windows: one .ico holding PNG pictures.
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256], images = [];
for (const s of sizes) images.push(await png(s <= 32 ? small : full, s));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(s % 256, e);
  head.writeUInt8(s % 256, e + 1);
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(images[i].length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
save("windows/res/safelight.ico", Buffer.concat([head, ...images]));

// Android: adaptive icon layers.
for (const [name, k] of [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]]) {
  save(`android/app/src/main/res/mipmap-${name}/ic_launcher_foreground.png`, await png(foreground, 108 * k));
  save(`android/app/src/main/res/mipmap-${name}/ic_launcher_background.png`, await png(background, 108 * k));
}
const mark = Array.from({ length: BLADES }, (_, i) => { const a = -Math.PI / 2 + 0.22 + (i * 2 * Math.PI) / BLADES; return `${(54 + 13 * Math.cos(a)).toFixed(2)},${(54 + 13 * Math.sin(a)).toFixed(2)}`; }).join(" L");
save("android/app/src/main/res/drawable/ic_launcher_mono.xml", `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#FF000000" android:fillType="evenOdd" android:pathData="M54,27 A27,27 0,1 0,54 81 A27,27 0,1 0,54 27 Z M${mark} Z" />
</vector>
`);
save("android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml", `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_mono" />
</adaptive-icon>
`);
save("docs/icon.png", await png(full, 512));
await browser.close();
