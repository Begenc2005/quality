import type { Estimate, Scale } from "./bridge.ts";

/** Every sentence for errors and numbers, in one place. */
const messages: Record<string, string> = {
  no_vulkan: "This computer's graphics driver has no Vulkan support, which the AI needs. Installing the newest driver from AMD, Intel or NVIDIA usually fixes this.",
  out_of_memory: "There was not enough memory for this photo. Close other apps, or choose a smaller size.",
  damaged_file: "This file is damaged and could not be opened.",
  unsupported_file: "This kind of file cannot be opened. Safelight reads JPG, PNG, WebP and BMP.",
  camera_denied: "Safelight is not allowed to use the camera. You can allow it in the system settings, under Privacy.",
  camera_blocked: "Safelight is not allowed to use the camera. Open Settings, then Apps, Safelight, Permissions, and allow Camera.",
  no_camera: "No camera was found on this device.",
  camera_failed: "The camera could not start. Another app may be using it.",
  disk_full: "The disk is full. Free some space and try again.",
  cannot_write: "The file could not be saved there. Choose another folder.",
  engine_missing: "The AI files could not be prepared. Start Safelight again. If that does not help, an antivirus program may be blocking them.",
  engine_failed: "The AI stopped before it finished. Your photo is unchanged. Please try again.",
  nothing_to_paste: "There is no image on the clipboard.",
  too_large_webp: "WebP cannot hold images wider or taller than 16,383 pixels. Choose PNG or JPG.",
  gone: "This print is no longer on the device.",
};
export const explain = (code: string) => messages[code] ?? messages.engine_failed;

export function duration(seconds: number): string {
  if (seconds < 8) return "a few seconds";
  if (seconds < 55) return `${Math.round(seconds / 5) * 5} s`;
  if (seconds < 3570) return `${Math.max(1, Math.round(seconds / 60))} min`;
  const minutes = Math.round(seconds / 300) * 5, h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
export const about = (seconds: number) => (seconds < 8 ? duration(seconds) : `about ${duration(seconds)}`);
export const megapixels = (w: number, h: number) => {
  const mp = (w * h) / 1e6;
  return mp >= 9.95 ? `${Math.round(mp)} MP` : `${Math.max(0.1, mp).toFixed(1)} MP`;
};
export const size = (w: number, h: number) => `${w} × ${h}`;
export const date = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** What the chosen size really gives: a large photo may reach the limit of the device before 4×. */
export function enlargement(scale: Scale, e: Estimate | null, source: { width: number } | null): string {
  if (scale === 1) return "Same size, cleaner";
  if (!e || !source || !e.outputReduced) return `${scale}× larger`;
  const real = e.outWidth / source.width;
  return real < 1.05 ? "Same size, cleaner" : `${real.toFixed(1).replace(/\.0$/, "")}× larger`;
}
export interface Remark { text: string; action?: { label: string; limit: number } }
/** Short remarks about a photo that is large for this device. */
export function remarks(e: Estimate, limit: number, quick: number): Remark[] {
  const all: Remark[] = [], read = megapixels(e.aiWidth, e.aiHeight), back = { label: "Quick way", limit: quick };
  if (e.onProcessor) all.push({ text: "No graphics processor found, so this takes longer." });
  if (limit > 0 && e.aiReduced)
    all.push({ text: `Large photo: the AI works at ${read} and keeps fine detail from your original.`, action: e.fullSeconds > e.seconds * 1.15 ? { label: `More detail (${duration(e.fullSeconds)})`, limit: 0 } : undefined });
  else if (limit === 0 && e.aiReduced) all.push({ text: `The AI works at ${read}, the most this device can hold.`, action: back });
  else if (limit === 0 && e.seconds > quick) all.push({ text: "The AI reads every pixel.", action: back });
  if (e.outputReduced) all.push({ text: `${megapixels(e.outWidth, e.outHeight)} is the largest result this device can hold.` });
  return all;
}
