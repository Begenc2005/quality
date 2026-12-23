// Bundles the interface into ui/dist. Both apps ship that folder unchanged.
import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
await rm(here + "dist", { recursive: true, force: true });
await mkdir(here + "dist", { recursive: true });
await build({
  absWorkingDir: here,
  entryPoints: [{ in: "src/main.ts", out: "main" }, { in: "src/darkroom.css", out: "darkroom" }, { in: "src/modern/modern.css", out: "modern" }],
  outdir: "dist",
  bundle: true,
  minify: true,
  format: "iife",
  target: ["chrome100"],
  loader: { ".glsl": "text", ".woff2": "file", ".woff": "empty" },
  assetNames: "fonts/[name]",
  legalComments: "none",
});
await cp(here + "src/index.html", here + "dist/index.html");
