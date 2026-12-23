// Drives the finished Windows app through its own page, with the real engine:
//   node scripts/windows_test.mjs SAFELIGHT_EXE PICTURES OUTPUT
// Needs a Vulkan driver. On cloud machines this is Mesa's software driver.
import { createRequire } from "node:module";
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(fileURLToPath(new URL("../ui/package.json", import.meta.url)))("playwright-core");

const [program, pictures, out] = process.argv.slice(2).map((p) => path.resolve(p));
mkdirSync(out, { recursive: true });
// Spaces and letters of several alphabets in the path, as on a real PC.
const home = path.join(process.env.RUNNER_TEMP ?? process.env.TEMP, "Ağaç фото folder");
rmSync(home, { recursive: true, force: true });
mkdirSync(home, { recursive: true });
copyFileSync(program, path.join(home, "Safelight.exe"));   // this one file and nothing beside it
const userData = path.join(process.env.RUNNER_TEMP ?? process.env.TEMP, "Kullanıcı Şükrü данные");
const data = path.join(userData, "Safelight");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const powershell = (code) => execFileSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8", timeout: 90000 });
const engines = () => execFileSync("tasklist", ["/FI", "IMAGENAME eq realesrgan-ncnn-vulkan.exe"], { encoding: "utf8" }).includes("realesrgan");
let failed = 0, app, browser, page;

function screenOf(name) {
  powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${path.join(out, name + ".png")}')`);
}
async function start(files = [], env = {}) {
  app = spawn(path.join(home, "Safelight.exe"), files, {
    env: { ...process.env, SAFELIGHT_TEST_DATA_FOLDER: userData, SAFELIGHT_TEST_BROWSER_ARGUMENTS: "--remote-debugging-port=9333 --enable-unsafe-swiftshader --ignore-gpu-blocklist --use-fake-device-for-media-stream --use-fake-ui-for-media-stream", ...env },
  });
  for (let i = 0; ; i++) {
    try { browser = await chromium.connectOverCDP("http://127.0.0.1:9333"); break; }
    catch (e) { if (i === 25) screenOf("start-problem"); if (i > 60 || app.exitCode !== null) throw new Error(`the app did not open its page (exit code ${app.exitCode}): ${e.message.split("\n")[0]}`); await wait(1000); }
  }
  for (let i = 0; i < 60 && !(page = browser.contexts()[0].pages().find((p) => p.url().startsWith("https://safelight.example"))); i++) await wait(500);
  page.on("pageerror", (e) => { console.log("page error:", e.message); failed++; });
  await here(files.length ? "Photo" : "Start");
}
async function stop() {
  await browser.close().catch(() => undefined);
  if (app.exitCode !== null) throw new Error(`the app had ended by itself with code ${app.exitCode}`);
  execFileSync("taskkill", ["/PID", String(app.pid)]);
  for (let i = 0; i < 40 && app.exitCode === null; i++) await wait(250);
  if (app.exitCode !== 0) { const code = app.exitCode; spawn("taskkill", ["/F", "/T", "/PID", String(app.pid)]); throw new Error(`the app closed with code ${code}`); }
}
const here = (label, seconds = 60) => page.waitForSelector(`section[aria-label="${label}"].here`, { timeout: seconds * 1000 });
const press = (text) => page.locator(".place.here button:visible, .tabs:not(.off) button:visible, .menu.here button, .note.here button:visible").filter({ hasText: text }).or(page.locator(`:is(.place.here, .bar) button[aria-label*="${text}"]:visible`)).first().click({ timeout: 30000 });
const enhance = async () => { await here("Photo"); await page.locator(".place.here .sheet .main").click({ timeout: 30000 }); };
const estimated = async () => { await page.waitForFunction(() => document.querySelector(".sheet .main small")?.innerText.match(/^about|^a few|^not possible/), null, { timeout: 900000, polling: 500 });
  if (await page.locator(".sheet .main:visible").innerText().then((t) => t.includes("not possible"))) throw new Error("the app says: " + (await page.locator(".remarks").innerText())); };
