import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Scene } from "./scene.js";

export type Quality = "high" | "small";
const QUALITIES: Record<Quality, { crf: string; audio: string }> = {
  high: { crf: "18", audio: "256k" },
  small: { crf: "27", audio: "128k" },
};

export interface EncoderOptions {
  file: string;
  audio: string | null;
  width: number;
  height: number;
  fps: Scene["fps"];
  frames: number;
  quality: Quality;
  signal?: AbortSignal;
}

/** Thrown when ffmpeg stops early. The message is ffmpeg's own last words. */
export class EncoderError extends Error {}

export async function hasFfmpeg(): Promise<boolean> {
  const child = spawn("ffmpeg", ["-version"], { stdio: "ignore" });
  return new Promise((resolve) => {
    child.on("error", () => resolve(false)).on("exit", (code) => resolve(code === 0));
  });
}

/** Turns raw frames into an H.264 video, with the track as AAC sound. */
export function startEncoder(options: EncoderOptions) {
  const { file, audio, width, height, fps, frames, quality, signal } = options;
  const { crf, audio: bitrate } = QUALITIES[quality];
  const args = [
    ...["-hide_banner", "-loglevel", "error", "-nostdin", "-y"],
    ...["-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", `${fps}`, "-i", "pipe:0"],
    ...(audio ? ["-i", audio, "-map", "0:v", "-map", "1:a"] : []),
    // WebGL's first row is the bottom one. Then use the colors that players expect from HD video.
    ...[
      "-vf",
      "vflip,scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
    ],
    ...["-c:v", "libx264", "-preset", "medium", "-crf", crf, "-profile:v", "high"],
    // Silence fills the time between the end of the track and the end of the last frame.
    ...(audio ? ["-af", "apad", "-c:a", "aac", "-b:a", bitrate] : []),
    ...["-t", (frames / fps).toFixed(6)],
    // Leave out names, dates and versions. Put the index first, so a video starts while it loads.
    ...["-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact"],
    ...["-movflags", "+faststart", "-f", "mp4", file],
  ];
  const child = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let words = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (words = (words + text).slice(-2000)));
  // A stopped ffmpeg closes its input. The exit below tells why.
  child.stdin.on("error", () => {});
  const ended = new Promise<void>((resolve, reject) => {
    child.on("error", (error) => reject(new EncoderError(error.message)));
    child.on("close", (code) => {
      if (code === 0) return resolve();
      const last = words.trim().split("\n").at(-1)?.trim();
      reject(new EncoderError(last || `ffmpeg stopped with code ${code}.`));
    });
  });
  ended.catch(() => {});
  const stop = () => child.kill("SIGKILL");
  signal?.addEventListener("abort", stop, { once: true });
  const cleanUp = () => signal?.removeEventListener("abort", stop);
  ended.then(cleanUp, cleanUp);

  return {
    /** Resolves when ffmpeg is ready for more. */
    async write(pixels: Buffer): Promise<void> {
      if (child.exitCode !== null || child.stdin.destroyed) throw new EncoderError("ffmpeg stopped.");
      if (!child.stdin.write(pixels)) await Promise.race([once(child.stdin, "drain"), ended]);
    },
    async finish(): Promise<void> {
      child.stdin.end();
      await ended;
    },
    /** Stops ffmpeg. Returns its error if it had already failed by itself. */
    async stop(): Promise<EncoderError | null> {
      // After closing its input, ffmpeg needs a moment to say why.
      const settled = ended.then(
        () => null,
        (error: EncoderError) => error,
      );
      const waited = new Promise<"running">((resolve) => setTimeout(resolve, 500, "running"));
      const result = await Promise.race([settled, waited]);
      if (result !== "running") return result;
      stop();
      await settled;
      return null;
    },
  };
}
