/* global document */
// Measures how fast a scene becomes video, to decide how the exporter (US-59) should work.
// Run: npm run build && node scripts/export-trial.mjs <project> [runs] [encoder]
// Each run makes every frame of both formats. Videos go to a temporary folder and are deleted,
// unless MOTION_TRIAL_KEEP names a folder for them. They have no sound yet.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { loadScene } from "../dist/index.js";

const [input = "examples/proof", runs = "3", encoder = "libx264"] = process.argv.slice(2);
const root = path.resolve(input);
const player = readFileSync(fileURLToPath(new URL("../player/player.js", import.meta.url)));
const { scene, timing } = await loadScene(root);
const sources = new Set(scene.nodes.map((node) => node.src).filter(Boolean));
const FORMATS = [
  ["9x16", 1080, 1920],
  ["16x9", 1920, 1080],
];
const QUALITY = encoder === "libx264" ? ["-preset", "medium", "-crf", "18"] : ["-b:v", "16M"];

/** One video being encoded. `busy` is the time that frames waited for the encoder. */
let video;
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const name = decodeURIComponent(pathname.slice(1));
  if (request.method === "POST") {
    const parts = [];
    for await (const part of request) parts.push(part);
    const start = performance.now();
    if (!video.stdin.write(Buffer.concat(parts))) await once(video.stdin, "drain");
    video.busy += performance.now() - start;
    return response.end();
  }
  if (pathname === "/") {
    response.setHeader("content-type", "text/html");
    return response.end("<canvas></canvas>");
  }
  if (pathname === "/player.js") {
    response.setHeader("content-type", "text/javascript");
    return response.end(player);
  }
  if (sources.has(name)) return response.end(readFileSync(path.join(root, name)));
  response.statusCode = 404;
  response.end();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const keep = process.env.MOTION_TRIAL_KEEP;
const dir = keep ? path.resolve(keep) : mkdtempSync(path.join(tmpdir(), "motion-trial-"));
const browser = await chromium.launch({ args: process.platform === "darwin" ? ["--use-angle=metal"] : [] });

async function make(format, width, height) {
  const file = path.join(dir, `${format}.mp4`);
  const input = ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", `${scene.fps}`];
  const filter = "vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
  const output = ["-vf", filter, "-c:v", encoder, ...QUALITY, "-colorspace", "bt709", file];
  const start = performance.now();
  video = spawn("ffmpeg", ["-v", "error", "-y", ...input, "-i", "-", ...output], {
    stdio: ["pipe", "ignore", "inherit"],
  });
  video.busy = 0;
  const done = once(video, "exit");
  const page = await browser.newPage();
  await page.goto(origin);
  const result = await page.evaluate(
    async ({ scene, timing, format, width, height }) => {
      const { createPlayer } = await import("/player.js");
      const canvas = document.querySelector("canvas");
      const player = await createPlayer(canvas, { scene, timing, format, width, height });
      const gl = canvas.getContext("webgl2");
      const gpu = gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL);
      const frames = Math.round(scene.duration * scene.fps);
      const time = { draw: 0, read: 0, wait: 0 };
      let sent = Promise.resolve();
      for (let frame = 0; frame < frames; frame++) {
        let now = performance.now();
        player.draw(frame / scene.fps);
        gl.finish();
        time.draw += performance.now() - now;
        now = performance.now();
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        time.read += performance.now() - now;
        // One frame travels while the next one is drawn.
        now = performance.now();
        await sent;
        time.wait += performance.now() - now;
        // As a Blob: Chromium sends a plain array of this size ten times slower.
        sent = fetch("/frame", { method: "POST", body: new Blob([pixels]) });
      }
      await sent;
      return { gpu, frames, ...time };
    },
    { scene, timing, format, width, height },
  );
  await page.close();
  const last = performance.now();
  video.stdin.end();
  const [code] = await done;
  if (code) throw new Error(`ffmpeg stopped with ${code}`);
  const seconds = (ms) => +(ms / 1000).toFixed(1);
  return {
    gpu: result.gpu,
    format,
    frames: result.frames,
    draw: seconds(result.draw),
    read: seconds(result.read),
    "wait for transfer": seconds(result.wait),
    "encoder busy": seconds(video.busy + performance.now() - last),
    total: seconds(performance.now() - start),
    MB: +(statSync(file).size / 1e6).toFixed(1),
  };
}

try {
  const totals = [];
  for (let run = 1; run <= Number(runs); run++) {
    const rows = [];
    for (const format of FORMATS) rows.push(await make(...format));
    if (run === 1) console.log(`${rows[0].gpu}\n${encoder}, ${scene.duration} s at ${scene.fps} fps`);
    console.table(
      rows.map((row) => ({ run, ...row })),
      ["run", "format", "frames", "draw", "read", "wait for transfer", "encoder busy", "total", "MB"],
    );
    totals.push(rows.reduce((sum, row) => sum + row.total, 0));
  }
  console.log(`Both formats, seconds per run: ${totals.map((total) => total.toFixed(1)).join(", ")}`);
} finally {
  await browser.close();
  server.close();
  if (!keep) rmSync(dir, { recursive: true, force: true });
}
