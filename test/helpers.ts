import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Gltf = Record<string, any>;

/**
 * The starter's character, with optional changes to its description. `extra` is added to its data,
 * and `change` gets the place where it starts.
 */
export async function robot(
  change?: (gltf: Gltf, extraAt: number) => void,
  extra: Buffer = Buffer.alloc(0),
): Promise<Buffer> {
  const file = await fs.readFile("starter/assets/robot.glb");
  if (!change) return file;
  const pad = (data: Buffer, fill: string | number) =>
    Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
  const size = file.readUInt32LE(12);
  const gltf = JSON.parse(file.toString("utf8", 20, 20 + size)) as Gltf;
  const binary = file.subarray(20 + size + 8);
  if (extra.length) gltf.buffers[0].byteLength = binary.length + extra.length;
  change(gltf, binary.length);
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data]);
  };
  const result = Buffer.concat([
    file.subarray(0, 12),
    chunk("JSON", pad(Buffer.from(JSON.stringify(gltf)), " ")),
    chunk("BIN\0", pad(Buffer.concat([binary, extra]), 0)),
  ]);
  result.writeUInt32LE(result.length, 8);
  return result;
}

/** A PNG with a red left half and a right half that is green, unless it has another color. */
export function png(width: number, height: number, right = [0, 255, 0]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = [0, ...Array.from({ length: width }, (_, x) => (x < width / 2 ? [255, 0, 0] : right)).flat()];
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.from(row)));
  const parts = [chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))];
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), ...parts]);
}
