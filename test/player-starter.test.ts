import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadScene } from "../src/index.js";
import { assets, find, isLight, useBrowser } from "./browser.js";
import { project } from "./helpers.js";

const { open, requests } = useBrowser();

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

  const formats = [
    ["9x16", 180, 320],
    ["16x9", 320, 180],
  ] as const;
  const cases = (["chosen", "matched", "default"] as const).flatMap((kind) =>
    formats.map((size) => [kind, ...size] as const),
  );
  it.each(cases)(
    "shows its main objects whole with a %s camera in %s",
    async (kind, format, width, height) => {
      const { scene: starter, timing } = await loadScene(await project());
      const other = format === "9x16" ? "16x9" : "9x16";
      const framing = { chosen: starter.framing, matched: { [other]: starter.framing[other] }, default: {} }[
        kind
      ];
      const film = { ...starter, framing };
      const { draw } = await open(film, timing, { format, width, height, images: await assets() });
      // Standing still, and at the top of a jump.
      for (const time of [1, 4.35]) {
        const hero = find(await draw(time), (r, g, b) => r > b + 40 && r > g);
        expect(hero.height).toBeGreaterThan(height * 0.2);
        expect(Math.min(hero.left, hero.top)).toBeGreaterThan(0);
        expect(hero.right).toBeLessThan(width - 1);
        expect(hero.bottom).toBeLessThan(height - 1);
      }
      const title = find(await draw(1), isLight);
      expect(title.count).toBeGreaterThan(50);
      expect(title.left).toBeGreaterThan(0);
      expect(title.right).toBeLessThan(width - 1);
    },
  );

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
    expect(new Set(requests)).toEqual(new Set(["/", "/player.js", "/assets/robot.glb"]));
    const text = await fs.readFile(path.join(await project(), "main.scene.yml"), "utf8");
    expect(text).not.toMatch(/three|mesh|webgl/i);
  });
});
