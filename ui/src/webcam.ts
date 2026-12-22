import { HostError } from "./bridge.ts";

/** Camera of a PC, through the browser engine. Android uses its own native camera instead. */
export class Webcam {
  readonly video = document.createElement("video");
  private stream: MediaStream | null = null;
  private devices: MediaDeviceInfo[] = [];
  private index = 0;

  constructor() {
    this.video.muted = true;
    this.video.playsInline = true;
  }
  async open(next = false): Promise<{ width: number; height: number; canSwitch: boolean; hasFlash: boolean; mirrored: boolean }> {
    if (!navigator.mediaDevices) throw new HostError("no_camera");
    if (next && this.devices.length) this.index = (this.index + 1) % this.devices.length;
    this.close();
    const chosen = this.devices[this.index]?.deviceId;
    try {
      // Ask for more than any webcam has: the browser then picks the camera's best mode.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { deviceId: chosen ? { exact: chosen } : undefined, width: { ideal: 7680 }, height: { ideal: 4320 } },
      });
    } catch (error) {
      const name = (error as DOMException).name;
      throw new HostError(name === "NotAllowedError" ? "camera_denied" : name === "NotFoundError" || name === "OverconstrainedError" ? "no_camera" : "camera_failed");
    }
    this.devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const track = this.stream.getVideoTracks()[0], used = track.getSettings();
    this.index = Math.max(0, this.devices.findIndex((d) => d.deviceId === used.deviceId));
    this.video.srcObject = this.stream;
    await this.video.play();
    const facing = used.facingMode ?? "user";
    const abilities = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
    return { width: this.video.videoWidth, height: this.video.videoHeight, canSwitch: this.devices.length > 1, hasFlash: !!abilities.torch, mirrored: facing !== "environment" };
  }
  /** Takes a real still photo at the camera's highest resolution, not a video frame, where the camera can do that. */
  async capture(flash: boolean): Promise<Blob> {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) throw new HostError("camera_failed");
    const still = (window as { ImageCapture?: new (t: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
    if (flash) await track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] }).catch(() => undefined);
    try {
      if (still) {
        const capture = new still(track);
        const limits = await capture.getPhotoCapabilities().catch(() => null);
        const w = limits?.imageWidth?.max, h = limits?.imageHeight?.max;
        const photo = await capture.takePhoto(w && h ? { imageWidth: w, imageHeight: h } : undefined).catch(() => null);
        if (photo && photo.size) return photo;
      }
      return await this.frame();
    } finally {
      if (flash) await track.applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] }).catch(() => undefined);
    }
  }
  private frame(): Promise<Blob> {
    const c = document.createElement("canvas");
    c.width = this.video.videoWidth;
    c.height = this.video.videoHeight;
    c.getContext("2d")!.drawImage(this.video, 0, 0);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new HostError("camera_failed"))), "image/png"));
  }
  close() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}
interface ImageCaptureLike {
  getPhotoCapabilities(): Promise<{ imageWidth?: { max: number }; imageHeight?: { max: number } }>;
  takePhoto(options?: { imageWidth: number; imageHeight: number }): Promise<Blob>;
}
