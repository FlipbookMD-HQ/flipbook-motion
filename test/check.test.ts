import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as browser from "../src/browser.js";
import { checkProject, inspectFile, loadScene, trackOf } from "../src/index.js";
import { readTiming } from "../src/timing.js";
import { project, robot, run, tempDir } from "./helpers.js";

/** Checks a project, and its scene once more as Studio's page does. Both must say the same. */
async function check(files: Record<string, string | Buffer>) {
  const dir = await project(files);
  const result = await checkProject(dir);
  const file = "main.scene.yml";
  if (result.files.includes(file)) {
    const own = (issue: browser.Issue) => issue.file !== "project.yml";
    const { issues, warnings } = await parseInPage(dir, file);
    expect({ issues, warnings }).toEqual({
      issues: result.errors.filter(own),
      warnings: result.warnings,
    });
  }
  return result;
}
/** The page gets the text of the scene, and what the server found out about its files. */
async function parseInPage(dir: string, file: string) {
  const text = await fs.readFile(path.join(dir, file), "utf8");
  const found = await Promise.all(browser.filesOf(text).map((use) => inspectFile(dir, use)));
  const music = found.find(({ type, problem }) => type === "timing" && !problem);
  const track = music && trackOf((await readTiming(dir, path.join(dir, music.src))).timing);
  // What arrives in a page went through JSON.
  const known = JSON.parse(JSON.stringify({ file, files: found, track: track ?? null })) as browser.Known;
  return browser.parseScene(text, known);
}
const FRAMING = 'framing: { "9x16": {}, "16x9": {} }\n';
/** A silent scene: no track is needed. */
const scene = (rest: string) => ({ "main.scene.yml": `version: 1\nduration: 5\n${FRAMING}${rest}` });
const png = Buffer.from("89504e470d0a1a0a0000000d", "hex");
const glb = await robot();

describe("the longest scene", () => {
  const keys = (time: number) =>
    `nodes: [{ id: dot, type: shape, space: 2d, shape: circle }]
animations: [{ target: dot.scale, keys: [{ time: 0, value: 1 }, { time: ${time}, value: 2 }] }]
`;
  const long = (duration: number | string, rest = "") => ({
    "main.scene.yml": `version: 1\nduration: ${duration}\n${FRAMING}${rest}`,
  });
  /** The starter's scene, with the length of its track changed. */
  const withTrack = async (duration: number) => {
    const dir = await project(long("track", "timing: build/beats.json\n"));
    const file = path.join(dir, "build/beats.json");
    const timing = JSON.parse(await fs.readFile(file, "utf8")) as { duration: number };
    await fs.writeFile(file, JSON.stringify({ ...timing, duration }));
    return checkProject(dir);
  };

  it("is 300 seconds, for a number, a key and a track", async () => {
    expect((await check(long(300, keys(300)))).errors).toEqual([]);
    expect((await withTrack(300)).errors).toEqual([]);
  });

  it.each([
    ["a number", () => check(long(301)), "duration"],
    ["a key", () => check(long(300, keys(301))), "animations[0].keys[1].time"],
    ["a track", () => withTrack(301), "duration"],
  ])("names the limit for %s", async (_name, result, field) => {
    expect((await result()).errors).toEqual([
      expect.objectContaining({ path: field, hint: expect.stringContaining("at most 300") }),
    ]);
  });
});

