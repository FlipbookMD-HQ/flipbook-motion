import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate, loadScene, type Animation, type Scene, type TimingMap } from "../src/index.js";
import { project } from "./helpers.js";

const FPS = 30;
const scene = (animations: Animation[], more: Partial<Scene> = {}): Scene => ({
  version: 1,
  duration: 4,
  fps: FPS,
  background: "#000000",
  nodes: [
    { id: "dot", type: "shape", space: "2d", shape: "circle", color: "#ff0000", scale: 3 },
    { id: "hero", type: "character", space: "3d", src: "a.glb" },
  ],
  animations,
  framing: {},
  ...more,
});
const timing: TimingMap = {
  version: 1,
  duration: 4,
  audio: { file: "track.wav", sampleRate: 48000, sha256: "" },
  beats: [0, 0.5, 1, 1.5, 2, 2.5].map((time, index) => ({ index, time, bar: index >> 2, beat: index % 4 })),
  notes: [
    { part: "lead", time: 0.25, duration: 0.1, pitch: 60, velocity: 1 },
    { part: "bass", time: 0.75, duration: 0.1, pitch: 40, velocity: 1 },
    { part: "lead", time: 1.234, duration: 0.1, pitch: 62, velocity: 1 },
  ],
  energy: { rate: 2, mix: [0, 1, 0.5, 0], parts: { lead: [1, 1, 1, 1] } },
};
const dot = (animations: Animation[], time: number, track: TimingMap | null = timing) =>
  evaluate(scene(animations), track, time, "9x16").nodes[0]!;
const pulse = (more: object): Animation =>
  ({
    node: "dot",
    property: "scale",
    source: "beat",
    every: 1,
    offset: 0,
    from: 2,
    to: 1,
    length: 0.2,
    ease: "linear",
    ...more,
  }) as Animation;

