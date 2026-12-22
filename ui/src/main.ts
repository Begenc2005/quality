import { App } from "./app.ts";
import { el } from "./dom.ts";

const labels = document.getElementById("labels")!;

function fail(text: string) {
  labels.replaceChildren(el("div", { class: "note here", style: "bottom:auto;top:40%" }, el("span", {}, text)));
}

// Words are painted on objects in the room, so the fonts must be there first.
Promise.all(['40px "Gloock"', '500 16px "Martian Mono"'].map((font) => document.fonts.load(font, "Aa×2")))
  .catch(() => undefined)
  .then(() => new App(document.getElementById("room") as HTMLCanvasElement, labels).start())
  .catch((error: Error) => {
    console.error(error);
    fail(error.message === "webgl2"
      ? "The graphics driver of this device is too old to draw Safelight. Update the driver, and on Android update “Android System WebView” in the Play Store."
      : "Safelight could not start. Close it and open it again.");
  });
