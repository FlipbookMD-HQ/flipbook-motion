import { describe, expect, it } from "vitest";
import type { SceneNode, TimingMap } from "../src/index.js";
import { SIZES } from "../src/sizes.js";
import { scene } from "./browser.js";
import { robot } from "./helpers.js";
import { hero, rect, useStage } from "./stage-page.js";

const { open } = useStage();

const near = (values: number[], digits = 4) => values.map((value) => expect.closeTo(value, digits));
/** Shows two meters from top to bottom, from five meters away. */
const camera = { position: [0, 0, 5], lookAt: [0, 0, 0], fov: 2 * Math.atan(1 / 5) * (180 / Math.PI) };
const framing = { "9x16": { camera, nodes: {} }, "16x9": { camera, nodes: {} } };

describe.each(["9x16", "16x9"] as const)("the pointer in %s", (format) => {
  const [width, height] = SIZES[format];
  const right = width / Math.min(width, height);
  const top = height / Math.min(width, height);

  it("finds what is under it, the front one first", async () => {
    const stage = await open(format);
    const box: Partial<SceneNode> = { space: "3d", shape: "box", size: [0.5, 0.5, 0.5] };
    await stage.load(
      scene(
        [
          { ...box, position: [0, 0, 1] },
          { ...box, position: [0, 0, -1] },
          rect({ size: [0.2, 0.2] }),
          rect({ size: [0.1, 0.1] }),
          rect({ size: [2, 2], visible: false }),
          rect({ size: [2, 2], opacity: 0 }),
          rect({ size: [2, 2], parent: "hidden" }),
          { id: "hidden", type: "group", visible: false },
        ],
        { framing },
      ),
    );
    expect(await stage.pick(0.5, 0.5)).toEqual(["n3", "n2", "n0", "n1"]);
    expect(await stage.pick(0.01, 0.01)).toEqual([]);
  });

  it("measures and drags in 2D, also inside turned and resized groups", async () => {
    const stage = await open(format);
    await stage.load(
      scene([
        rect({ position: [0.5, 0.5] }),
        { id: "outer", type: "group", position: [0.2, -0.3], rotation: [0, 0, 30], scale: 0.5 },
        {
          id: "inner",
          type: "group",
          parent: "outer",
          position: [0.1, 0.4],
          rotation: [0, 0, -75],
          scale: 3,
        },
        rect({ parent: "inner", position: [0.2, 0.1] }),
      ]),
    );
    const bounds = await stage.boundsOf("n0");
    const [w, h] = [0.1 / right, 0.1 / top];
    expect(bounds).toEqual({
      corners: [
        near([0.75 - w, 0.25 - h]),
        near([0.75 + w, 0.25 - h]),
        near([0.75 + w, 0.25 + h]),
        near([0.75 - w, 0.25 + h]),
      ],
      outside: false,
    });
    expect(await stage.drag("n0", [0.25, 0.9])).toEqual(near([-0.5, -0.8]));
    expect(await stage.drag("n0", [0.25, 0.9], "y")).toEqual([0.5, expect.closeTo(-0.8, 4)]);

    const middle = async (id: string) => {
      const { corners } = (await stage.boundsOf(id))!;
      return [0, 1].map((i) => corners.reduce((sum, corner) => sum + corner[i as 0 | 1] / 4, 0));
    };
    const place = async (position: number[]) => {
      await stage.load(
        scene([
          { id: "outer", type: "group", position: [0.2, -0.3], rotation: [0, 0, 30], scale: 0.5 },
          {
            id: "inner",
            type: "group",
            parent: "outer",
            position: [0.1, 0.4],
            rotation: [0, 0, -75],
            scale: 3,
          },
          rect({ parent: "inner", position }),
        ]),
      );
      return middle("n2");
    };
    await place([0.2, 0.1]);
    expect(await place(await stage.drag("n2", [0.3, 0.6]))).toEqual(near([0.3, 0.6]));
    // Along one axis of the turned group: only one value changes, and the way is at a right angle.
    const from = await place([0.2, 0.1]);
    const position = await stage.drag("n2", [0.3, 0.6], "x");
    expect(position[1]).toBe(0.1);
    const to = await place(position);
    const [way, rest] = [
      [(to[0]! - from[0]!) * width, (to[1]! - from[1]!) * height],
      [(0.3 - to[0]!) * width, (0.6 - to[1]!) * height],
    ];
    expect(Math.hypot(...way)).toBeGreaterThan(10);
    expect((way[0]! * rest[0]! + way[1]! * rest[1]!) / Math.hypot(...way) / Math.hypot(...rest)).toBeCloseTo(
      0,
      4,
    );
  });

  it("measures and drags in 3D, also inside turned and resized groups", async () => {
    const stage = await open(format);
    const film = (position: number[]) =>
      scene(
        [
          {
            id: "g",
            type: "group",
            space: "3d",
            position: [0.2, 0.1, -1],
            rotation: [20, 40, 10],
            scale: 1.5,
          },
          { space: "3d", shape: "sphere", size: [0.1, 0.1, 0.1], parent: "g", position },
          { type: "light", space: "3d", kind: "point", position: [0, 0.5, 0] },
          { type: "light", space: "3d", kind: "ambient" },
        ],
        { framing },
      );
    const middle = async () => {
      const [a, , c] = (await stage.boundsOf("n1"))!.corners;
      return [(a![0] + c![0]) / 2, (a![1] + c![1]) / 2];
    };
    await stage.load(film([0.1, 0, 0.2]));
    const free = await stage.drag("n1", [0.4, 0.3]);
    expect(free).toHaveLength(3);
    await stage.load(film(free));
    expect(await middle()).toEqual(near([0.4, 0.3], 2));
    // Dragging to where it is already changes nothing, so its distance to the camera was kept.
    expect(await stage.drag("n1", [0.4, 0.3])).toEqual(near(free));
    for (const [i, axis] of (["x", "y", "z"] as const).entries()) {
      const moved = await stage.drag("n1", [0.6, 0.6], axis);
      expect(moved.filter((_, k) => k !== i)).toEqual(free.filter((_, k) => k !== i));
      expect(moved[i]).not.toBeCloseTo(free[i]!, 2);
    }
    const light = (await stage.boundsOf("n2"))!;
    expect(light.corners[0]).toEqual(near([0.5, 0.25]));
    expect(await stage.boundsOf("n3")).toBeNull();
  });

  it("knows what is outside the frame", async () => {
    const stage = await open(format);
    const outside = async (node: Partial<SceneNode>) => {
      await stage.load(scene([node], { framing }));
      return (await stage.boundsOf("n0"))!.outside;
    };
    expect(await outside(rect({ position: [1, 0] }))).toBe(false);
    expect(await outside(rect({ position: [1.5, 0] }))).toBe(true);
    // The box around this turned bar touches the frame, but the bar does not.
    expect(await outside(rect({ position: [1.4, 1.4], size: [3, 0.02], rotation: [0, 0, -45] }))).toBe(true);
    const ball = { space: "3d", shape: "sphere" } as const;
    expect(await outside({ ...ball, position: [0, 0, 0] })).toBe(false);
    expect(await outside({ ...ball, position: [0, 9, 0] })).toBe(true);
    expect(await outside({ ...ball, position: [0, 0, 8] })).toBe(true);
  });
});

