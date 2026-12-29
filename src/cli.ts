import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { createProject } from "./create.js";
import { spawn } from "node:child_process";
import type { Quality } from "./encoder.js";
import { exportScene } from "./export.js";
import { formatIssue, type Issue, MotionError } from "./issues.js";
import { startPreview } from "./preview.js";
import { checkProject } from "./load.js";
import { type Format, FORMATS } from "./scene.js";

const HELP = `Flipbook Motion

Usage:
  flipbook motion new <folder> [--title <text>]
  flipbook motion check [path] [--json]
  flipbook motion preview [path] [--format 9x16|16x9] [--port <number>] [--no-open]
  flipbook motion export [path] [--format 9x16|16x9|all] [--fps <number>]
                         [--quality high|small] [--output <folder>] [--json]

path is a project folder or a .scene.yml file. It defaults to the current folder.`;

export interface Output {
  out(text: string): void;
  err(text: string): void;
}

const usage = (message: string) =>
  new MotionError([{ code: "USAGE_INVALID", message, hint: "Run: flipbook motion --help" }]);

function parse(args: string[], options: ParseArgsConfig["options"]) {
  try {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    return { values: values as Record<string, unknown>, positionals };
  } catch (error) {
    throw usage((error as Error).message.split(/\.\s/)[0]!.replace(/\.?$/, "."));
  }
}

async function create(args: string[], { out }: Output): Promise<number> {
  const { values, positionals } = parse(args, { title: { type: "string" } });
  const [folder, ...extra] = positionals;
  if (!folder || extra.length) throw usage("Give one folder for the new project.");
  const { files } = await createProject(folder, { title: values.title as string | undefined });
  out(`\n  Flipbook Motion: project created in ${folder}\n`);
  for (const file of files) out(`  ${file}`);
  out("");
  return 0;
}

async function check(args: string[], { out, err }: Output): Promise<number> {
  const { positionals } = parse(args, { json: { type: "boolean" } });
  if (positionals.length > 1) throw usage("Check one path at a time.");
  const { ok, project, files, warnings, errors } = await checkProject(positionals[0] ?? ".");
  if (args.includes("--json")) {
    out(JSON.stringify({ ok, files, warnings, errors }, null, 2));
    return ok ? 0 : 1;
  }
  for (const warning of warnings) err(`  Warning ${formatIssue(warning)}`);
  for (const error of errors) err(`  Error ${formatIssue(error)}`);
  if (ok)
    out(`\n  Flipbook Motion: ${project?.title ?? files[0]} is ready (${files.length} scene(s) checked)\n`);
  return ok ? 0 : 1;
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  // The address is printed too, so a computer without a browser is not a problem.
  spawn(command as string, args as string[], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

async function preview(args: string[], { out, err }: Output): Promise<number> {
  const { values, positionals } = parse(args, {
    format: { type: "string" },
    port: { type: "string" },
    "no-open": { type: "boolean" },
  });
  if (positionals.length > 1) throw usage("Preview one path at a time.");
  const format = values.format as Format | undefined;
  if (format !== undefined && !FORMATS.includes(format)) throw usage("The format must be 9x16 or 16x9.");
  const port = values.port === undefined ? 0 : Number(values.port);
  if (values.port === "" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw usage("The port must be a whole number from 0 to 65535.");
  }
  const { url, close } = await startPreview(positionals[0] ?? ".", {
    format,
    port,
    onUpdate({ first, errors, warnings }) {
      for (const warning of warnings) err(`  Warning ${formatIssue(warning)}`);
      for (const error of errors) err(`  Error ${formatIssue(error)}`);
      if (!first && !errors.length) out("  Updated.");
    },
  });
  out(`\n  Flipbook Motion preview: ${url}\n  Saved changes appear by themselves. Press Ctrl+C to stop.\n`);
  if (!values["no-open"]) openBrowser(url);
  await new Promise<void>((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => resolve());
  });
  await close();
  return 0;
}

async function exportVideos(args: string[], { out, err }: Output): Promise<number> {
  const { values, positionals } = parse(args, {
    format: { type: "string" },
    fps: { type: "string" },
    quality: { type: "string" },
    output: { type: "string" },
    json: { type: "boolean" },
  });
  if (positionals.length > 1) throw usage("Export one path at a time.");
  const format = (values.format ?? "all") as Format | "all";
  if (format !== "all" && !FORMATS.includes(format)) throw usage("The format must be 9x16, 16x9 or all.");
  const quality = (values.quality ?? "high") as Quality;
  if (!["high", "small"].includes(quality)) throw usage("The quality must be high or small.");
  const fps = values.fps === undefined ? undefined : Number(values.fps);
  if (fps !== undefined && !(Number.isInteger(fps) && fps >= 1 && fps <= 60)) {
    throw usage("The fps must be a whole number from 1 to 60.");
  }
  if (values.output === "") throw usage("Give a folder after --output.");

  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM"] as const;
  for (const signal of signals) process.on(signal, cancel);
  const start = performance.now();
  try {
    const result = await exportScene(positionals[0] ?? ".", {
      formats: format === "all" ? undefined : [format],
      fps,
      quality,
      outputDir: values.output as string | undefined,
      signal: controller.signal,
      onProgress({ format, done, total }) {
        const quarter = (frames: number) => Math.floor((frames / total) * 4);
        if (quarter(done) > quarter(done - 1)) err(`  ${format}: ${quarter(done) * 25}%`);
      },
    });
    const { files } = result;
    const cancelled: Issue = {
      code: "CANCELLED",
      message: "The export was cancelled.",
      hint: "No unfinished video was kept. Run the command again to start over.",
    };
    const errors = result.cancelled ? [cancelled] : result.errors;
    const warnings = result.cancelled ? [] : result.warnings;
    const ok = !errors.length;
    if (values.json) {
      out(JSON.stringify({ ok, files, warnings, errors }, null, 2));
    } else {
      for (const warning of warnings) err(`  Warning ${formatIssue(warning)}`);
      for (const error of errors) err(`  Error ${formatIssue(error)}`);
      if (files.length) {
        const seconds = Math.round((performance.now() - start) / 1000);
        out(`\n  Flipbook Motion: ${files.length} video(s) exported in ${seconds} s\n`);
        for (const file of files) out(`  ${path.relative("", file)}`);
        out("");
      }
    }
    return result.cancelled ? 130 : ok ? 0 : 1;
  } finally {
    for (const signal of signals) process.off(signal, cancel);
  }
}

/** Runs `flipbook motion <args>` and returns the exit code. The flipbook CLI calls this. */
export async function main(
  args: string[],
  output: Output = { out: (text) => console.log(text), err: (text) => console.error(text) },
): Promise<number> {
  const [command, ...rest] = args;
  try {
    if (command === "new") return await create(rest, output);
    if (command === "check") return await check(rest, output);
    if (command === "preview") return await preview(rest, output);
    if (command === "export") return await exportVideos(rest, output);
    if (!command || ["help", "--help", "-h"].includes(command)) {
      output.out(HELP);
      return 0;
    }
    throw usage(`Unknown command: ${JSON.stringify(command)}.`);
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    const errors: Issue[] = error.issues;
    if (args.includes("--json"))
      output.out(JSON.stringify({ ok: false, files: [], warnings: [], errors }, null, 2));
    else for (const issue of errors) output.err(`  Error ${formatIssue(issue)}`);
    return 1;
  }
}
