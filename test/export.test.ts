import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { type Browser, chromium } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DECK_LIMIT, sizeWarning } from "../src/export.js";
import { checkExport, exportScene } from "../src/index.js";
import { openStage } from "../src/stage.js";
import { project, robot, run, tempDir } from "./helpers.js";

const execute = promisify(execFile);
const realPath = process.env.PATH!;
afterEach(() => {
  process.env.PATH = realPath;
  vi.restoreAllMocks();
});

interface Info {
  streams: Record<string, string | number>[];
  format: { duration: string; tags: Record<string, string> };
}
async function inspect(file: string) {
  const args = ["-v", "error", "-show_streams", "-show_format", "-of", "json", file];
  const { streams, format } = JSON.parse((await execute("ffprobe", args)).stdout) as Info;
  const find = (type: string) => streams.find((stream) => stream.codec_type === type);
  return { video: find("video")!, audio: find("audio"), format };
}
/** The color of one place in every frame. */
async function colors(file: string, x: string, y: string) {
  const args = [
    "-v",
    "error",
    "-i",
    file,
    "-vf",
    `crop=2:2:${x}:${y},scale=1:1`,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ];
  const { stdout } = await execute("ffmpeg", args, { encoding: "buffer" });
  return Array.from({ length: stdout.length / 3 }, (_, i) => [...stdout.subarray(i * 3, i * 3 + 3)]);
}
const near = (color: number[], wanted: number[]) =>
  expect(
    Math.max(...color.map((value, i) => Math.abs(value - wanted[i]!))),
    String(color),
  ).toBeLessThanOrEqual(4);

/** A short scene: a red bar at the top, and a square that gets lighter by 20 each frame. */
const short = (rest = "") => ({
  "main.scene.yml": `version: 1
duration: 1.05
fps: 10
background: "#102030"
nodes:
  - { id: top, type: shape, space: 2d, shape: rect, position: [0, 0.9], size: [4, 0.2], color: "#ff0000" }
  - { id: light, type: shape, space: 2d, shape: rect, size: [0.5, 0.5] }
animations:
  - { target: light.color, keys: [{ time: 0, value: "#000000" }, { time: 1, value: "#c8c8c8" }] }
framing: { "9x16": {}, "16x9": {} }
${rest}`,
});
const listing = async (dir: string) => (await fs.readdir(path.join(dir, "build"))).sort();
const STARTER_FILES = ["beats.json", "track.wav"];