describe("project.yml", () => {
  it("reports every mistake with file, line, field and fix", async () => {
    const { ok, errors } = await check({
      "project.yml": "version: 1\ntitel: Clip\nscenes:\n  - other.scene.yml\n",
    });
    expect(ok).toBe(false);
    expect(errors).toEqual([
      expect.objectContaining({
        code: "PROJECT_INVALID",
        path: "titel",
        line: 2,
        hint: 'Did you mean "title"?',
      }),
      expect.objectContaining({ code: "PROJECT_INVALID", path: "title", message: 'Missing field "title".' }),
      expect.objectContaining({ code: "ASSET_MISSING", path: "scenes[0]", line: 4, file: "project.yml" }),
    ]);
  });

  it("refuses a newer version without judging its fields", async () => {
    const { errors } = await check({ "project.yml": "version: 2\nlayers: []\ntitle: x\n" });
    expect(errors.map((e) => e.code)).toContain("VERSION_UNSUPPORTED");
  });

  it.each(["", "just text", "- a\n- b\n", "a: [1", "a: 1\na: 2\n", "title: !!js/function 'x'\nversion: 1\n"])(
    "explains unreadable content %j",
    async (text) =>
      expect((await check({ "project.yml": text })).errors[0]).toMatchObject({ code: "PROJECT_INVALID" }),
  );

  it("stops YAML that repeats itself endlessly", async () => {
    const levels = Array.from(
      { length: 9 },
      (_, i) => `a${i + 1}: &a${i + 1} [${Array(9).fill(`*a${i}`).join(", ")}]`,
    );
    const { errors } = await check({ "project.yml": `a0: &a0 [x, x]\n${levels.join("\n")}\n` });
    expect(errors[0]?.message).toContain("repeats too much");
  });

  it("collects mistakes from the project and its scenes together", async () => {
    const { errors } = await check({
      "project.yml": "version: 1\nscenes: [main.scene.yml]\n",
      ...scene("fps: 0\n"),
    });
    expect(errors.map((e) => e.path)).toEqual(["title", "fps"]);
  });
});