describe("special cases of the pointer", () => {
  it("finds a character while it moves", async () => {
    const stage = await open("9x16", { files: { "robot.glb": await robot() } });
    const film = scene([hero({ position: [0, 0, 0] })], {
      animations: [{ node: "n0", source: "beat", every: 1, offset: 0, clip: "Jump" }],
    });
    const beat = (time: number): TimingMap => ({
      version: 1,
      duration: 4,
      audio: { file: "", sampleRate: 48000, sha256: "" },
      beats: [{ index: 0, time, bar: 0, beat: 0 }],
      notes: [],
      energy: { rate: 1, mix: [], parts: {} },
    });
    await stage.load(film, beat(1));
    const topAt = async (time: number) => {
      await stage.pixels(time);
      return (await stage.boundsOf("n0"))!.corners[0]![1];
    };
    const [still, high] = [await topAt(0.5), await topAt(1.35)];
    expect(high).toBeLessThan(still - 0.02);
    const aim = async () => {
      for (let y = 0; y < 1; y += 0.005) if ((await stage.pick(0.5, y)).length) return y;
      return 1;
    };
    // The place where its head is now, and not where it was.
    const jumping = await aim();
    await stage.pixels(0.5);
    expect(jumping).toBeLessThan((await aim()) - 0.02);
  });

  it("does not move what cannot be moved", async () => {
    const stage = await open("9x16");
    await stage.load(
      scene([
        { id: "flat", type: "group", scale: 0 },
        rect({ parent: "flat", position: [0.1, 0.2] }),
        { type: "group" },
      ]),
    );
    expect(await stage.drag("n1", [0.9, 0.9])).toEqual([0.1, 0.2]);
    expect(await stage.boundsOf("n1")).toMatchObject({ corners: Array(4).fill(near([0.5, 0.5])) });
    expect(await stage.boundsOf("n2")).toBeNull();
    expect(await stage.boundsOf("nobody")).toBeNull();
    expect(await stage.drag("nobody", [0.9, 0.9])).toEqual([]);
    const [deep] = await stage.page.evaluate(
      async (film) => {
        await window.stage.load(film, null);
        // The camera looks along this axis.
        return [window.stage.drag("n0", [0.5, 0.5], "z")];
      },
      scene([{ space: "3d", shape: "box", position: [0, 0, 1] }], { framing }),
    );
    expect(deep).toEqual([0, 0, 1]);
  });
});
