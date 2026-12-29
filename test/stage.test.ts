import { describe, expect, it } from "vitest";
import { type Format, loadScene, type Scene, type SceneNode, type TimingMap } from "../src/index.js";
import { SIZES } from "../src/sizes.js";
import { openStage } from "../src/stage.js";
import { scene } from "./browser.js";
import { png, project, robot } from "./helpers.js";
import { ALLOWED, hero, rect, RULES, useStage } from "./stage-page.js";

const { open, newPage } = useStage();

/** The frames that an export sends to ffmpeg, at one frame a second. */
async function exported(film: Scene, timing: TimingMap | null, format: Format, assets: Map<string, Buffer>) {
  const [width, height] = SIZES[format];
  const frames: Buffer[] = [];
  let pieces: Buffer[] = [];
  const job = { scene: film, timing, format, width, height, frames: 3 };
  const server = await openStage({
    job,
    assets,
    onPixels: async (piece) => void pieces.push(piece),
    onFrame: () => {
      frames.push(Buffer.concat(pieces));
      pieces = [];
    },
  });
  const page = await newPage();
  try {
    await page.goto(server.url);
    expect(await page.evaluate(() => window.exportFrames())).toEqual({});
  } finally {
    await page.close();
    await server.close();
  }
  return frames;
}

/** The starter's character with a picture on it. It has no texture coordinates, so it gets one color. */
const red = png(4, 4, [255, 0, 0]);
const painted = (picture = red, way: "data" | "inside" = "inside") =>
  robot((gltf, byteOffset) => {
    const uri = `data:image/png;base64,${picture.toString("base64")}`;
    const view = gltf.bufferViews.push({ buffer: 0, byteOffset, byteLength: picture.length }) - 1;
    gltf.images = [
      { name: "Skin", ...(way === "data" ? { uri } : { bufferView: view, mimeType: "image/png" }) },
    ];
    gltf.textures = [{ source: 0 }];
    for (const material of gltf.materials) {
      material.pbrMetallicRoughness = { baseColorTexture: { index: 0 }, metallicFactor: 0 };
    }
  }, picture);
const count = (pixels: Buffer, matches: (r: number, g: number, b: number) => boolean) => {
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (matches(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!)) sum++;
  }
  return sum;
};
const isRed = (r: number, g: number, b: number) => r > 200 && g < 60 && b < 60;
describe("the picture", () => {
  it.each(["9x16", "16x9"] as const)(
    "is the same as in an export, also after many changes, in %s",
    async (format) => {
      const { scene: starter, timing } = await loadScene(await project());
      const files = { "assets/robot.glb": await robot(), "a.png": png(40, 20) };
      const plane: Partial<SceneNode> = { type: "shape", space: "3d", shape: "plane", size: [1, 1, 1] };
      const film: Scene = {
        ...starter,
        fps: 1,
        nodes: [
          ...starter.nodes,
          { id: "photo", type: "image", space: "3d", src: "a.png", position: [0.5, 1, 0.5], opacity: 0.7 },
          { id: "photo2", type: "image", space: "3d", src: "a.png", position: [0.7, 1.2, 0.5], opacity: 0.7 },
          { id: "wall", ...plane, position: [-0.6, 1, 0.5], color: "#ff0000" } as SceneNode,
          { id: "wall2", ...plane, position: [-0.4, 1.2, 0.5], color: "#00ff00" } as SceneNode,
        ],
      };
      const wanted = await exported(film, timing, format, new Map(Object.entries(files)));

      const stage = await open(format, { files });
      // Another order, another text and fewer objects first.
      const other = film.nodes
        .toReversed()
        .filter(({ id }) => id !== "photo")
        .map((node) => (node.type === "text" ? { ...node, text: "Before" } : node));
      expect(await stage.load({ ...film, nodes: other }, timing)).toEqual({ problems: [] });
      await stage.pixels(1.5);
      expect(await stage.load(film, timing)).toEqual({ problems: [] });
      for (const [i, frame] of wanted.entries()) {
        expect((await stage.pixels(i)).equals(frame), `second ${i}`).toBe(true);
      }
      expect(stage.requests.toSorted()).toEqual(["/a.png", "/assets/robot.glb"]);
    },
    60_000,
  );

  it("shows changed values at once, at the same moment, without loading a file again", async () => {
    const stage = await open("9x16", { files: { "robot.glb": await robot() } });
    const film = (x: number) =>
      scene([hero(), rect({ position: [x, 0] })], {
        animations: [
          {
            node: "n1",
            property: "opacity",
            source: "keys",
            keys: [
              { time: 0, value: 0, ease: "linear" },
              { time: 1, value: 1, ease: "linear" },
            ],
          },
        ],
      });
    await stage.load(film(0));
    expect(count(await stage.pixels(0), isRed)).toBe(0);
    await stage.pixels(1);
    // Asked in the same step, so nothing was waited for.
    const [left] = await stage.page.evaluate((next) => {
      void window.stage.load(next, null);
      return window.stage.boundsOf("n1")!.corners[0]!;
    }, film(0.5));
    expect(left).toBeCloseTo(0.75 - 0.1, 5);
    expect(count(await stage.pixels(film(0.4)), isRed)).toBeGreaterThan(1000);
    expect(stage.requests).toEqual(["/robot.glb"]);
  });

  it("shows only the newest of several changes", async () => {
    const stage = await open("9x16", { files: { "robot.glb": await robot(), "a.png": png(4, 4) } });
    await stage.load(scene([rect()]));
    const ids = await stage.page.evaluate(
      async (scenes) => {
        await Promise.all(scenes.map((next) => window.stage.load(next, null)));
        return [window.stage.boundsOf("n0"), window.stage.boundsOf("n1"), window.stage.pick(0.5, 0.5)];
      },
      [
        scene([rect(), hero()]),
        scene([rect({ position: [0.5, 0] }), hero(), { type: "image", src: "a.png" }]),
        scene([rect({ position: [0, 0.5] })]),
      ],
    );
    expect(ids[1]).toBeNull();
    expect(ids[2]).toEqual([]);
    // Files that no scene needs any more are let go, and can be loaded again.
    expect(await stage.load(scene([rect(), hero()]))).toEqual({ problems: [] });
    expect(await stage.boundsOf("n1")).not.toBeNull();
  });

  it("shows one character twice, each in its own pose", async () => {
    const stage = await open("16x9", { files: { "robot.glb": await robot() } });
    const [left, right] = [hero({ position: [-1, 0, 0] }), hero({ position: [1, 0, 0], idle: "Dance" })];
    await stage.load(scene([left, right]));
    const both = await stage.pixels(1);
    expect(await stage.pick(0.31, 0.5)).toEqual(["n0"]);
    expect(await stage.pick(0.69, 0.5)).toEqual(["n1"]);
    // Removing the first one keeps the second as it is.
    await stage.load(scene([right]));
    const one = await stage.pixels(1);
    const [width] = SIZES["16x9"];
    const half = (pixels: Buffer) =>
      Buffer.concat(
        Array.from({ length: 1080 }, (_, y) =>
          pixels.subarray((y * width + width / 2) * 4, (y + 1) * width * 4),
        ),
      );
    expect(half(one).equals(half(both))).toBe(true);
    expect(one.equals(both)).toBe(false);
  });

  it("comes back after the graphics card was lost", async () => {
    const stage = await open("9x16", { files: { "robot.glb": await painted(), "a.png": png(4, 4) } });
    await stage.load(
      scene([hero(), { type: "image", src: "a.png", scale: 0.2 }, { type: "text", text: "Hi" }]),
    );
    const before = await stage.pixels(1);
    const after = await stage.page.evaluate(async () => {
      const canvas = document.querySelector("canvas")!;
      const lose = canvas.getContext("webgl2")!.getExtension("WEBGL_lose_context")!;
      const happened = (name: string) =>
        new Promise((resolve) => canvas.addEventListener(name, resolve, { once: true }));
      const lost = happened("webglcontextlost");
      lose.loseContext();
      await lost;
      // Playing goes on meanwhile.
      window.stage.draw(1);
      const restored = happened("webglcontextrestored");
      setTimeout(() => lose.restoreContext());
      await restored;
    });
    expect(after).toBeUndefined();
    expect((await stage.pixels(1)).equals(before)).toBe(true);
  });
});