describe("scenes", () => {
  it("works without a track", async () => {
    const dir = await project(scene("nodes:\n  - { id: a, type: text, space: 2d, text: Hi }\n"));
    const { scene: loaded, timing } = await loadScene(dir);
    expect(timing).toBeNull();
    expect(loaded).toMatchObject({ duration: 5, fps: 30, background: "#000000" });
  });

  it("can check one scene file on its own", async () => {
    const dir = await project(scene(""));
    expect(await checkProject(path.join(dir, "main.scene.yml"))).toMatchObject({ ok: true, project: null });
  });

  it("says which camera is used when a 3D scene has none for a format", async () => {
    const box = "nodes: [{ id: box, type: shape, space: 3d, shape: box }]\n";
    const camera = "camera: { position: [0, 1, 5], lookAt: [0, 1, 0] }";
    const warnings = async (framing: string) =>
      (await check({ "main.scene.yml": `version: 1\nduration: 5\n${box}framing: ${framing}\n` })).warnings;
    expect(await warnings(`{ "9x16": { ${camera} }, "16x9": { ${camera} } }`)).toEqual([]);
    expect(await warnings(`{ "9x16": {}, "16x9": { ${camera} } }`)).toEqual([
      expect.objectContaining({
        code: "FRAMING_DEFAULTED",
        path: "framing.9x16.camera",
        message: expect.stringContaining("the camera of 16x9"),
      }),
    ]);
    const none = await warnings("{}");
    expect(none.map((warning) => warning.path)).toEqual(["framing.9x16", "framing.16x9"]);
    expect(none[0]!.message).toContain("a default camera");
  });

  it("refuses a layout position that an animation would replace", async () => {
    const { errors } = await check({
      "main.scene.yml": `version: 1
duration: 5
nodes: [{ id: dot, type: shape, space: 2d, shape: circle }]
animations: [{ target: dot.position, keys: [{ time: 0, value: [0, 0] }] }]
framing: { "9x16": { nodes: { dot: { position: [0, 0.5] } } }, "16x9": { nodes: { dot: { scale: 2 } } } }
`,
    });
    expect(errors).toEqual([
      expect.objectContaining({
        path: "framing.9x16.nodes.dot.position",
        message: expect.stringContaining("animations[0]"),
      }),
    ]);
  });

  it("warns about a missing framing and still passes", async () => {
    const result = await check({ "main.scene.yml": 'version: 1\nduration: 5\nframing: { "9x16": {} }\n' });
    expect(result).toMatchObject({
      ok: true,
      warnings: [{ code: "FRAMING_DEFAULTED", path: "framing.16x9" }],
    });
  });

  const box = "nodes:\n  - { id: box, type: shape, space: 3d, shape: box }\n";
  it.each([
    ["an unknown field", "backgroud: '#000000'\n", "backgroud", 'Did you mean "background"?'],
    ["a duration that is too long", "fps: 61\n", "fps", "at most 60"],
    ["a wrong color", "background: blue\n", "background", "hex color"],
    [
      "a wrong node type",
      "nodes: [{ id: a, type: txt, space: 2d }]\n",
      "nodes[0].type",
      'Did you mean "text"?',
    ],
    ["a repeated id", `${box}  - { id: box, type: group, space: 2d }\n`, "nodes[1].id", "its own id"],
    ["a 2d light", "nodes: [{ id: a, type: light, space: 2d, kind: point }]\n", "nodes[0].space", "3d"],
    [
      "a field of another type",
      "nodes: [{ id: a, type: group, space: 2d, text: x }]\n",
      "nodes[0].text",
      "Use one of",
    ],
    [
      "the wrong vector size",
      "nodes: [{ id: a, type: group, space: 2d, position: [0, 0, 0] }]\n",
      "nodes[0].position",
      "2 numbers",
    ],
    [
      "a missing group",
      "nodes: [{ id: a, type: group, space: 2d, parent: b }]\n",
      "nodes[0].parent",
      "Use one of: a",
    ],
    [
      "a group inside itself",
      "nodes: [{ id: a, type: group, space: 2d, parent: a }]\n",
      "nodes[0].parent",
      "Remove",
    ],
    [
      "an unknown target",
      `${box}animations: [{ target: bix.scale, keys: [{ time: 0, value: 1 }] }]\n`,
      "animations[0].target",
      '"box"',
    ],
    [
      "an unknown property",
      `${box}animations: [{ target: box.scael, keys: [{ time: 0, value: 1 }] }]\n`,
      "animations[0].target",
      '"box.scale"',
    ],
    [
      "keys out of order",
      `${box}animations: [{ target: box.scale, keys: [{ time: 1, value: 1 }, { time: 1, value: 2 }] }]\n`,
      "animations[0].keys[1].time",
      "after 1",
    ],
    [
      "both keys and on",
      `${box}animations: [{ target: box.scale, on: beat, keys: [] }]\n`,
      "animations[0]",
      "Use keys",
    ],
    [
      "a field without effect",
      `${box}animations: [{ target: box.scale, every: 2, keys: [{ time: 0, value: 1 }] }]\n`,
      "animations[0].every",
      "Remove",
    ],
    [
      "a clip on a shape",
      `${box}animations: [{ target: box, clip: Run, on: beat }]\n`,
      "animations[0].clip",
      "character",
    ],
  ])("explains %s", async (_name, text, at, hint) => {
    const { errors } = await check(scene(text));
    expect(errors[0]).toMatchObject({ code: "SCENE_INVALID", file: "main.scene.yml", path: at });
    expect(errors[0]?.hint).toContain(hint);
    expect(errors[0]?.line).toBeGreaterThan(0);
  });

  it("needs a track for animation linked to music", async () => {
    const { errors } = await check(
      scene(`${box}animations: [{ target: box.scale, on: beat, from: 1, to: 2, length: 1 }]\n`),
    );
    expect(errors).toEqual([expect.objectContaining({ code: "TIMING_MISSING", path: "animations[0].on" })]);
  });

  it("does not send control characters from a file to the terminal", async () => {
    const dir = await project(scene('"\\e[2Jx": 1\n'));
    const { code, err } = await run("check", dir);
    expect(code).toBe(1);
    expect([...err].some((c) => c < " " && c !== "\n")).toBe(false);
  });
});

