import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Browser } from "playwright";
import { EncoderError, hasFfmpeg, type Quality, startEncoder } from "./encoder.js";
import { quote } from "./fields.js";
import { errorCode, type Issue, type IssueCode, MotionError } from "./issues.js";
import { type LoadedScene, loadScene } from "./load.js";
import { type Format, FORMATS } from "./scene.js";
import { SIZES } from "./sizes.js";
import { openStage } from "./stage.js";

export interface ExportOptions {
  /** The default is both. */
  formats?: Format[];
  /** The default is the scene's own. */
  fps?: number;
  /** `small` makes a much smaller file with slightly softer details. The default is `high`. */
  quality?: Quality;
  /** The default is `build` in the project folder. */
  outputDir?: string;
  signal?: AbortSignal;
  onProgress?(progress: { format: Format; done: number; total: number }): void;
}

export type ExportResult =
  /** `errors` has the formats that failed. The videos in `files` are complete. */
  | { cancelled?: false; files: string[]; warnings: Issue[]; errors: Issue[] }
  | { cancelled: true; files: string[] };

/** The largest video that a Flipbook deck accepts. */
export const DECK_LIMIT = 64 * 1024 * 1024;
/** Each version of Playwright needs its own Chromium, so name the version that is installed here. */
const { version: playwrightVersion } = createRequire(import.meta.url)("playwright/package.json") as {
  version: string;
};
const CHROMIUM_INSTALL = `Run: npx playwright@${playwrightVersion} install chromium`;
const FFMPEG_INSTALL =
  process.platform === "darwin"
    ? "brew install ffmpeg"
    : process.platform === "win32"
      ? "winget install ffmpeg"
      : "sudo apt install ffmpeg";

const NO_FFMPEG: Issue = {
  code: "FFMPEG_MISSING",
  message: "Export needs ffmpeg.",
  hint: `Run: ${FFMPEG_INSTALL}`,
};

const problem = (code: IssueCode, message: string, hint: string) =>
  new MotionError([{ code, message, hint }]);
const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    .split("\n")[0]!
    .replace(/^page\.\w+: (Error: )?/, "");

