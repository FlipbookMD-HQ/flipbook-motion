import { promises as fs } from "node:fs";
import path from "node:path";
import { FieldReader, type FieldPath, quote } from "./fields.js";
import { readYaml, resolveInside } from "./files.js";
import { errorCode, type Issue, MotionError } from "./issues.js";

export const PROJECT_FILE = "project.yml";

export interface Project {
  version: 1;
  title: string;
  score?: string;
  scenes: string[];
}

export interface Located {
  root: string;
  project: Project | null;
  /** Absolute paths of the scenes to work on. */
  scenes: string[];
  issues: Issue[];
}

async function readProject(root: string): Promise<Omit<Located, "root">> {
  const { data, lineOf } = await readYaml(path.join(root, PROJECT_FILE), PROJECT_FILE, "PROJECT_INVALID");
  const reader = new FieldReader("PROJECT_INVALID", PROJECT_FILE, lineOf);
  const from = reader.object(data, [], ["version", "title", "score", "scenes"]);
  if (!from || !reader.version(from)) return { project: null, scenes: [], issues: reader.issues };

  const linked = async (value: unknown, at: FieldPath, ending: string) => {
    if (typeof value !== "string" || !value.endsWith(ending)) {
      reader.add(at, `${quote(value)} is not valid here.`, `Use the path of a ${ending} file.`);
      return null;
    }
    const hint = "Check the file name, or remove this line.";
    return resolveInside(root, value, reader, at, { code: "ASSET_MISSING", hint });
  };

  const title = reader.string(from, "title", [], 80, true) ?? "";
  const project: Project = { version: 1, title, scenes: [] };
  if (from.score != null && (await linked(from.score, ["score"], ".score.yml")))
    project.score = String(from.score);
  const scenes: string[] = [];
  for (const [i, value] of reader.array(from, "scenes", []).entries()) {
    const absolute = await linked(value, ["scenes", i], ".scene.yml");
    if (!absolute) continue;
    project.scenes.push(String(value));
    scenes.push(absolute);
  }
  return { project, scenes, issues: reader.issues };
}

const exists = async (file: string) => (await fs.stat(file).catch(() => null)) !== null;

async function findRoot(from: string): Promise<string | null> {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (await exists(path.join(dir, PROJECT_FILE))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

/** Accepts a project folder, its `project.yml`, or one scene file. */
export async function locate(input: string): Promise<Located> {
  const invalid = (message: string, hint: string) =>
    new MotionError([{ code: "PROJECT_INVALID", message, hint }]);
  let absolute: string;
  try {
    absolute = await fs.realpath(path.resolve(input));
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes(errorCode(error) ?? "")) throw error;
    throw invalid(`${quote(input)} was not found.`, "Check the path.");
  }
  if (path.basename(absolute) === PROJECT_FILE) absolute = path.dirname(absolute);
  if ((await fs.stat(absolute)).isDirectory()) {
    if (!(await exists(path.join(absolute, PROJECT_FILE)))) {
      throw invalid(
        `${quote(input)} has no ${PROJECT_FILE}.`,
        "Create a project with: flipbook motion new <folder>.",
      );
    }
    return { root: absolute, ...(await readProject(absolute)) };
  }
  if (!absolute.endsWith(".scene.yml")) {
    throw invalid(`${quote(input)} is not a scene.`, "Use a project folder or a .scene.yml file.");
  }
  const root = (await findRoot(path.dirname(absolute))) ?? path.dirname(absolute);
  return { root, project: null, scenes: [absolute], issues: [] };
}
