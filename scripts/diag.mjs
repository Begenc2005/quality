import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
const T = process.env.RUNNER_TEMP, R = process.cwd();
function run(label, eng, work, relative, name = "realesr-animevideov3-x4") {
  const e = path.join(T, eng), w = path.join(T, work);
  for (const d of ["engine", "models"]) mkdirSync(path.join(e, d), { recursive: true });
  rmSync(path.join(w, "in"), { recursive: true, force: true }); rmSync(path.join(w, "out"), { recursive: true, force: true });
  mkdirSync(path.join(w, "in"), { recursive: true }); mkdirSync(path.join(w, "out"), { recursive: true });
  for (const f of ["realesrgan-ncnn-vulkan.exe", "vcomp140.dll"]) copyFileSync(path.join(R, "third_party/engine", f), path.join(e, "engine", f));
  for (const x of [".param", ".bin"]) copyFileSync(path.join(R, "models", name + x), path.join(e, "models", name + x));
  copyFileSync(path.join(R, "test-pictures/disc.png"), path.join(w, "in/a.png"));
  const m = relative ? path.relative(w, path.join(e, "models")) : path.join(e, "models");
  const r = spawnSync(path.join(e, "engine/realesrgan-ncnn-vulkan.exe"), ["-i", "in", "-o", "out", "-n", name, "-m", m, "-s", "4", "-t", "84", "-j", "1:1:1", "-f", "png", "-v"], { cwd: w, encoding: "utf8", timeout: 200000 });
  console.log(`DIAG ${label}: code ${r.status?.toString(16)} files ${readdirSync(path.join(w, "out"))} | ${(r.stderr + r.stdout).split(/\r?\n/).slice(-6).join(" | ")}`);
}
run("all ascii", "eng1", "work1");
run("engine old name, work ascii", "Ağaç фото folder", "work1");
run("engine new name, work ascii", "Kullanıcı Şükrü данные", "work1");
run("engine ascii, work new name", "eng1", "Kullanıcı Şükrü work");
run("engine ascii, work old name", "eng1", "Ağaç фото work");
run("both new", "Kullanıcı Şükrü данные", "Kullanıcı Şükrü work");
run("both new, relative models", "Kullanıcı Şükrü данные", "Kullanıcı Şükrü work", true);
run("only Sukru", "Şükrü", "work1");
run("only Kullanici", "Kullanıcı", "work1");
run("only cyrillic", "данные", "work1");
run("only ue", "Jürgen", "work1");