describe("assets and paths", () => {
  const image = (src: string) =>
    scene(`nodes: [{ id: a, type: image, space: 2d, src: ${JSON.stringify(src)} }]\n`);
  const hero = (src: string) => scene(`nodes: [{ id: a, type: character, space: 3d, src: ${src} }]\n`);

  it("accepts images and characters", async () => {
    expect((await check({ ...image("assets/a.png"), "assets/a.png": png })).errors).toEqual([]);
    expect((await check({ ...hero("a.glb"), "a.glb": glb })).errors).toEqual([]);
  });

  it.each([
    ["ASSET_MISSING", image("nope.png")],
    ["ASSET_UNSUPPORTED", image("project.yml")],
    ["ASSET_UNSUPPORTED", { ...image("a.png"), "a.png": "not an image" }],
    ["ASSET_UNSUPPORTED", { ...hero("a.glb"), "a.glb": png }],
    ["PATH_OUTSIDE_PROJECT", image("../secret.png")],
    ["PATH_OUTSIDE_PROJECT", image("/etc/secret.png")],
    ["PATH_OUTSIDE_PROJECT", image("C:\\secret.png")],
  ])("returns %s", async (code, files) => {
    expect((await check(files)).errors).toEqual([expect.objectContaining({ code, path: "nodes[0].src" })]);
  });

  it("does not follow a link out of the project", async () => {
    const secret = path.join(await tempDir(), "secret.png");
    await fs.writeFile(secret, png);
    const dir = await project(image("link.png"));
    await fs.symlink(secret, path.join(dir, "link.png"));
    expect((await checkProject(dir)).errors).toEqual([
      expect.objectContaining({ code: "PATH_OUTSIDE_PROJECT" }),
    ]);
  });

  it("refuses a character over the size limit", async () => {
    const dir = await project({ ...hero("a.glb"), "a.glb": glb });
    await fs.truncate(path.join(dir, "a.glb"), 101 * 1024 * 1024);
    expect((await checkProject(dir)).errors[0]?.message).toContain("too large");
  });
});

describe("timing", () => {
  const edit = async (change: (timing: Record<string, unknown>) => void) => {
    const dir = await project();
    const file = path.join(dir, "build/beats.json");
    const timing = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    change(timing);
    await fs.writeFile(file, JSON.stringify(timing));
    return (await checkProject(dir)).errors;
  };

  it("ignores fields added by a newer Score", async () => {
    expect(await edit((t) => (t.extra = true))).toEqual([]);
  });

  it.each<[string, (t: Record<string, unknown>) => void]>([
    ["missing beats", (t) => delete t.beats],
    ["a missing version", (t) => delete t.version],
    ["beats out of order", (t) => (t.beats as unknown[]).reverse()],
    ["energy above 1", (t) => ((t.energy as { mix: number[] }).mix[0] = 2)],
  ])("rejects %s", async (_name, change) => {
    expect(await edit(change)).toEqual([
      expect.objectContaining({ code: "TIMING_MISMATCH", file: "build/beats.json" }),
    ]);
  });

  it("refuses a newer version", async () => {
    expect(await edit((t) => (t.version = 2))).toEqual([
      expect.objectContaining({ code: "VERSION_UNSUPPORTED" }),
    ]);
  });

  it("notices changed or missing audio", async () => {
    const dir = await project({ "build/track.wav": "changed" });
    expect((await checkProject(dir)).errors).toEqual([expect.objectContaining({ code: "TIMING_MISMATCH" })]);
    await fs.rm(path.join(dir, "build/track.wav"));
    expect((await checkProject(dir)).errors).toEqual([expect.objectContaining({ code: "TIMING_MISMATCH" })]);
  });

  it("asks for an export when the timing file is not there", async () => {
    const dir = await project();
    await fs.rm(path.join(dir, "build"), { recursive: true });
    const { errors } = await checkProject(dir);
    expect(errors).toEqual([expect.objectContaining({ code: "TIMING_MISSING", path: "timing" })]);
    expect(errors[0]?.hint).toContain("flipbook score export");
  });

  it("suggests a part name", async () => {
    const dir = await project();
    const file = path.join(dir, "main.scene.yml");
    await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace("part: lead", "part: leed"));
    expect((await checkProject(dir)).errors).toEqual([
      expect.objectContaining({ path: "animations[4].part", hint: 'Did you mean "lead"?' }),
    ]);
  });
});

