import { promises as fs } from "node:fs";
import path from "node:path";
import { readCharacter } from "./character.js";
import { FieldReader, quote } from "./fields.js";
import { readText, relativeTo, resolveInside } from "./files.js";
import { type Issue, MotionError } from "./issues.js";
import { locate, type Project } from "./project.js";
import {
  type FileInfo,
  filesOf,
  type FileUse,
  type ParseOptions,
  parseScene,
  type Scene,
  type Track,
} from "./scene.js";
import { readTiming, type TimingMap } from "./timing.js";
import { tooLarge } from "./yaml.js";

const MB = 1024 * 1024;
const starts = (bytes: Buffer, text: string, at = 0) =>
  bytes.toString("latin1", at, at + text.length) === text;
const isJpeg = (bytes: Buffer) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
const IMAGES: Record<string, (bytes: Buffer) => boolean> = {
  ".png": (bytes) => starts(bytes, "\x89PNG"),
  ".jpg": isJpeg,
  ".jpeg": isJpeg,
  ".webp": (bytes) => starts(bytes, "RIFF") && starts(bytes, "WEBP", 8),
};
const CHARACTERS: typeof IMAGES = { ".glb": (bytes) => starts(bytes, "glTF") };

/** Checks a file's type, size and content, and names the clips of a character. */
async function checkAsset(root: string, src: string, type: "image" | "character"): Promise<FileInfo> {
  const reader = new FieldReader("ASSET_UNSUPPORTED", "");
  const types = type === "image" ? IMAGES : CHARACTERS;
  const limit = type === "image" ? 20 : 100;
  const accepted = `Use a ${Object.keys(types).join(", ")} file up to ${limit} MB.`;
  const matches = types[path.extname(src).toLowerCase()];
  const unsupported = (message: string, hint = accepted): FileInfo => ({
    ...{ src, type },
    problem: { code: "ASSET_UNSUPPORTED", message, hint },
  });
  if (!matches) return unsupported(`${quote(src)} is not a supported ${type} file.`);
  const missing = { code: "ASSET_MISSING", hint: "Check the file name." } as const;
  const absolute = await resolveInside(root, src, reader, [], missing);
  if (!absolute) return { src, type, problem: onField(reader) };
  const file = await fs.open(absolute);
  try {
    if ((await file.stat()).size > limit * MB) return unsupported(`${quote(src)} is too large.`);
    const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0);
    if (!matches(buffer)) return unsupported(`The content of ${quote(src)} does not match its file type.`);
    if (type !== "character") return { src, type, problem: null };
    const result = readCharacter(await fs.readFile(absolute));
    if ("problem" in result) return unsupported(`${quote(src)} ${result.problem}`, result.hint);
    return { src, type, clips: result.clips, problem: null };
  } finally {
    await file.close();
  }
}

/** The problem without a place, because it belongs to the field that names the file. */
function onField(reader: FieldReader): Issue {
  const { code, message, hint } = reader.issues[0]!;
  return { code, message, hint };
}

/** The parts and length that a scene can follow. */
const trackOf = (timing: TimingMap): Track => ({
  duration: timing.duration,
  notes: [...new Set(timing.notes.map((note) => note.part))],
  energy: Object.keys(timing.energy.parts),
});

/** Looks at one file that a scene names, and says what is in it or why it cannot be used. */
export const inspectFile = async (root: string, { src, type }: FileUse): Promise<FileInfo> =>
  type === "timing" ? (await inspectTiming(root, src)).info : checkAsset(root, src, type);

async function inspectTiming(root: string, src: string) {
  const reader = new FieldReader("TIMING_MISSING", "");
  const info: FileInfo = { src, type: "timing", problem: null };
  const missing = { code: "TIMING_MISSING", hint: "Export the track with: flipbook score export." } as const;
  const found = await resolveInside(root, src, reader, [], missing);
  if (!found) return { info: { ...info, problem: onField(reader) }, timing: null, audio: null };
  try {
    const { timing, audio } = await readTiming(root, found);
    return { info: { ...info, track: trackOf(timing) }, timing, audio };
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    return { info: { ...info, problem: error.issues[0]! }, timing: null, audio: null };
  }
}

export interface LoadedScene {
  scene: Scene;
  timing: TimingMap | null;
  warnings: Issue[];
  /** Absolute paths of the files that the scene uses. */
  sources: { root: string; scene: string; audio: string | null; assets: Record<string, string> };
  /** Why nodes were left out. Always empty without `skipBroken`. */
  skipped: Issue[];
}

export type LoadOptions = ParseOptions;

async function readScene(root: string, absolute: string, options: LoadOptions = {}): Promise<LoadedScene> {
  const file = relativeTo(root, absolute);
  const text = await readText(absolute, () => tooLarge(file, "SCENE_INVALID"));
  const uses = filesOf(text);
  const used = uses.find(({ type }) => type === "timing");
  const { info, timing, audio } = used
    ? await inspectTiming(root, used.src)
    : { info: null, timing: null, audio: null };
  const files: FileInfo[] = info ? [info] : [];
  for (const { src, type } of uses) if (type !== "timing") files.push(await checkAsset(root, src, type));
  const result = parseScene(text, { file, files, track: info?.track ?? null }, options);
  if (!result.scene) throw new MotionError(result.issues);
  const { scene, warnings, skipped } = result;
  const assets = scene.nodes.flatMap(({ src }) => (src ? [[src, path.resolve(root, src)]] : []));
  return {
    ...{ scene, timing, warnings, skipped },
    sources: { root, scene: absolute, audio, assets: Object.fromEntries(assets) },
  };
}

/** Loads one scene: the given file, or the first scene of a project. Throws `MotionError` with every mistake. */
export async function loadScene(input: string, options?: LoadOptions): Promise<LoadedScene> {
  const { root, scenes, issues } = await locate(input);
  if (issues.length) throw new MotionError(issues);
  if (!scenes[0]) {
    throw new MotionError([
      {
        code: "PROJECT_INVALID",
        message: "The project has no scenes.",
        hint: "Add a scene to the scenes list.",
        file: "project.yml",
        path: "scenes",
      },
    ]);
  }
  return readScene(root, scenes[0], options);
}

export interface CheckResult {
  ok: boolean;
  project: Project | null;
  /** Checked scene files, relative to the project folder. */
  files: string[];
  errors: Issue[];
  warnings: Issue[];
}

/** Checks a whole project, or one scene, and reports the mistakes in every file together. */
export async function checkProject(input: string): Promise<CheckResult> {
  const result: CheckResult = { ok: false, project: null, files: [], errors: [], warnings: [] };
  const collect = (error: unknown) => {
    if (!(error instanceof MotionError)) throw error;
    result.errors.push(...error.issues);
  };
  try {
    const { root, project, scenes, issues } = await locate(input);
    result.project = project;
    result.errors.push(...issues);
    for (const scene of scenes) {
      result.files.push(relativeTo(root, scene));
      await readScene(root, scene).then(({ warnings }) => result.warnings.push(...warnings), collect);
    }
  } catch (error) {
    collect(error);
  }
  result.ok = result.errors.length === 0;
  return result;
}
