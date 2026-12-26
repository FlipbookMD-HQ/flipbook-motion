import latin from "@fontsource/inter/files/inter-latin-600-normal.woff2";
import latinExt from "@fontsource/inter/files/inter-latin-ext-600-normal.woff2";
import type { SceneNode } from "../scene.js";

const FAMILY = "Flipbook Inter";
const LINE = 1.25;
const MAX_TEXTURE = 4096;
export const DEFAULT_TEXT_SIZE = 0.12;

/** The characters in each file, from the font's own style sheet. */
const RANGES: [string, string][] = [
  [
    latin,
    "U+0,U+20-7E,U+A0-AC,U+AE-FF,U+131,U+152-153,U+2BB-2BC,U+2C6,U+2DA,U+2DC,U+300-301,U+303-304,U+308-309,U+323,U+2002,U+2009,U+200B,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2191,U+2193,U+2212,U+FEFF",
  ],
  [
    latinExt,
    "U+0,U+20,U+A0,U+100-130,U+132-148,U+14A-151,U+154-1C3,U+1C5-254,U+256-27B,U+27E-284,U+286-290,U+292-2A4,U+2A6-2BA,U+2BC-2C5,U+2C7-2CC,U+2CE-2D7,U+2DD-301,U+303-304,U+308-309,U+323,U+1D00,U+1D0D,U+1D1B,U+1D43,U+1D47-1D49,U+1D4D,U+1D4F-1D50,U+1D52,U+1D56-1D58,U+1D5B,U+1D62-1D65,U+1D9C,U+1DA0,U+1DBB,U+1DBF,U+1E00-1E9B,U+1E9D-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20AF,U+20B1-20B5,U+20B8-20BA,U+20BC-20BF,U+2113,U+2C7C,U+2C7F,U+A7FF",
  ],
];
let loading: Promise<unknown> | undefined;

/** The font is inside this file, so text looks the same on every computer. */
export function loadFont(): Promise<unknown> {
  loading ??= Promise.all(
    RANGES.map(async ([url, unicodeRange]) => {
      const font = new FontFace(FAMILY, `url(${url})`, { weight: "600", unicodeRange });
      document.fonts.add(await font.load());
    }),
  );
  return loading;
}

export interface TextImage {
  canvas: HTMLCanvasElement;
  /** In the scene's units. */
  width: number;
  height: number;
  /** Where the middle of the image is, compared with the node's position. */
  offset: number;
}

/** Draws white text, so its color can change without drawing it again. */
export function drawText(node: SceneNode, pixelsPerUnit: number): TextImage {
  const size = node.textSize ?? DEFAULT_TEXT_SIZE;
  const align = node.align ?? "center";
  const lines = (node.text ?? "").split("\n");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  const setFont = (pixels: number) => (context.font = `600 ${pixels}px "${FAMILY}", sans-serif`);

  setFont(100);
  // Some letters reach outside their own width.
  const margin = 0.25;
  const ems = Math.max(...lines.map((line) => context.measureText(line).width / 100)) + margin * 2;
  const rows = lines.length * LINE + margin * 2;
  // Twice the size on screen keeps text sharp while it grows.
  const pixels = Math.min(size * pixelsPerUnit * 2, MAX_TEXTURE / ems, MAX_TEXTURE / rows);
  canvas.width = Math.ceil(ems * pixels);
  canvas.height = Math.ceil(rows * pixels);
  setFont(pixels);
  context.fillStyle = "#ffffff";
  context.textAlign = align;
  context.textBaseline = "middle";
  const x = { left: margin * pixels, center: canvas.width / 2, right: canvas.width - margin * pixels }[align];
  for (const [i, line] of lines.entries()) context.fillText(line, x, (margin + (i + 0.5) * LINE) * pixels);

  const width = ems * size;
  const inside = width / 2 - margin * size;
  return {
    canvas,
    width,
    height: rows * size,
    offset: { left: inside, center: 0, right: -inside }[align],
  };
}
