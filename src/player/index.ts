import { prepare } from "../evaluate.js";
import type { Format, Scene } from "../scene.js";
import type { TimingMap } from "../timing.js";
import { createRenderer, type RendererOptions } from "./renderer.js";

export interface PlayerOptions extends RendererOptions {
  scene: Scene;
  timing: TimingMap | null;
  format: Format;
}

/** Draws any moment of a scene on a canvas. Runs in the browser. */
export async function createPlayer(canvas: HTMLCanvasElement, options: PlayerOptions) {
  const { scene, timing, format } = options;
  const renderer = await createRenderer(canvas, scene, options);
  const stateAt = prepare(scene, timing);
  return {
    /** `time` is in seconds. */
    draw: (time: number) => renderer.draw(stateAt(time, format)),
    dispose: () => renderer.dispose(),
  };
}
