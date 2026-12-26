import { describe, expect, it } from "vitest";
import type { Scene, SceneNode, TimingMap } from "../src/index.js";
import { assets, find, scene, useBrowser } from "./browser.js";

const { open } = useBrowser();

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
