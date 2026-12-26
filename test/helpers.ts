import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { createProject } from "../src/create.js";
import { main } from "../src/cli.js";

const made: string[] = [];
afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

export async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "motion-test-")));
  made.push(dir);
  return dir;
}

/** The starter, with optional changes to its files. */
export async function project(files: Record<string, string | Buffer> = {}): Promise<string> {
  const dir = path.join(await tempDir(), "video");
  await createProject(dir);
  for (const [file, data] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), data);
  }
  return dir;
}

export async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (text) => out.push(text), err: (text) => err.push(text) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
