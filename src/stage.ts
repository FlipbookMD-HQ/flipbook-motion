import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExportJob } from "./player/export.js";

// Both dist/ and src/ sit beside player/.
const PLAYER = fileURLToPath(new URL("../player/", import.meta.url));
const PAGE = '<!doctype html><title>Export</title><script type="module" src="export.js"></script>';
/** The page can reach this server and nothing else. */
const POLICY =
  "default-src 'none'; script-src 'self'; connect-src 'self' blob:; img-src 'self' blob:; font-src data:";

export interface StageOptions {
  job: ExportJob;
  /** The images and characters of the scene, by the name used in it. */
  assets: Map<string, Buffer>;
  /** Takes the next piece of the current frame. The page waits until it is done. */
  onPixels(pixels: Buffer): Promise<void>;
  onFrame(done: number): void;
}

/** A private local page that draws the frames of one video and sends them back in order. */
export async function openStage({ job, assets, onPixels, onFrame }: StageOptions) {
  // Only the browser started for this export gets the address.
  const base = `/${randomBytes(32).toString("base64url")}/`;
  const scripts = new Map<string, Buffer>();
  for (const name of ["player.js", "export.js"])
    scripts.set(name, await fs.readFile(path.join(PLAYER, name)));
  const bytes = job.width * job.height * 4;
  let next = 0;
  let busy = false;
  let origin = "";

  async function receive(request: IncomingMessage, frame: number): Promise<number> {
    if (busy || frame !== next || Number(request.headers["content-length"]) !== bytes) return 409;
    busy = true;
    for await (const pixels of request) await onPixels(pixels as Buffer);
    busy = false;
    next++;
    onFrame(next);
    return 204;
  }

  const server = createServer((request, response) => {
    const reply = (status: number, type = "text/plain", body: string | Buffer = "") => {
      response.writeHead(status, {
        "content-type": type,
        "content-security-policy": POLICY,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      });
      response.end(body);
    };
    const { host, origin: from } = request.headers;
    const allowed = `http://${host}` === origin && (from === undefined || from === origin);
    if (!allowed || !request.url?.startsWith(base)) return reply(404);
    const name = decodeURIComponent(request.url.slice(base.length));
    if (request.method === "POST") {
      const frame = /^frame\/(\d+)$/.exec(name)?.[1];
      if (!frame) return reply(404);
      receive(request, Number(frame)).then(reply, () => reply(500));
      return;
    }
    const script = scripts.get(name);
    const asset = name.startsWith("asset/") ? assets.get(name.slice(6)) : undefined;
    if (!name) reply(200, "text/html", PAGE);
    else if (name === "job.json") reply(200, "application/json", JSON.stringify(job));
    else if (script) reply(200, "text/javascript", script);
    else if (asset) reply(200, "application/octet-stream", asset);
    else reply(404);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: origin + base,
    async close() {
      const done = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await done;
    },
  };
}