describe("the scene reader for pages", () => {
  const TEXT = `version: 1
duration: track
timing: build/beats.json
nodes:
  - { id: dot, type: shape, space: 2d, shape: circle }
  - { id: logo, type: image, space: 2d, src: a.png }
animations: [{ target: dot.scale, on: note, part: lead, from: 1, to: 2, length: 1 }]
${FRAMING}`;
  const file = "main.scene.yml";
  const logo: browser.FileInfo = { src: "a.png", type: "image", problem: null };
  const track: browser.Track = { duration: 12, notes: ["lead"], energy: ["lead", "voice"] };

  it("follows the open song, also before it was exported", () => {
    const { scene, issues } = browser.parseScene(TEXT, { file, files: [logo], track });
    expect(issues).toEqual([]);
    expect(scene).toMatchObject({ duration: 12, animations: [{ source: "note", part: "lead" }] });
  });

  it("knows which parts play notes and which only have energy", () => {
    const parse = (text: string) => browser.parseScene(text, { file, files: [logo], track }).issues;
    expect(parse(TEXT.replace("part: lead", "part: voice"))).toEqual([
      expect.objectContaining({ path: "animations[0].part", line: 7, hint: "Use one of: lead." }),
    ]);
    expect(
      parse(TEXT.replace("on: note, part: lead", "on: energy, part: voice").replace(", length: 1", "")),
    ).toEqual([]);
  });

  it("opens a scene without the files that are missing or damaged", () => {
    const damaged = { code: "ASSET_UNSUPPORTED", message: "It is damaged.", hint: "Export it." } as const;
    for (const [files, code] of [
      [[], "ASSET_MISSING"],
      [[{ ...logo, problem: damaged }], "ASSET_UNSUPPORTED"],
    ] as const) {
      const at = { code, path: "nodes[1].src", line: 6, file };
      expect(browser.parseScene(TEXT, { file, files, track }).issues).toEqual([expect.objectContaining(at)]);
      const { scene, skipped } = browser.parseScene(TEXT, { file, files, track }, { skipBroken: true });
      expect(scene?.nodes.map(({ id }) => id)).toEqual(["dot"]);
      expect(skipped).toEqual([expect.objectContaining(at)]);
    }
  });

  it("reads a scene without music, and leaves the length open when the song is not known", () => {
    const silent = `version: 1\nduration: 5\n${FRAMING}`;
    expect(browser.parseScene(silent, { file, files: [], track: null }).scene?.duration).toBe(5);
    const open = browser.parseScene(TEXT, { file, files: [logo], track: null });
    expect([open.issues, open.scene?.duration]).toEqual([[], 0]);
  });

  it("names the files of a scene, even when it has mistakes", () => {
    expect(browser.filesOf(TEXT)).toEqual([
      { src: "a.png", type: "image" },
      { src: "build/beats.json", type: "timing" },
    ]);
    expect(browser.filesOf(`${TEXT}oops: 1\n`)).toHaveLength(2);
    for (const text of ["", "a: [1", "nodes: 3", "nodes: [null, 1, { type: image, src: 5 }]"]) {
      expect(browser.filesOf(text)).toEqual([]);
    }
  });

  it("refuses a text that is too large", () => {
    const { issues } = browser.parseScene(`#${"é".repeat(600_000)}`, { file, files: [], track: null });
    expect(issues).toEqual([expect.objectContaining({ message: "The file is too large." })]);
  });
});
