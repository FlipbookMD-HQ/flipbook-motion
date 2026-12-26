import { describe, expect, it } from "vitest";
import { checkProject, loadScene } from "../src/index.js";
import { project, robot, run } from "./helpers.js";

const FILE = "assets/robot.glb";
const check = async (file: Buffer) => (await checkProject(await project({ [FILE]: file }))).errors;

describe("character files", () => {
  it("accepts a character with a skeleton and movements", async () => {
    expect(await check(await robot(() => {}))).toEqual([]);
  });

  it.each([
    ["no skeleton", (g) => delete g.skins, "has no skeleton"],
    [
      "a skeleton nothing uses",
      (g) => g.nodes.forEach((n: object) => delete (n as { skin?: 1 }).skin),
      "has no skeleton",
    ],
    ["no movements", (g) => (g.animations = []), "has no movements"],
    ["Draco", (g) => (g.extensionsUsed = ["KHR_draco_mesh_compression"]), "uses Draco mesh compression"],
    ["Meshopt", (g) => (g.extensionsUsed = ["EXT_meshopt_compression"]), "uses Meshopt compression"],
    ["KTX2", (g) => (g.extensionsUsed = ["KHR_texture_basisu"]), "uses compressed KTX2 textures"],
    ["an unknown extension", (g) => (g.extensionsRequired = ["ACME_magic"]), 'needs "ACME_magic"'],
    ["a separate file", (g) => (g.buffers[0].uri = "robot.bin"), 'needs another file, "robot.bin"'],
    ["a remote image", (g) => (g.images = [{ uri: "https://example.com/a.png" }]), "needs another file"],
    ["missing data", (g) => (g.buffers[0].byteLength += 1000), "is damaged"],
    ["a wrong link", (g) => (g.accessors[0].bufferView = 9999), "is damaged"],
    ["an invalid description", (g) => (g.nodes = 5), "is damaged"],
  ] satisfies [string, NonNullable<Parameters<typeof robot>[0]>, string][])(
    "explains a file with %s",
    async (_, change, message) => {
      expect(await check(await robot(change))).toEqual([
        expect.objectContaining({
          code: "ASSET_UNSUPPORTED",
          path: "nodes[0].src",
          message: expect.stringContaining(`"${FILE}" ${message}`),
          hint: expect.any(String),
        }),
      ]);
    },
  );

  it.each([13, 100, 5000, 400_000])("explains a file cut off after %i bytes", async (length) => {
    const errors = await check((await robot()).subarray(0, length));
    expect(errors).toEqual([expect.objectContaining({ message: expect.stringContaining("is damaged") })]);
  });

  it("never fails in another way when bytes are wrong", async () => {
    const original = await robot();
    const dir = await project();
    const { readCharacter } = await import("../src/character.js");
    for (let at = 0; at < 3000; at += 7) {
      const file = Buffer.from(original);
      file[at] = file[at]! ^ 0xff;
      expect(() => readCharacter(file)).not.toThrow();
    }
    expect((await checkProject(dir)).ok).toBe(true);
  });

  it("opens the scene without a broken character, if asked", async () => {
    const dir = await project({ [FILE]: await robot((g) => (g.animations = [])) });
    await expect(loadScene(dir)).rejects.toMatchObject({ issues: [{ code: "ASSET_UNSUPPORTED" }] });
    const { scene, skipped } = await loadScene(dir, { skipBroken: true });
    expect(scene.nodes.map(({ id }) => id)).toEqual(["floor", "sun", "sky", "title", "pulse", "bar"]);
    expect(skipped).toEqual([expect.objectContaining({ code: "ASSET_UNSUPPORTED", path: "nodes[0].src" })]);
  });

  it("suggests the right name for an unknown clip", async () => {
    const film = (idle: string, clip: string) => ({
      "main.scene.yml": `version: 1
duration: track
timing: build/beats.json
nodes: [{ id: hero, type: character, space: 3d, src: ${FILE}, idle: ${idle} }]
animations: [{ target: hero, clip: ${clip}, on: beat }]
`,
    });
    const { errors } = await checkProject(await project(film("Idel", "Backflip")));
    expect(errors).toEqual([
      expect.objectContaining({
        path: "nodes[0].idle",
        message: 'Unknown clip "Idel".',
        hint: 'Did you mean "Idle"?',
      }),
      expect.objectContaining({ path: "animations[0].clip", hint: expect.stringContaining("Dance") }),
    ]);
    expect((await run("check", await project(film("Idle", "Jump")))).code).toBe(0);
  });
});