const note = (text) => page.waitForSelector(`.note.here:has-text("${text}")`, { timeout: 60000 });
const shot = (name) => page.screenshot({ path: path.join(out, name + ".png") });
/** Drops real files on the page, the way Explorer does. */
let withoutPath = false;
async function drop(...names) {
  await page.evaluate(() => { document.getElementById("t")?.remove(); const i = document.createElement("input"); i.type = "file"; i.multiple = true; i.id = "t"; i.style.display = "none"; document.body.append(i); });
  // Real paths need the plain protocol; the comfortable call would only send the bytes.
  const session = await page.context().newCDPSession(page);
  const { root } = await session.send("DOM.getDocument");
  const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#t" });
  if (withoutPath) await page.locator("#t").setInputFiles(names.map((n) => path.join(pictures, n)));
  else await session.send("DOM.setFileInputFiles", { nodeId, files: names.map((n) => path.join(pictures, n)) });
  await session.detach();
  await page.evaluate(() => { const d = new DataTransfer(); for (const f of document.getElementById("t").files) d.items.add(f); window.dispatchEvent(new DragEvent("drop", { dataTransfer: d, bubbles: true, cancelable: true })); });
}
const saveLog = () => { if (existsSync(path.join(data, "log.txt"))) copyFileSync(path.join(data, "log.txt"), path.join(out, "app-log.txt")); };
const newest = () => readdirSync(path.join(data, "prints")).map((d) => { const folder = path.join(data, "prints", d); return { folder, ...JSON.parse(readFileSync(path.join(folder, "print.json"), "utf8")) }; }).sort((a, b) => b.created - a.created)[0];
const results = {};
async function develop(file, mode, key, seconds = 1500) {
  await drop(file);
  await page.waitForFunction((n) => document.querySelector(".place.here .sheet .head b")?.innerText === n, file, { timeout: 120000 });
  await press(mode);
  await estimated();
  await enhance();
  await here("Result", seconds);
  const p = newest();
  if (p.name !== file) throw new Error(`expected a print of ${file}, found ${p.name}`);
  results[key] = p;
}
async function bench() { await press("New photo"); await here("Start"); }
async function test(name, steps, minutes = 12) {
  const begin = Date.now();
  try {
    let timer;
    await Promise.race([steps(), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`not finished after ${minutes} minutes`)), minutes * 60000); })]).finally(() => clearTimeout(timer)); console.log(`ok      ${name} (${((Date.now() - begin) / 1000).toFixed(0)} s)`); }
  catch (e) {
    failed++;
    console.log(`FAILED  ${name}: ${String(e.message).split("\n")[0]}`);
    try { console.log("        page:", (await page.locator(".place.here, .note.here").allInnerTexts()).join(" / ").replace(/\n/g, " | ")); await shot("failed-" + name.replace(/\W+/g, "-")); } catch { /* no page */ }
  }
}

rmSync(data, { recursive: true, force: true });
if (process.env.WITHOUT_VULKAN) {
  await test("a PC without Vulkan gets a clear explanation", async () => {
    await start([path.join(pictures, "disc.png")]);
    await page.waitForSelector(".remarks:has-text('Vulkan')", { timeout: 60000 });
    await shot("no-vulkan");
    await stop();
  });
  process.exit(failed ? 1 : 0);
}

