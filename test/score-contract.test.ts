import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readTiming } from "../src/timing.js";
import { tempDir } from "./helpers.js";

/** Real output of flipbook-score. Its README names the version it came from. */
async function example(): Promise<string> {
  const dir = await tempDir();
  await fs.cp("test/fixtures/score", dir, { recursive: true });
  return dir;
}

describe("files made by flipbook-score", () => {
  it("are read as they are", async () => {
    const dir = await example();
    const { timing } = await readTiming(dir, path.join(dir, "beats.json"));
    expect(timing).toMatchObject({
      version: 1,
      duration: 1,
      audio: { file: "track.wav", sampleRate: 48000 },
    });
    expect(timing.beats.map(({ index, bar, beat }) => [index, bar, beat])).toEqual([
      [0, 0, 0],
      [1, 0, 1],
      [2, 1, 0],
      [3, 1, 1],
    ]);
    expect(new Set(timing.notes.map((note) => note.part))).toEqual(new Set(["lead", "bass"]));
    expect(timing.energy.mix).toHaveLength(timing.energy.rate * timing.duration);
    expect(Object.keys(timing.energy.parts).sort()).toEqual(["bass", "lead"]);
  });

  it("are refused when the audio changed", async () => {
    const dir = await example();
    const file = path.join(dir, "track.wav");
    const wav = await fs.readFile(file);
    wav[1000]! ^= 1;
    await fs.writeFile(file, wav);
    await expect(readTiming(dir, path.join(dir, "beats.json"))).rejects.toMatchObject({
      issues: [{ code: "TIMING_MISMATCH", path: "audio.sha256" }],
    });
  });
});
