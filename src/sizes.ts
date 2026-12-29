import type { Format } from "./scene.js";

/** The pixels of a finished video. */
export const SIZES: Record<Format, [width: number, height: number]> = {
  "9x16": [1080, 1920],
  "16x9": [1920, 1080],
};