describe("export", { timeout: 60_000 }, () => {
  it("makes both videos with sound, the right frames and the right colors", async () => {
    const dir = await project(short("timing: build/beats.json\n"));
    const progress: string[] = [];
    const result = await exportScene(dir, {
      onProgress: ({ format, done, total }) => progress.push(`${format} ${done}/${total}`),
    });
    const [tall, wide] = ["main-9x16.mp4", "main-16x9.mp4"].map((name) => path.join(dir, "build", name));
    expect(result).toMatchObject({ files: [tall, wide], errors: [] });
    // 1.05 seconds is 10.5 frames, so there are 11, and the sound is as long as the picture.
    expect(progress).toHaveLength(22);
    expect([progress[0], progress[10], progress[21]]).toEqual(["9x16 1/11", "9x16 11/11", "16x9 11/11"]);
    for (const [file, width, height] of [
      [tall!, 1080, 1920],
      [wide!, 1920, 1080],
    ] as const) {
      const { video, audio, format } = await inspect(file);
      expect(video).toMatchObject({
        codec_name: "h264",
        pix_fmt: "yuv420p",
        width,
        height,
        nb_frames: "11",
        r_frame_rate: "10/1",
        color_space: "bt709",
        color_transfer: "bt709",
        color_primaries: "bt709",
      });
      expect(audio).toMatchObject({ codec_name: "aac", sample_rate: "48000", channels: 2 });
      expect(Number(video.duration)).toBeCloseTo(1.1, 3);
      expect(Number(audio!.duration)).toBeCloseTo(1.1, 2);
      expect(Object.keys(format.tags).sort()).toEqual(["compatible_brands", "major_brand", "minor_version"]);
    }
    for (const color of await colors(tall!, "iw/2", "ih*0.05")) near(color, [255, 0, 0]);
    for (const color of await colors(tall!, "iw/2", "ih*0.95")) near(color, [16, 32, 48]);
    const levels = await colors(tall!, "iw/2", "ih/2");
    expect(levels).toHaveLength(11);
    levels.forEach((color, i) => near(color, [i * 20, i * 20, i * 20]));
    expect(await listing(dir)).toEqual([...STARTER_FILES, "main-16x9.mp4", "main-9x16.mp4"].sort());
  });

  it("makes the same video twice, with a character and a chosen fps and folder", async () => {
    const dir = await project();
    const files = [];
    for (const outputDir of [path.join(dir, "one"), path.join(dir, "two", "deep")]) {
      const result = await exportScene(dir, { formats: ["9x16"], fps: 1, outputDir });
      expect(result.files).toEqual([path.join(outputDir, "main-9x16.mp4")]);
      files.push(await fs.readFile(result.files[0]!));
    }
    expect(files[0]!.equals(files[1]!)).toBe(true);
    const { video } = await inspect(path.join(dir, "one", "main-9x16.mp4"));
    expect(video).toMatchObject({ nb_frames: "8", r_frame_rate: "1/1" });
  });

  it("makes a silent video without a track, and a smaller one on request", async () => {
    const dir = await project(short());
    const sizes = [];
    for (const quality of ["high", "small"] as const) {
      const { files } = await exportScene(dir, { formats: ["16x9"], quality });
      expect((await inspect(files[0]!)).audio).toBeUndefined();
      sizes.push((await fs.stat(files[0]!)).size);
    }
    expect(sizes[1]).toBeLessThan(sizes[0]!);
  });

  it("keeps the earlier video when cancelled, and the format that was finished", async () => {
    const dir = await project({ ...short(), "build/main-9x16.mp4": "old", "build/main-16x9.mp4": "old" });
    const controller = new AbortController();
    const result = await exportScene(dir, {
      signal: controller.signal,
      onProgress: ({ format, done }) => {
        if (format === "16x9" && done === 3) controller.abort();
      },
    });
    expect(result).toEqual({ cancelled: true, files: [path.join(dir, "build/main-9x16.mp4")] });
    expect(await fs.readFile(path.join(dir, "build/main-16x9.mp4"), "utf8")).toBe("old");
    expect((await fs.stat(path.join(dir, "build/main-9x16.mp4"))).size).toBeGreaterThan(1000);
    expect(await listing(dir)).toEqual([...STARTER_FILES, "main-16x9.mp4", "main-9x16.mp4"].sort());
  });

  it("leaves nothing behind after Ctrl+C", async () => {
    const dir = await project();
    const exporting = run("export", dir, "--json");
    await vi.waitFor(async () => expect((await listing(dir)).join()).toContain(".motion-"), 20_000);
    process.emit("SIGINT");
    const { code, out } = await exporting;
    expect(code).toBe(130);
    expect(JSON.parse(out)).toMatchObject({ ok: false, files: [], errors: [{ code: "CANCELLED" }] });
    expect(await listing(dir)).toEqual(STARTER_FILES);
  });

  it.skipIf(process.platform === "win32")(
    "keeps the finished format when ffmpeg fails on the other",
    async () => {
      const dir = await project(short());
      const tools = await tempDir();
      const { stdout } = await execute("which", ["ffmpeg"]);
      const script = `#!/bin/sh\ncase "$*" in *1080x1920*) echo "it broke" >&2; exit 3;; esac\nexec "${stdout.trim()}" "$@"\n`;
      await fs.writeFile(path.join(tools, "ffmpeg"), script, { mode: 0o755 });
      process.env.PATH = `${tools}:${realPath}`;
      const { code, out } = await run("export", dir, "--json");
      expect(code).toBe(1);
      expect(JSON.parse(out)).toMatchObject({
        ok: false,
        files: [path.join(dir, "build/main-16x9.mp4")],
        errors: [{ code: "ENCODE_FAILED", message: "ffmpeg stopped: it broke" }],
      });
      expect(await listing(dir)).toEqual([...STARTER_FILES, "main-16x9.mp4"].sort());
    },
  );

  it("names the frame when Chromium stops, then continues with the other format", async () => {
    const dir = await project(short());
    const browsers: Browser[] = [];
    const launch = chromium.launch.bind(chromium);
    vi.spyOn(chromium, "launch").mockImplementation(async (options) => {
      browsers.push(await launch(options));
      return browsers.at(-1)!;
    });
    const result = await exportScene(dir, {
      onProgress: ({ format, done }) => {
        if (format === "9x16" && done === 4) void browsers[0]!.close();
      },
    });
    expect(result).toMatchObject({
      files: [path.join(dir, "build/main-16x9.mp4")],
      errors: [
        {
          code: "RENDER_FAILED",
          message: expect.stringMatching(/^Drawing 9x16 stopped at frame [5-7] of 11/),
        },
      ],
    });
    expect(browsers).toHaveLength(2);
  });

  it("explains a missing ffmpeg, Chromium or folder, and changes nothing", async () => {
    const dir = await project({ ...short(), taken: "a file" });
    await expect(exportScene(dir, { outputDir: path.join(dir, "taken") })).rejects.toMatchObject({
      issues: [{ code: "WRITE_FAILED" }],
    });
    vi.spyOn(chromium, "launch").mockRejectedValue(new Error("Executable doesn't exist at /somewhere"));
    await expect(exportScene(dir)).rejects.toMatchObject({
      issues: [
        {
          code: "CHROMIUM_MISSING",
          hint: expect.stringMatching(/^Run: npx playwright@\d+\.\d+\.\d+ install chromium$/),
        },
      ],
    });
    expect(await checkExport()).toMatchObject([
      { code: "CHROMIUM_MISSING", hint: expect.stringMatching(/^Run: npx playwright/) },
    ]);
    process.env.PATH = await tempDir();
    // Both at once, so that a user can install everything in one go.
    expect((await checkExport()).map(({ code }) => code)).toEqual(["FFMPEG_MISSING", "CHROMIUM_MISSING"]);
    await expect(exportScene(dir)).rejects.toMatchObject({
      issues: [{ code: "FFMPEG_MISSING", hint: expect.stringContaining("install ffmpeg") }],
    });
    expect(await listing(dir)).toEqual(STARTER_FILES);
  });

  it("needs nothing more when everything is installed", async () => {
    expect(await checkExport()).toEqual([]);
  });

  it("checks the scene and the options first", async () => {
    const broken = await project({ "assets/robot.glb": await robot((g) => (g.animations = [])) });
    await expect(exportScene(broken)).rejects.toMatchObject({ issues: [{ code: "ASSET_UNSUPPORTED" }] });
    for (const wrong of [
      ["--fps", "0"],
      ["--fps", "61"],
      ["--fps", "x"],
      ["--format", "1x1"],
      ["--quality", "best"],
      ["a", "b"],
    ]) {
      expect((await run("export", ...wrong)).err, wrong.join(" ")).toContain("[USAGE_INVALID]");
    }
  });

  it("warns about videos that are too large for a deck", () => {
    expect(sizeWarning("a.mp4", DECK_LIMIT, "high")).toBeNull();
    expect(sizeWarning("a.mp4", DECK_LIMIT + 1, "high")).toMatchObject({
      code: "VIDEO_TOO_LARGE_FOR_DECK",
      message: expect.stringContaining("65 MB"),
      hint: expect.stringContaining("--quality small"),
    });
    expect(sizeWarning("a.mp4", DECK_LIMIT + 1, "small")!.hint).not.toContain("--quality");
  });
});

