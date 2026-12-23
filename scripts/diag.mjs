import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
const T = process.env.RUNNER_TEMP, R = process.cwd();
function run(label, eng, work, relative, name = "realesr-animevideov3-x4") {
  let e = path.join(T, eng), w = path.join(T, work);
  for (const d of ["engine", "models"]) mkdirSync(path.join(e, d), { recursive: true });
  rmSync(path.join(w, "in"), { recursive: true, force: true }); rmSync(path.join(w, "out"), { recursive: true, force: true });
  mkdirSync(path.join(w, "in"), { recursive: true }); mkdirSync(path.join(w, "out"), { recursive: true });
  for (const f of ["realesrgan-ncnn-vulkan.exe", "vcomp140.dll"]) copyFileSync(path.join(R, "third_party/engine", f), path.join(e, "engine", f));
  for (const x of [".param", ".bin"]) copyFileSync(path.join(R, "models", name + x), path.join(e, "models", name + x));
  copyFileSync(path.join(R, "test-pictures/disc.png"), path.join(w, "in/a.png"));
  if (label.includes("manifest")) copyFileSync(path.join(R, "windows/res/engine.manifest"), path.join(e, "engine/realesrgan-ncnn-vulkan.exe.manifest"));
  if (label.includes("short")) w = spawnSync("cmd", ["/c", `for %I in ("${w}") do @echo %~sI`], { encoding: "utf8", windowsVerbatimArguments: true }).stdout.trim();
  const m = relative ? path.relative(w, path.join(e, "models")) : path.join(e, "models");
  const r = spawnSync(path.join(e, "engine/realesrgan-ncnn-vulkan.exe"), ["-i", "in", "-o", "out", "-n", name, "-m", m, "-s", "4", "-t", "84", "-j", "1:1:1", "-f", "png", "-v"], { cwd: w, encoding: "utf8", timeout: 200000 });
  console.log(`DIAG ${label}: code ${r.status?.toString(16)} files ${readdirSync(path.join(w, "out"))} | ${(r.stderr + r.stdout).split(/\r?\n/).slice(-6).join(" | ")}`);
}
run("manifest, both new", "Kullanıcı Şükrü данные", "Kullanıcı Şükrü work");
run("manifest, ascii", "eng2", "work2");
run("no manifest, only Sukru work", "eng3", "Şükrü");
run("no manifest, only ue work", "eng3", "Jürgen");
run("manifest, chinese", "eng4 写真", "写真 📷");