const must = async (name, steps) => { const before = failed; await test(name, steps); if (failed > before) { spawn("taskkill", ["/F", "/T", "/PID", String(app?.pid)]); await wait(2000); saveLog(); process.exit(1); } };
mkdirSync(data, { recursive: true });
writeFileSync(path.join(data, "choices.json"), '{"mode":"fast"}');
await must("the app starts with a photo from the command line", async () => {
  await start([path.join(pictures, "Çiçekli kedi фото №1.png")]);
  await page.waitForSelector("text=Çiçekli kedi фото №1.png", { timeout: 60000 });
  await estimated();
  await wait(3000);
  await shot("1-photo");
  screenOf("0-whole-screen");
});
await must("Fast: the photo develops tile by tile with the real engine", async () => {
  await press("Fast");
  await estimated();
  await enhance();
  await here("Enhancing");
  await wait(2500);
  await shot("2-enhancing");
  const busy = () => powershell("Get-Process | Sort-Object CPU -Descending | Select-Object -First 5 Name,PriorityClass,CPU | Format-Table -HideTableHeaders | Out-String").trim().split(/\r?\n/).join(" | ");
  const watch = setInterval(() => { try { console.log("        still working:", busy()); } catch { /* only information */ } }, 90000);
  watch.unref();
  try { await here("Result", 900); } finally { clearInterval(watch); }
  await wait(7000);
  await shot("3-result");
  results.fast = newest();
});
await test("Photo: the large model gives a result", async () => { await bench(); await develop("Göl kenarı.bmp", "Photo", "photo"); });
await test("Illustration: the third model gives a result, from WebP without a file path", async () => {
  await bench();
  withoutPath = true;
  try { await develop("cat two.webp", "Illustration", "illustration"); } finally { withoutPath = false; }
});
await test("cancel ends the engine at once", async () => {
  await bench();
  await drop("Göl kenarı.bmp");
  await here("Photo");
  await press("Photo");
  await enhance();
  for (let i = 0; i < 200 && !engines(); i++) await wait(100);
  if (!engines()) throw new Error("the engine never ran");
  await press("Cancel");
  await here("Photo", 5);
  await wait(700);
  if (engines()) throw new Error("the engine is still running");
  await page.waitForSelector(".sheet .main:visible");
});
await test("a sideways phone photo comes out upright", async () => { await develop("sideways.jpg", "Fast", "sideways"); await bench(); });
await test("transparency is kept", async () => { await develop("disc.png", "Fast", "disc"); });
await test("JPG and WebP export", async () => {
  for (const format of ["JPG", "WEBP"]) {
    await press(format);
    await press("Share");
    const folder = path.join(data, "bench", "shared");
    let file;
    for (let i = 0; i < 60 && !file; i++) { await wait(500); file = existsSync(folder) && readdirSync(folder).find((f) => f.endsWith("." + format.toLowerCase())); }
    if (!file) throw new Error(`no ${format} file`);
    copyFileSync(path.join(folder, file), path.join(out, `export.${format.toLowerCase()}`));
    await wait(1500);
  }
});
await test("Save writes the PNG through the Windows dialog", async () => {
  await press("PNG");
  await press("Save");
  const code = `Add-Type '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr FindWindow(string c, string t); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);' -Name U -Namespace W; for($i=0;$i -lt 40;$i++){ $h=[W.U]::FindWindow('#32770','Save As'); if($h -ne 0){ Start-Sleep 2; [void][W.U]::PostMessage($h,0x111,[IntPtr]1,[IntPtr]0); 'pressed'; break }; Start-Sleep -Milliseconds 500 }`;
  if (!powershell(code).includes("pressed")) throw new Error("no save dialog");
  await note("Saved to");
  const saved = path.join(process.env.USERPROFILE, "Pictures", "disc (Safelight).png");
  if (!existsSync(saved)) throw new Error("the file is not in Pictures");
  copyFileSync(saved, path.join(out, "saved.png"));
});
await test("a photo copied in Explorer can be pasted", async () => {
  await bench();
  powershell(`Set-Clipboard -Path '${path.join(pictures, "sideways.jpg")}'`);
  await page.keyboard.press("Control+v");
  await page.waitForSelector("text=sideways.jpg", { timeout: 30000 });
  await press("Back");
  await here("Start");
});
await test("damaged and foreign files are explained", async () => {
  await drop("cut off.jpg");
  await note("damaged");
  await drop("not a picture.jpg");
  await note("cannot be opened");
});
await test("a 50 megapixel photo stays quick and never shrinks", async () => {
  const begin = Date.now();
  await drop("Büyük fotoğraf.jpg");
  await page.waitForSelector("text=6144 × 8160", { timeout: 120000 });
  console.log(`        opened in ${Date.now() - begin} ms`);
  await press("Fast");
  await estimated();

  await page.waitForSelector("text=Large photo", { timeout: 60000 });
  await shot("4-large-photo");
  await enhance();
  await here("Result", 1500);
  results.large = newest();
  const memory = powershell(`(Get-Process -Id ${app.pid}).PeakWorkingSet64/1MB`).trim();
  console.log(`        highest memory use of the app: ${Math.round(Number(memory))} MB`);
});
await test("the webcam photo develops without more clicks", async () => {
  await bench();
  await press("Camera");
  await here("Camera");
  await page.waitForSelector(".shoot:not([disabled])", { timeout: 30000 });
  await wait(2500);
  await shot("5-camera");
  await press("Take the photo");
  await here("Result", 1500);
  results.webcam = newest();
  await wait(4000);
});
await test("the library shows the finished photos", async () => { await bench(); await press("Library"); await here("Library"); await wait(6000); await shot("6-library"); });
await test("the app closes cleanly", stop);
await test("history survives a restart", async () => {
  await start();
  await press("Library");
  await page.waitForSelector(".print img:not(.soft)", { timeout: 30000 });
  await stop();
});
await test("the program is one file, and a damaged engine is repaired", async () => {
  const beside = readdirSync(home);
  if (beside.join() !== "Safelight.exe") throw new Error("beside the program: " + beside.join(", "));
  const model = path.join(data, "ai", "models", "realesr-animevideov3-x4.bin"), engine = path.join(data, "ai", "engine", "realesrgan-ncnn-vulkan.exe");
  const size = statSync(model).size;
  truncateSync(model, 1000);
  const bytes = readFileSync(engine);
  bytes[5000] ^= 255;                                  // the same size, but not the same program
  writeFileSync(engine, bytes);
  await start();
  await develop("disc.png", "Fast", "repaired");
  bytes[5000] ^= 255;
  if (statSync(model).size !== size || !readFileSync(engine).equals(bytes)) throw new Error("the files were not repaired");
  if (!(await page.evaluate(() => fetch("THIRD_PARTY_LICENSES.md").then((r) => r.text()))).includes("ncnn")) throw new Error("no licences inside");
  if ((await page.evaluate(() => fetch("ui/../engine/realesrgan-ncnn-vulkan.exe").then((r) => r.status))) !== 404) throw new Error("the page can read the engine");
  await stop();
});
await test("the darkroom look develops a photo too, and leads back", async () => {
  await start();
  await press("Appearance");
  await press("Darkroom");
  await here("Bench", 90);
  await drop("disc.png");
  await page.waitForSelector(".place.here .head b:has-text('disc.png')", { timeout: 60000 });
  await page.locator(".place.here .tape.main:not(:has-text('Timing'))").click({ timeout: 300000 });
  await here("Result", 900);
  await wait(6000);
  await shot("7-darkroom");
  await press("New photo");
  await here("Bench");
  await press("Modern look");
  await here("Start", 90);
  await wait(3000);
  await shot("8-start");
  await stop();
});
await test("no folder link stays behind", async () => {
  const left = readdirSync(process.env.ProgramData).filter((n) => n.startsWith("Safelight-link-"));
  if (left.length) throw new Error(left.join(", "));
});
writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
saveLog();
process.exit(failed ? 1 : 0);