describe("the export page", { timeout: 20_000 }, () => {
  const job = {
    scene: {},
    timing: null,
    format: "9x16",
    width: 2,
    height: 1,
    frames: 2,
  } as unknown as Parameters<typeof openStage>[0]["job"];

  it("accepts only the next frame, complete, from the secret address", async () => {
    const frames: number[] = [];
    let release = () => {};
    const stage = await openStage({
      job,
      assets: new Map(),
      onPixels: () => new Promise((resolve) => (release = resolve)),
      onFrame: (done) => frames.push(done),
    });
    const post = async (target: string, bytes = 8, headers = {}) =>
      (await fetch(target, { method: "POST", body: new Uint8Array(bytes), headers })).status;
    const { origin } = new URL(stage.url);
    expect(await post(`${origin}/frame/0`)).toBe(404);
    expect((await fetch(origin)).status).toBe(404);
    expect(
      (await fetch(`${stage.url}job.json`, { headers: { origin: "https://evil.example" } })).status,
    ).toBe(404);
    expect((await fetch(`${stage.url}asset/..%2Fpackage.json`)).status).toBe(404);
    expect(await post(`${stage.url}frame/1`)).toBe(409);
    expect(await post(`${stage.url}frame/0`, 7)).toBe(409);
    // The answer waits for ffmpeg, so the page cannot send faster than ffmpeg reads.
    let answered = false;
    const first = post(`${stage.url}frame/0`).then((status) => ((answered = true), status));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect([answered, frames]).toEqual([false, []]);
    expect(await post(`${stage.url}frame/0`)).toBe(409);
    release();
    expect([await first, frames]).toEqual([204, [1]]);
    await stage.close();
  });

  it("cannot reach any other address", async () => {
    const other = await openStage({ job, assets: new Map(), onPixels: async () => {}, onFrame: () => {} });
    const stage = await openStage({ job, assets: new Map(), onPixels: async () => {}, onFrame: () => {} });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(stage.url);
      const reach = (url: string) =>
        page.evaluate(
          (target) =>
            fetch(target, { mode: "no-cors" }).then(
              () => "reached",
              () => "blocked",
            ),
          url,
        );
      expect(await reach(`${stage.url}job.json`)).toBe("reached");
      expect(await reach(`${other.url}job.json`)).toBe("blocked");
    } finally {
      await browser.close();
      await Promise.all([other.close(), stage.close()]);
    }
  });
});
