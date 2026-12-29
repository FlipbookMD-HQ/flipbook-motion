import { prepare } from "../evaluate.js";
import { type Issue, MotionError } from "../issues.js";
import type { Format, Scene } from "../scene.js";
import { SIZES } from "../sizes.js";
import type { TimingMap } from "../timing.js";
import { type Bounds, boundsOf, drag, pick } from "./pointer.js";
import { createRenderer, type Renderer } from "./renderer.js";

export interface StageOptions {
  format: Format;
  /** Where the browser finds a file of the scene. A changed file needs another address. */
  fileUrl(src: string): string;
}

/** Shows a scene that can change. Positions on the picture go from 0 to 1, from its top left corner. */
export interface Stage {
  /**
   * Keeps every loaded file that did not change, and draws the new scene at the same moment as before.
   * A change of values is drawn at once. Otherwise the old picture stays until the new one is ready.
   * `problems` names each file that cannot be shown. The rest of the scene is drawn without it.
   */
  load(scene: Scene, timing: TimingMap | null): Promise<{ problems: Issue[] }>;
  /** `time` is in seconds. Does nothing until a scene is loaded. */
  draw(time: number): void;
  /** The nodes at a point of the last picture, the front one first. */
  pick(x: number, y: number): string[];
  /**
   * Where a node is seen, for the handles. In 2D, the corners turn with the node. Null when there is
   * nothing to show, such as for an empty group. Without corners, it is behind the camera.
   */
  boundsOf(id: string): Bounds | null;
  /**
   * The position that puts a node under the pointer, in the scene's own units. In 3D, it moves
   * parallel to the picture. `along` moves it on one axis only.
   */
  drag(id: string, to: [number, number], along?: "x" | "y" | "z"): number[];
  dispose(): void;
}

/** Draws on a canvas in the size of a finished video. The canvas cannot be used again after `dispose`. */
export async function createStage(
  canvas: HTMLCanvasElement,
  { format, fileUrl }: StageOptions,
): Promise<Stage> {
  const [width, height] = SIZES[format];
  let renderer: Renderer;
  try {
    renderer = createRenderer(canvas, { width, height, assetUrl: fileUrl });
  } catch {
    throw new MotionError([
      {
        code: "WEBGL_UNAVAILABLE",
        message: "This browser cannot draw the scene, because WebGL 2 did not start.",
        hint: "Use a recent version of Chrome, Safari or Firefox.",
      },
    ]);
  }
  let stateAt: ReturnType<typeof prepare> | undefined;
  let shown = 0;
  const draw = (time: number) => {
    shown = time;
    if (stateAt) renderer.draw(stateAt(time, format));
  };
  // Three.js sends everything to the graphics card again. This only shows the same moment.
  const restored = () => draw(shown);
  canvas.addEventListener("webglcontextrestored", restored);
  return {
    load: (scene, timing) =>
      renderer.load(scene, () => {
        stateAt = prepare(scene, timing);
        draw(shown);
      }),
    draw,
    pick: (x, y) => pick(renderer.view, x, y),
    boundsOf: (id) => boundsOf(renderer.view, id),
    drag: (id, to, along) => {
      const state = stateAt?.(shown, format).nodes.find((node) => node.id === id);
      return state ? drag(renderer.view, id, state.position, to, along) : [];
    },
    dispose() {
      canvas.removeEventListener("webglcontextrestored", restored);
      stateAt = undefined;
      renderer.dispose();
    },
  };
}
