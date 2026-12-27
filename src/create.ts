import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { quote } from "./fields.js";
import { errorCode, type IssueCode, MotionError } from "./issues.js";
import { PROJECT_FILE } from "./project.js";

// Both dist/ and src/ sit beside starter/.
const STARTER = fileURLToPath(new URL("../starter/", import.meta.url));
const FILES = [
  "main.scene.yml",
  "track.score.yml",
  "assets/robot.glb",
  "build/track.wav",
  "build/beats.json",
];

/** Creates the working example. The folder must be new or empty; nothing is ever overwritten. */
export async function createProject(
  dir: string,
  { title }: { title?: string } = {},
): Promise<{ files: string[] }> {
  const root = path.resolve(dir);
  const fail = (code: IssueCode, message: string, hint: string) => new MotionError([{ code, message, hint }]);
  const name = title?.trim() ?? ([...path.basename(root)].slice(0, 80).join("").trim() || "My video");
  if (!name || [...name].length > 80) {
    throw fail("PROJECT_INVALID", "The title is not valid.", "Use text with 1 to 80 characters.");
  }
  const taken = () =>
    fail(
      "PROJECT_EXISTS",
      `${quote(dir)} already has files. Nothing was changed.`,
      "Choose a new or empty folder.",
    );

  let firstCreated: string | undefined;
  const written: string[] = [];
  try {
    firstCreated = await fs.mkdir(root, { recursive: true });
    if ((await fs.readdir(root)).length) throw taken();
    const project = { version: 1, title: name, scenes: ["main.scene.yml"], score: "track.score.yml" };
    const save = async (file: string, data: string | Buffer) => {
      const target = path.join(root, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, data, { flag: "wx" });
      written.push(target);
    };
    for (const file of FILES) await save(file, await fs.readFile(path.join(STARTER, file)));
    await save(PROJECT_FILE, stringify(project));
  } catch (error) {
    // Undo only what this call made, so the user can simply try again.
    await Promise.all(written.map((file) => fs.rm(file, { force: true })));
    if (written.length) {
      for (const made of ["assets", "build"]) await fs.rmdir(path.join(root, made)).catch(() => {});
    }
    if (firstCreated) await fs.rmdir(root).catch(() => {});
    if (error instanceof MotionError) throw error;
    if (["EEXIST", "ENOTDIR"].includes(errorCode(error) ?? "")) throw taken();
    throw fail(
      "WRITE_FAILED",
      `${quote(dir)} could not be written (${errorCode(error) ?? "unknown error"}).`,
      "Check the folder's permissions and free disk space.",
    );
  }
  return { files: [PROJECT_FILE, ...FILES] };
}
