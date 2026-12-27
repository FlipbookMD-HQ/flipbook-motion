import type { Format, Scene } from "../scene.js";
import type { TimingMap } from "../timing.js";
import type { createPlayer as CreatePlayer } from "./index.js";

export interface ExportJob {
  scene: Scene;
  timing: TimingMap | null;
  format: Format;
  width: number;
  height: number;
  frames: number;
}

declare global {
  interface Window {
    /** Draws and sends every frame. Answers with the problem, if there is one. */
    exportFrames(): Promise<{ problem?: "webgl" }>;
    /** The name of the graphics hardware, or null without WebGL 2. */
    gpu: string | null;
  }
}

const probe = document.createElement("canvas").getContext("webgl2");
const names = probe?.getExtension("WEBGL_debug_renderer_info");
window.gpu = probe && String(probe.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : probe.RENDERER));
probe?.getExtension("WEBGL_lose_context")?.loseContext();

window.exportFrames = async () => {
  if (!window.gpu) return { problem: "webgl" };
  // A variable keeps the player in its own file, instead of a second copy in this one.
  const url = "./player.js";
  const { createPlayer } = (await import(url)) as { createPlayer: typeof CreatePlayer };
  const { frames, ...job } = (await (await fetch("job.json")).json()) as ExportJob;
  const { scene, width, height } = job;
  const canvas = document.createElement("canvas");
  const assetUrl = (src: string) => `asset/${encodeURIComponent(src)}`;
  const player = await createPlayer(canvas, { ...job, assetUrl });
  const gl = canvas.getContext("webgl2")!;

  let sent: Promise<void> = Promise.resolve();
  const send = async (frame: number, pixels: Blob) => {
    const { ok } = await fetch(`frame/${frame}`, { method: "POST", body: pixels });
    if (!ok) throw new Error("The frame was not accepted.");
  };
  for (let frame = 0; frame < frames; frame++) {
    player.draw(frame / scene.fps);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.isContextLost()) throw new Error("The graphics card stopped.");
    // One frame travels while the next one is drawn, so memory never fills up.
    await sent;
    // As a Blob: Chromium sends a plain array of this size ten times slower.
    sent = send(frame, new Blob([pixels]));
    // The loop handles a failure one frame later. Until then it is not a surprise.
    sent.catch(() => {});
  }
  await sent;
  return {};
};