describe("evaluate", () => {
  it("starts on the beat, moves to its goal and stays there", () => {
    const at = (time: number) => dot([pulse({})], time).scale;
    expect([at(0), at(0.1), at(0.2), at(0.49), at(0.5)]).toEqual([2, 1.5, 1, 1, 2]);
  });

  it("follows every and offset", () => {
    const at = (time: number) => dot([pulse({ every: 2, offset: 1 })], time).scale;
    expect([at(0), at(0.5), at(1), at(1.5), at(2)]).toEqual([1, 2, 1, 2, 1]);
  });

  it("follows the notes of one part, or of all", () => {
    const hits = (part?: string) => {
      const animation = pulse({ source: "note", part, length: 0.001 });
      const frames = Array.from({ length: 60 }, (_, frame) => frame);
      return frames.filter((frame) => dot([animation], frame / FPS).scale === 2);
    };
    // Each note starts on its nearest frame, even though it is shorter than one.
    expect(hits("lead")).toEqual([8, 37]);
    expect(hits("bass")).toEqual([23]);
    expect(hits()).toEqual([8, 23, 37]);
  });

  it("follows energy smoothly", () => {
    const at = (time: number) =>
      dot([{ node: "dot", property: "opacity", source: "energy", part: "mix", from: 0, to: 1 }], time)
        .opacity;
    expect([at(0), at(0.25), at(0.5), at(0.75), at(1), at(9)]).toEqual([0, 0, 0.5, 1, 0.75, 0]);
  });

  it("moves between keys with easing", () => {
    const keys = [
      { time: 1, value: [0, 0], ease: "linear" as const },
      { time: 2, value: [1, -1], ease: "out" as const },
      { time: 3, value: [0, 0], ease: "in-out" as const },
    ];
    const at = (time: number) =>
      dot([{ node: "dot", property: "position", source: "keys", keys }], time, null).position;
    expect([at(0), at(1), at(1.5), at(2), at(2.5), at(9)]).toEqual([
      [0, 0],
      [0, 0],
      [0.875, -0.875],
      [1, -1],
      [0.5, -0.5],
      [0, 0],
    ]);
  });

  it("blends colors", () => {
    const color = pulse({ property: "color", from: "#ffffff", to: "#ff0080" });
    expect(dot([color], 0.1).color).toBe("#ff80c0");
  });

  it("uses the scene's own values without a track or an animation", () => {
    expect(dot([pulse({})], 1, null).scale).toBe(3);
    expect(dot([], 1)).toEqual({
      id: "dot",
      position: [0, 0],
      rotation: [0, 0, 0],
      scale: 3,
      opacity: 1,
      visible: true,
      color: "#ff0000",
    });
  });

  it("plays the clip that started last", () => {
    const clip = (name: string, offset: number) =>
      ({ node: "hero", source: "beat", every: 4, offset, clip: name }) as Animation;
    const at = (time: number) =>
      evaluate(scene([clip("Jump", 1), clip("Wave", 3)]), timing, time, "9x16").nodes[1]!.clip;
    expect([at(0), at(0.75), at(1.5), at(2.75)]).toEqual([
      undefined,
      { name: "Jump", time: 0.25 },
      { name: "Wave", time: 0 },
      { name: "Jump", time: 0.25 },
    ]);
  });

  it("knows which clip was interrupted, and repeats the idle one", () => {
    const clip = { node: "hero", source: "beat", every: 2, offset: 0, clip: "Jump" } as Animation;
    const film = scene([clip]);
    film.nodes[1]!.idle = "Idle";
    expect(evaluate(film, timing, 1.25, "9x16").nodes[1]).toMatchObject({
      clip: { name: "Jump", time: 0.25 },
      clipBefore: { name: "Jump", time: 1.25 },
      idle: { name: "Idle", time: 1.25 },
    });
    expect(evaluate(film, timing, 0.5, "9x16").nodes[1]!.clipBefore).toBeUndefined();
  });

  describe("camera", () => {
    const camera = { position: [1, 2, 3], lookAt: [0, 0, 0], fov: 50 };
    const cameras = (framing: Scene["framing"]) =>
      (["9x16", "16x9"] as const).map((format) => evaluate(scene([], { framing }), null, 0, format).camera);
    /** Half the width and height that a camera sees at one meter. */
    const sees = (fov: number, aspect: number) => {
      const up = Math.tan((fov * Math.PI) / 360);
      return [up * aspect, up];
    };

    it("belongs to one format only", () => {
      const other = { ...camera, position: [9, 9, 9] };
      const before = cameras({ "9x16": { camera, nodes: {} }, "16x9": { camera: other, nodes: {} } });
      expect(before).toEqual([camera, other]);
      const after = cameras({
        "9x16": { camera: { ...camera, fov: 20 }, nodes: {} },
        "16x9": { camera: other, nodes: {} },
      });
      expect(after[1]).toEqual(other);
    });

    it("of 9x16 also shows all of its view in 16x9", () => {
      expect(cameras({ "9x16": { camera, nodes: {} } })).toEqual([camera, camera]);
    });

    it.each([
      ["of 16x9", { "16x9": { camera, nodes: {} } }],
      ["by default", {}],
    ])("%s keeps the middle square in 9x16", (_, framing) => {
      const [tall, wide] = cameras(framing);
      expect(tall).toEqual({ ...wide, fov: expect.any(Number) });
      expect(sees(tall!.fov, 9 / 16)[0]).toBeCloseTo(sees(wide!.fov, 16 / 9)[1]!, 9);
    });

    it("stays valid when a very wide camera is adjusted", () => {
      expect(cameras({ "16x9": { camera: { ...camera, fov: 170 }, nodes: {} } })[0]!.fov).toBeLessThan(180);
    });
  });

  it("applies the layout of each format", () => {
    const framed = scene([pulse({})], {
      framing: { "16x9": { nodes: { dot: { position: [0.5, 0], scale: 0.5, visible: false } } } },
    });
    expect(evaluate(framed, timing, 0, "9x16").nodes[0]).toMatchObject({
      position: [0, 0],
      scale: 2,
      visible: true,
    });
    expect(evaluate(framed, timing, 0, "16x9").nodes[0]).toMatchObject({
      position: [0.5, 0],
      scale: 1,
      visible: false,
    });
  });

  it("shows a change to the shared scene in both formats", () => {
    const framed = scene([], {
      framing: { "9x16": { nodes: { dot: { scale: 2 } } }, "16x9": { nodes: {} } },
    });
    framed.nodes[0]!.color = "#00ff00";
    framed.nodes[0]!.scale = 5;
    const states = (["9x16", "16x9"] as const).map((format) => evaluate(framed, timing, 0, format).nodes[0]);
    expect(states).toEqual([
      expect.objectContaining({ color: "#00ff00", scale: 10 }),
      expect.objectContaining({ color: "#00ff00", scale: 5 }),
    ]);
  });

  it("does not depend on order or on earlier calls", () => {
    const all = [pulse({}), pulse({ property: "color", from: "#ffffff", to: "#000000", source: "note" })];
    const times = Array.from({ length: 100 }, (_, i) => i / FPS);
    const forward = times.map((time) => dot(all, time));
    const backward = times.toReversed().map((time) => dot(all, time));
    expect(backward.toReversed()).toEqual(forward);
  });
});

describe("scene links", () => {
  it("names both animations that change one value", async () => {
    const dir = await project();
    const file = path.join(dir, "main.scene.yml");
    const text = await fs.readFile(file, "utf8");
    const extra = "  - { target: pulse.scale, keys: [{ time: 0, value: 1 }] }\n\nframing:";
    await fs.writeFile(file, text.replace("\nframing:", extra));
    await expect(loadScene(dir)).rejects.toMatchObject({
      issues: [
        { code: "SCENE_INVALID", message: 'animations[3] and animations[6] both change "pulse.scale".' },
      ],
    });
  });

  it("follows a new timing map without changes to the scene", async () => {
    const { scene: starter, timing: track } = await loadScene(await project());
    const starts = (map: TimingMap) => {
      const frames = Array.from({ length: 60 }, (_, frame) => frame);
      return frames.filter(
        (frame) =>
          evaluate(starter, map, frame / FPS, "9x16").nodes.find(({ id }) => id === "pulse")!.scale === 1.3,
      );
    };
    expect(starts(track!)).toEqual([0, 15, 30, 45]);
    const slower = { ...track!, beats: track!.beats.map((beat) => ({ ...beat, time: beat.time * 1.5 })) };
    expect(starts(slower)).toEqual([0, 23, 45]);
  });
});