describe("files that cannot be shown", () => {
  it.each(["inside", "data"] as const)("shows the picture inside a character (%s)", async (way) => {
    const stage = await open("9x16", { files: { "robot.glb": await painted(red, way) } });
    expect(await stage.load(scene([hero()]))).toEqual({ problems: [] });
    const reddish = count(await stage.pixels(0), (r, g, b) => r > 60 && r > g * 2 && r > b * 2);
    expect(reddish).toBeGreaterThan(5000);
  });

  it.each([
    ["damaged", Buffer.from("no picture"), ALLOWED],
    ["blocked", red, `${RULES}img-src 'self'; connect-src 'self'`],
  ])("names a %s picture inside a character, and draws the rest", async (_, picture, policy) => {
    const stage = await open("9x16", { files: { "robot.glb": await painted(picture) }, policy });
    const { problems } = await stage.load(scene([hero(), rect()]));
    expect(problems).toMatchObject([
      {
        code: "ASSET_UNSUPPORTED",
        message: 'The character "robot.glb" has a picture that cannot be shown: "Skin".',
      },
    ]);
    const pixels = await stage.pixels(0);
    expect(count(pixels, isRed)).toBeGreaterThan(1000);
    // Only the red square and the background, so nothing is white.
    expect(count(pixels, (r, g, b) => r > 100 && g > 100 && b > 100)).toBe(0);
    expect(await stage.boundsOf("n0")).toBeNull();
  });

  it("names every missing file once, and draws the rest", async () => {
    const stage = await open();
    const image: Partial<SceneNode> = { type: "image", src: "gone.png" };
    const { problems } = await stage.load(scene([image, image, hero(), rect()]));
    expect(problems.map(({ message }) => message)).toEqual([
      'The image "gone.png" could not be loaded.',
      'The character "robot.glb" could not be loaded.',
    ]);
    expect(count(await stage.pixels(0), isRed)).toBeGreaterThan(1000);
    // A change of values reports them again, without trying again.
    expect((await stage.load(scene([image, image, hero(), rect({ opacity: 0.5 })]))).problems).toEqual(
      problems,
    );
    expect(stage.requests.length).toBe(2);
  });

  it("explains a browser without WebGL 2", async () => {
    const stage = await open();
    const message = await stage.page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.getContext("2d");
      return window
        .createStage(canvas, { format: "9x16", fileUrl: String })
        .catch((error: Error) => error.message);
    });
    expect(message).toContain("WEBGL_UNAVAILABLE");
  });
});