async function launch(): Promise<Browser> {
  // Loaded only here, because it takes half a second and only an export needs it.
  const { chromium } = await import("playwright");
  try {
    return await chromium.launch({
      // Without this, Chromium draws without the graphics card on a Mac.
      args: [
        ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
        // The page may only talk to this computer.
        "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
      ],
      // Cancelling is handled here, so that unfinished files are removed first.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  } catch (error) {
    if (/Executable doesn't exist/.test(String(error))) {
      throw problem("CHROMIUM_MISSING", "Export needs Chromium.", CHROMIUM_INSTALL);
    }
    throw problem("CHROMIUM_MISSING", `Chromium could not start: ${firstLine(error)}`, CHROMIUM_INSTALL);
  }
}

/** What is missing for an export. Empty when everything is ready. */
export async function checkExport(): Promise<Issue[]> {
  // Starting Chromium is the only sure way to know that it works.
  const chromium = launch().then(
    async (browser) => {
      await browser.close().catch(() => {});
      return [];
    },
    (error: unknown) => {
      if (error instanceof MotionError) return error.issues;
      throw error;
    },
  );
  const [ffmpeg, issues] = await Promise.all([hasFfmpeg(), chromium]);
  return [...(ffmpeg ? [] : [NO_FFMPEG]), ...issues];
}

const writeFailed = (dir: string, reason: string) =>
  problem(
    "WRITE_FAILED",
    `${quote(dir)} could not be written (${reason}).`,
    "Check the folder's permissions and free disk space.",
  );

export function sizeWarning(file: string, bytes: number, quality: Quality): Issue | null {
  if (bytes <= DECK_LIMIT) return null;
  return {
    code: "VIDEO_TOO_LARGE_FOR_DECK",
    message: `The video is ${Math.ceil(bytes / 1024 / 1024)} MB. A Flipbook deck accepts up to 64 MB.`,
    hint:
      quality === "high"
        ? "For a deck, export it with: --quality small"
        : "For a deck, make the scene shorter.",
    file,
  };
}

interface Work {
  loaded: LoadedScene;
  assets: Map<string, Buffer>;
  browser: Browser;
  quality: Quality;
  frames: number;
  /** A temporary copy, so that the sound cannot change halfway. */
  audio: string | null;
  signal?: AbortSignal;
  onProgress: ExportOptions["onProgress"];
}

/** Makes one video. Returns the name of the graphics hardware that drew it. */
async function exportFormat(format: Format, file: string, work: Work): Promise<string> {
  const { loaded, assets, browser, quality, frames, audio, signal, onProgress } = work;
  const { scene, timing } = loaded;
  const [width, height] = SIZES[format];
  const encoder = startEncoder({ file, audio, width, height, fps: scene.fps, frames, quality, signal });
  let done = 0;
  let stage: Awaited<ReturnType<typeof openStage>> | undefined;
  let page: Awaited<ReturnType<Browser["newPage"]>> | undefined;
  try {
    stage = await openStage({
      job: { scene, timing, format, width, height, frames },
      assets,
      onPixels: (pixels) => encoder.write(pixels),
      onFrame(count) {
        done = count;
        onProgress?.({ format, done, total: frames });
      },
    });
    page = await browser.newPage();
    await page.goto(stage.url);
    const { problem: found } = await page.evaluate(() => window.exportFrames());
    if (found) {
      throw problem(
        "WEBGL_UNAVAILABLE",
        "Chromium cannot draw, because WebGL 2 did not start.",
        "Update your graphics driver, then try again.",
      );
    }
    const gpu = await page.evaluate(() => window.gpu!);
    await encoder.finish();
    return gpu;
  } catch (error) {
    // When ffmpeg fails, the page fails too. ffmpeg's reason is the useful one.
    const cause = error instanceof EncoderError ? error : await encoder.stop();
    signal?.throwIfAborted();
    if (error instanceof MotionError) throw error;
    if (cause) {
      if (/no space left/i.test(cause.message)) throw writeFailed(path.dirname(path.dirname(file)), "ENOSPC");
      throw problem("ENCODE_FAILED", `ffmpeg stopped: ${cause.message}`, "Update ffmpeg, then try again.");
    }
    throw problem(
      "RENDER_FAILED",
      `Drawing ${format} stopped at frame ${done + 1} of ${frames}: ${firstLine(error)}`,
      "Try again. If it keeps happening, look at that moment in the preview.",
    );
  } finally {
    await page?.close().catch(() => {});
    await stage?.close();
  }
}

/** Exports finished videos. An unfinished video never appears in the output folder. */
export async function exportScene(input: string, options: ExportOptions = {}): Promise<ExportResult> {
  const { fps, quality = "high", signal, onProgress } = options;
  const formats = FORMATS.filter((format) => (options.formats ?? FORMATS).includes(format));
  const files: string[] = [];
  let staged: string | undefined;
  let browser: Browser | undefined;
  const stop = () => void browser?.close().catch(() => {});
  try {
    signal?.throwIfAborted();
    // Find every problem before the slow work starts.
    const loaded = await loadScene(input);
    if (fps !== undefined) loaded.scene.fps = fps;
    if (!(await hasFfmpeg())) throw new MotionError([NO_FFMPEG]);
    const { scene, sources } = loaded;
    browser = await launch();
    signal?.addEventListener("abort", stop, { once: true });
    signal?.throwIfAborted();

    const dir = path.resolve(options.outputDir ?? path.join(sources.root, "build"));
    const assets = new Map<string, Buffer>();
    for (const [src, file] of Object.entries(sources.assets)) assets.set(src, await fs.readFile(file));
    let audio: string | null = null;
    try {
      await fs.mkdir(dir, { recursive: true });
      // In the same folder, so that moving a finished video is one instant step.
      staged = await fs.mkdtemp(path.join(dir, ".motion-"));
      if (sources.audio) {
        audio = path.join(staged, "track.wav");
        await fs.copyFile(sources.audio, audio);
      }
    } catch (error) {
      throw writeFailed(dir, errorCode(error) ?? "unknown error");
    }

    const name = path.basename(sources.scene, ".scene.yml");
    const frames = Math.max(1, Math.ceil(scene.duration * scene.fps - 1e-6));
    const warnings = loaded.warnings.filter(({ path: at }) => {
      return !at?.startsWith("framing.") || formats.some((format) => at.startsWith(`framing.${format}`));
    });
    const errors: Issue[] = [];
    for (const format of formats) {
      const file = `${name}-${format}.mp4`;
      const [unfinished, target] = [path.join(staged, file), path.join(dir, file)];
      try {
        // After a crash, the next format gets a new browser.
        if (!browser.isConnected()) browser = await launch();
        const work = { loaded, assets, browser, quality, frames, audio, signal, onProgress };
        const gpu = await exportFormat(format, unfinished, work);
        signal?.throwIfAborted();
        const { size } = await fs.stat(unfinished);
        await fs.rename(unfinished, target).catch((error: unknown) => {
          throw writeFailed(target, errorCode(error) ?? "unknown error");
        });
        files.push(target);
        const large = sizeWarning(file, size, quality);
        if (large) warnings.push(large);
        const known = warnings.some(({ code }) => code === "SOFTWARE_RENDERING");
        if (/swiftshader|llvmpipe|software/i.test(gpu) && !known) {
          warnings.push({
            code: "SOFTWARE_RENDERING",
            message: "Chromium did not use the graphics card, so the export was slower.",
            hint: "The video is still correct.",
          });
        }
      } catch (error) {
        if (!(error instanceof MotionError)) throw error;
        errors.push(...error.issues);
      }
    }
    return { files, warnings, errors };
  } catch (error) {
    if (signal?.aborted) return { cancelled: true, files };
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
    await browser?.close().catch(() => {});
    if (staged) await fs.rm(staged, { recursive: true, force: true }).catch(() => {});
  }
}
