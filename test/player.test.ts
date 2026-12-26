import { promises as fs } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { loadScene, type Scene, type SceneNode, type TimingMap } from "../src/index.js";
import { find, useBrowser } from "./browser.js";
import { project, robot } from "./helpers.js";

const { open, requests } = useBrowser();
const scene = (nodes: Partial<SceneNode>[], more: Partial<Scene> = {}): Scene => ({
  version: 1,
  duration: 2,
  fps: 30,
  background: "#102030",
  nodes: nodes.map((node, i) => ({ id: `n${i}`, type: "shape", space: "2d", ...node }) as SceneNode),
  animations: [],
  framing: {},
  ...more,
});
const rect = (more: Partial<SceneNode>): Partial<SceneNode> => ({ shape: "rect", color: "#ff0000", ...more });
const isRed = (r: number, g: number, b: number) => r > 200 && g < 60 && b < 60;
const isLight = (r: number, g: number, b: number) => r > 180 && g > 180 && b > 180;

/** A PNG with a red left half and a green right half. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = [
    0,
    ...Array.from({ length: width }, (_, x) => (x < width / 2 ? [255, 0, 0] : [0, 255, 0])).flat(),
  ];
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.from(row)));
  const parts = [chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))];
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), ...parts]);
}

describe("2D drawing", () => {
  it("shows exact colors, with later nodes on top", async () => {
    const { draw } = await open(
      scene([rect({ size: [1, 1] }), rect({ size: [0.5, 0.5], color: "#7c9cff" })]),
    );
    const frame = await draw(0);
    expect(frame.at(-0.9, 0.9)).toEqual([0x10, 0x20, 0x30]);
    expect(frame.at(0.4, 0)).toEqual([255, 0, 0]);
    expect(frame.at(0, 0)).toEqual([0x7c, 0x9c, 0xff]);
  });

  it("places by the frame and sizes by its shorter side, in both formats", async () => {
    const circle = scene([rect({ shape: "circle", position: [0.5, 0.5], size: [0.4, 0.4] })]);
    for (const [format, width, height] of [
      ["9x16", 180, 320],
      ["16x9", 320, 180],
    ] as const) {
      const { draw } = await open(circle, null, { format, width, height });
      const box = find(await draw(0), isRed);
      // 0.4 of 90 pixels, half of the shorter side.
      expect(Math.abs(box.width - 36)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.height - 36)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.left + box.width / 2 - width * 0.75)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.top + box.height / 2 - height * 0.25)).toBeLessThanOrEqual(1);
      expect(box.count / (box.width * box.height)).toBeCloseTo(Math.PI / 4, 1);
    }
  });

  it("applies rotation, scale, opacity and visibility", async () => {
    const { draw } = await open(
      scene([
        rect({ size: [1, 0.2], rotation: [0, 0, 90], scale: 0.5, position: [0, 0.5] }),
        rect({ size: [0.4, 0.4], opacity: 0.5, position: [0, -0.5] }),
        rect({ size: [2, 2], visible: false }),
      ]),
    );
    const frame = await draw(0);
    const box = find(frame, isRed);
    expect([box.width, box.height]).toEqual([9, 45].map((n) => expect.closeTo(n, -0.5)));
    expect(frame.at(0, -0.5).map((v, i) => Math.abs(v - [136, 16, 24][i]!) <= 1)).toEqual([true, true, true]);
  });

  it("moves, turns, fades and hides a group as one", async () => {
    const group = (more: Partial<SceneNode>) =>
      scene([
        rect({ parent: "inner", position: [0.5, 0], size: [0.2, 0.2] }),
        { id: "inner", type: "group", parent: "outer", rotation: [0, 0, 90], opacity: 0.5 },
        { id: "outer", type: "group", position: [0, 0.5], scale: 0.5, opacity: 0.5, ...more },
      ]);
    // Up 0.5 of the frame, then 0.5 · 0.5 units up inside the turned group.
    const { draw } = await open(group({}));
    const frame = await draw(0);
    const box = find(frame, (r) => r > 60);
    expect(box.left + box.width / 2).toBeCloseTo(90, -0.5);
    expect(box.top + box.height / 2).toBeCloseTo(80 - 22.5, -0.5);
    expect(box.width).toBeCloseTo(9, -0.5);
    expect(Math.abs(frame.data[(57 * 180 + 90) * 4]! - (16 * 0.75 + 255 * 0.25))).toBeLessThanOrEqual(1);
    const hidden = await open(group({ visible: false }));
    expect(find(await hidden.draw(0), (r) => r > 60).count).toBe(0);
  });

  it("draws text with the font inside the player", async () => {
    const text = (more: Partial<SceneNode>) =>
      scene([{ type: "text", text: "Olá, Łódź!", textSize: 0.3, color: "#ffffff", ...more }]);
    const box = async (more: Partial<SceneNode>) => find(await (await open(text(more))).draw(0), isLight);
    const center = await box({});
    expect(center.count).toBeGreaterThan(200);
    expect(center.left + center.width / 2).toBeCloseTo(90, -1);
    expect((await box({ align: "left" })).left).toBeCloseTo(90, -1);
    expect((await box({ align: "right" })).right).toBeCloseTo(90, -1);
    const lines = await box({ text: "Olá\nŁódź" });
    expect(lines.height).toBeGreaterThan(center.height * 1.5);
    const { page } = await open(text({}));
    expect(
      await page.evaluate(() =>
        [...document.fonts].map((font) => [font.family.replaceAll('"', ""), font.status]),
      ),
    ).toEqual([
      ["Flipbook Inter", "loaded"],
      ["Flipbook Inter", "loaded"],
    ]);
  });

  it("draws images in their own shape or a chosen size", async () => {
    const images = { "assets/a.png": png(40, 20) };
    const image: Partial<SceneNode> = { type: "image", src: "assets/a.png", scale: 0.5 };
    const natural = await (await open(scene([image]), null, { images })).draw(0);
    expect([natural.at(-0.3, 0), natural.at(0.3, 0)]).toEqual([
      [255, 0, 0],
      [0, 255, 0],
    ]);
    const red = find(natural, isRed);
    expect([red.width, red.height]).toEqual([45, 45].map((n) => expect.closeTo(n, -0.5)));
    const tall = await (await open(scene([{ ...image, size: [0.4, 2] }]), null, { images })).draw(0);
    expect(find(tall, isRed)).toMatchObject({
      width: expect.closeTo(9, -0.5),
      height: expect.closeTo(90, -0.5),
    });
    await expect(open(scene([image]))).rejects.toThrow('The image "assets/a.png" could not be loaded.');
  });
});

const assets = async () => ({ "assets/robot.glb": await robot() });

describe("3D drawing", () => {
  const camera = { position: [0, 0, 5], lookAt: [0, 0, 0], fov: 2 * Math.atan(1 / 5) * (180 / Math.PI) };
  // This camera shows two meters from top to bottom.
  const view = { "9x16": { camera, nodes: {} } };
  const bright: Partial<SceneNode> = { type: "light", space: "3d", kind: "ambient", intensity: Math.PI };

  it("shows shapes in meters, with near ones in front and 2D over them", async () => {
    const plane = { shape: "plane", space: "3d" } as const;
    const { draw } = await open(
      scene(
        [
          rect({ size: [0.2, 0.2], color: "#0000ff" }),
          rect({ ...plane, size: [1, 1, 1], position: [0, 0, 0] }),
          rect({ ...plane, size: [4, 4, 1], position: [0, 0, -1], color: "#00ff00" }),
          bright,
        ],
        { framing: view },
      ),
    );
    const frame = await draw(0);
    const near = (color: number[], wanted: number[]) =>
      expect(Math.max(...color.map((value, i) => Math.abs(value - wanted[i]!)))).toBeLessThanOrEqual(2);
    near(frame.at(0, 0), [0, 0, 255]);
    near(frame.at(0.5, 0), [255, 0, 0]);
    near(frame.at(0, 0.8), [0, 255, 0]);
    expect(find(frame, isRed)).toMatchObject({
      width: expect.closeTo(160, -0.5),
      height: expect.closeTo(160, -0.5),
    });
  });

  it("lights, fades and hides", async () => {
    const ball: Partial<SceneNode> = { shape: "sphere", space: "3d", color: "#ffffff" };
    const level = async (nodes: Partial<SceneNode>[]) =>
      (await (await open(scene(nodes, { framing: view, background: "#000000" }))).draw(0)).at(0, 0)[0]!;
    const light = (intensity: number) => ({ ...bright, intensity });
    expect(await level([ball])).toBeGreaterThan(100);
    expect(await level([ball, light(0)])).toBe(0);
    expect(await level([ball, light(2)])).toBeGreaterThan(await level([ball, light(0.5)]));
    const faded = await level([{ ...ball, opacity: 0.5 }, bright]);
    expect(Math.abs(faded - 128)).toBeLessThanOrEqual(2);
    expect(await level([{ ...ball, visible: false }, bright])).toBe(0);
  });
});

describe("characters", () => {
  const hero = (animations: object[], more: Partial<SceneNode> = {}) =>
    scene([{ type: "character", space: "3d", src: "assets/robot.glb", scale: 0.42, ...more }], {
      animations: animations.map((item) => ({
        node: "n0",
        source: "beat",
        every: 1,
        offset: 0,
        ...item,
      })) as [],
    });
  const beats = (...times: number[]): TimingMap => ({
    version: 1,
    duration: 4,
    audio: { file: "track.wav", sampleRate: 48000, sha256: "" },
    beats: times.map((time, index) => ({ index, time, bar: 0, beat: index })),
    notes: [],
    energy: { rate: 1, mix: [], parts: {} },
  });
  const isRobot = (r: number, _: number, b: number) => r > b + 40;
  const show = async (film: Scene, timing: TimingMap | null = null) =>
    open(film, timing, { images: await assets() });

  it("appears with its materials", async () => {
    const { draw } = await show(hero([]));
    expect(find(await draw(0), isRobot).count).toBeGreaterThan(1500);
    const faded = await show(hero([], { opacity: 0 }));
    expect(find(await faded.draw(0), isRobot).count).toBe(0);
  });

  it("starts a clip on its beats, and again on the next", async () => {
    const jump = hero([{ clip: "Jump" }], { idle: "Idle" });
    const { draw } = await show(jump, beats(1, 2.5));
    const top = async (time: number) => find(await draw(time), isRobot).top;
    const still = await top(0.9);
    // Higher on the screen is a smaller number.
    expect(await top(1.35)).toBeLessThan(still - 15);
    expect(Math.abs((await top(2.4)) - still)).toBeLessThanOrEqual(6);
    expect(await top(2.85)).toBeLessThan(still - 15);
  });

  it("blends from one movement to the next without a jump", async () => {
    const film = hero(
      [
        { clip: "Wave", offset: 0, every: 2 },
        { clip: "Jump", offset: 1, every: 2 },
      ],
      { idle: "Idle" },
    );
    const { draw } = await show(film, beats(0.5, 1.3));
    const difference = async (a: number, b: number) => {
      const [one, two] = [(await draw(a)).data, (await draw(b)).data];
      return one.reduce((sum, value, i) => sum + Number(Math.abs(value - two[i]!) > 30), 0);
    };
    const wholeMove = await difference(0.4, 1.29);
    for (const change of [0.5, 1.3]) {
      expect(await difference(change - 0.002, change + 0.002)).toBeLessThan(wholeMove / 10);
    }
  });

  it("shows the same pose at a time, whatever was drawn before", async () => {
    const film = hero(
      [
        { clip: "Wave", every: 2 },
        { clip: "Jump", every: 2, offset: 1 },
      ],
      { idle: "Dance" },
    );
    const times = [0, 0.52, 0.9, 1.33, 1.6, 2.04, 3.9];
    const first = await show(film, beats(0.5, 1.3, 2));
    const frames = [];
    for (const time of times) frames.push((await first.draw(time)).data);
    const second = await show(film, beats(0.5, 1.3, 2));
    for (const i of [6, 2, 4, 0, 5, 1, 3]) {
      expect((await second.draw(times[i]!)).data.equals(frames[i]!), `time ${times[i]}`).toBe(true);
    }
    expect(new Set(frames.map((frame) => frame.toString("base64"))).size).toBe(times.length);
  });

  it("names a character that cannot be loaded", async () => {
    await expect(open(hero([]))).rejects.toThrow('The character "assets/robot.glb" could not be loaded.');
  });
});

describe("the starter", () => {
  it("moves on the beat", async () => {
    const { scene: starter, timing } = await loadScene(await project());
    const { draw } = await open(starter, timing, { width: 540, height: 960, images: await assets() });
    const size = async (time: number) =>
      find(await draw(time), (r, g, b) => r === 0x7c && g === 0x9c && b === 0xff).width;
    const [before, onBeat, after] = [await size(14 / 30), await size(0.5), await size(0.9)];
    expect(onBeat).toBeGreaterThan(before * 1.25);
    expect(after).toBeCloseTo(32, -0.5);
  });

  it("draws the same frames in any order", async () => {
    const { scene: starter, timing } = await loadScene(await project());
    const times = [0, 0.1, 0.5, 0.8, 1.7, 3, 7.9];
    const forward = await open(starter, timing, { images: await assets() });
    const frames = [];
    for (const time of times) frames.push((await forward.draw(time)).data);
    const other = await open(starter, timing, { images: await assets() });
    for (const i of [3, 6, 0, 5, 1, 4, 2]) {
      expect((await other.draw(times[i]!)).data.equals(frames[i]!), `time ${times[i]}`).toBe(true);
    }
    expect(new Set(frames.map((frame) => frame.toString("base64"))).size).toBe(times.length);
  });

  it("loads nothing from the internet", async () => {
    expect(new Set(requests)).toEqual(new Set(["/", "/player.js", "/assets/a.png", "/assets/robot.glb"]));
    const text = await fs.readFile(path.join(await project(), "main.scene.yml"), "utf8");
    expect(text).not.toMatch(/three|mesh|webgl/i);
  });
});
