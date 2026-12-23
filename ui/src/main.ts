import { App } from "./app.ts";
import { Bridge } from "./bridge.ts";
import { el } from "./dom.ts";
import { ModernApp } from "./modern/app.ts";

function fail(error: Error) {
  console.error(error);
  document.body.replaceChildren(el("p", { style: "position:fixed;inset:0;margin:auto;height:9em;width:min(30rem,86vw);font:16px/1.6 system-ui,sans-serif;color:#8a8f94;text-align:center" }, error.message === "webgl2"
    ? "The graphics driver of this device is too old to draw the darkroom. Update the driver, and on Android update “Android System WebView” in the Play Store."
    : "Safelight could not start. Close it and open it again."));
}
function style(file: string) {
  return new Promise<void>((done, wrong) => {
    const link = el("link", { rel: "stylesheet", href: file, onload: () => done(), onerror: () => wrong(new Error("style")) });
    document.head.append(link);
  });
}

async function start() {
  const bridge = new Bridge();
  const device = await bridge.call("deviceInfo", {});
  if (device.preferences.look === "darkroom") {
    await style("darkroom.css");
    // Words are painted on objects in the room, so the fonts must be there first.
    await Promise.all(['40px "Gloock"', '500 16px "Martian Mono"'].map((font) => document.fonts.load(font, "Aa×2"))).catch(() => undefined);
    const room = el("canvas", { id: "room", "aria-label": "A darkroom bench" }), labels = el("main", { id: "labels" });
    document.body.append(room, labels);
    await new App(room, labels, bridge, device).start().catch(async (error: Error) => {
      // A device that cannot draw the room still gets the program.
      if (error.message !== "webgl2") throw error;
      await bridge.call("setPreference", { key: "look", value: "modern" });
      location.reload();
    });
  } else {
    await style("modern.css");
    const skip = ((window as any).__skip = device.preferences.debug ?? "");
    document.head.append(el("style", {}, (skip.includes("f") ? "* { filter: none !important; backdrop-filter: none !important; }" : "") + (skip.includes("m") ? "* { -webkit-mask-image: none !important; }" : "") + (skip.includes("t") ? "* { transition: none !important; animation: none !important; }" : "")));
    await document.fonts.load('600 40px "Wix Madefor"', "Aa×2").catch(() => undefined);
    if (skip.includes("x")) { document.body.append("empty page"); return; }
    await new ModernApp(bridge, device).start();
  }
}
start().catch(fail);
