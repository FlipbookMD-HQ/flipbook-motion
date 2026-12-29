import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, promises as fs, watch } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { isInside } from "./files.js";
import { errorCode, type Issue, MotionError } from "./issues.js";
import { previewPage } from "./page.js";
import { locate } from "./project.js";
import { loadScene } from "./load.js";
import type { Format, Scene } from "./scene.js";
import type { TimingMap } from "./timing.js";

export interface PreviewUpdate {
  /** True for the check at the start, false after a file changes. */
  first: boolean;
  errors: Issue[];
  warnings: Issue[];
}

export interface PreviewOptions {
  /** Shows one format at first. The default is both, side by side. */
  format?: Format;
  /** The default is any free port. */
  port?: number;
  onUpdate?(update: PreviewUpdate): void;
}

export interface Preview {
  /** Opens the preview. It holds a secret, so other pages and users cannot read the project. */
  url: string;
  close(): Promise<void>;
}

/** What `GET /api/scene` returns. */
export interface PreviewState {
  /** Changes with every update. */
  revision: number;
  title: string;
  /** The last scene that could be read. It stays while a file has a mistake. */
  view: {
    scene: Scene;
    timing: TimingMap | null;
    audio: string | null;
    assets: Record<string, string>;
  } | null;
  errors: Issue[];
  warnings: Issue[];
}

// Both dist/ and src/ sit beside player/.
const PLAYER = fileURLToPath(new URL("../player/", import.meta.url));
const SCRIPTS = ["/player.js", "/preview.js"];
const TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
};
/** Editors and exports write several times in a row, so wait until they are done. */
const SETTLE_MS = 120;

const secret = () => randomBytes(32).toString("base64url");
const digest = (text: string) => createHash("sha256").update(text).digest();
const matches = (given: string | null | undefined, wanted: string) =>
  typeof given === "string" && timingSafeEqual(digest(given), digest(wanted));

/** Reads the project again and again. Remembers the last view that worked. */
function createProjectReader(input: string, root: string) {
  let state: PreviewState = { revision: 0, title: "", view: null, errors: [], warnings: [] };
  /** The only files that the preview may read, by id. */
  let files = new Map<string, string>();

  /** An id changes with the file, so the page knows what to load again. */
  async function idOf(file: string): Promise<string> {
    const { mtimeMs, size } = await fs.stat(file);
    return digest(`${file}\0${mtimeMs}\0${size}`).toString("hex").slice(0, 32);
  }

  async function read(): Promise<Omit<PreviewState, "revision">> {
    try {
      const { project } = await locate(input);
      const { scene, timing, warnings, skipped, sources } = await loadScene(input, { skipBroken: true });
      const found = new Map<string, string>();
      const add = async (file: string) => {
        const id = await idOf(file);
        found.set(id, file);
        return `/files/${id}`;
      };
      const audio = sources.audio && (await add(sources.audio));
      const assets: Record<string, string> = {};
      for (const [src, file] of Object.entries(sources.assets)) assets[src] = await add(file);
      files = found;
      const title = project?.title ?? path.basename(input);
      return { title, view: { scene, timing, audio, assets }, errors: skipped, warnings };
    } catch (error) {
      const errors: Issue[] =
        error instanceof MotionError
          ? error.issues
          : [
              {
                code: "PROJECT_INVALID",
                message: `The project could not be read (${errorCode(error) ?? "unknown error"}).`,
                hint: "Check that its files exist and can be opened.",
              },
            ];
      return { title: state.title, view: state.view, errors, warnings: [] };
    }
  }

  return {
    get state() {
      return state;
    },
    /** Returns whether anything changed. */
    async refresh(): Promise<boolean> {
      const next = { ...(await read()), revision: state.revision };
      if (state.revision && JSON.stringify(next) === JSON.stringify(state)) return false;
      state = { ...next, revision: state.revision + 1 };
      return true;
    },
    /** The file of an id, if it is still inside the project. */
    async file(id: string): Promise<string | null> {
      const file = files.get(id);
      const real = file && (await fs.realpath(file).catch(() => null));
      return real && isInside(root, real) ? real : null;
    },
  };
}

/** Serves a page that plays a scene with its track, only to someone who has the returned address. */
export async function startPreview(input: string, options: PreviewOptions = {}): Promise<Preview> {
  const { root } = await locate(input);
  const project = createProjectReader(input, root);
  const token = secret();
  const session = secret();
  const pages = new Set<ServerResponse>();
  let origin = "";

  /** One check before every request. Returns the status that refuses it, or 0. */
  function refuse(request: IncomingMessage): number {
    if (request.method !== "GET") return 405;
    // Another website can point its own name at this computer, but cannot fake these headers.
    if (`http://${request.headers.host}` !== origin) return 403;
    if (request.headers.origin !== undefined && request.headers.origin !== origin) return 403;
    return 0;
  }
  const cookieName = () => `motion_preview_${new URL(origin).port}`;
  const signedIn = (request: IncomingMessage) => {
    const cookies = (request.headers.cookie ?? "").split(/;\s*/);
    const own = cookies.find((cookie) => cookie.startsWith(`${cookieName()}=`));
    return matches(own?.slice(cookieName().length + 1), session);
  };
  const announce = (page: ServerResponse) => {
    const { revision, errors } = project.state;
    page.write(`event: ${errors.length ? "problem" : "reload"}\ndata: ${revision}\n\n`);
  };

  async function send(response: ServerResponse, file: string, type: string) {
    const handle = await fs.open(file);
    try {
      const { size } = await handle.stat();
      response.writeHead(200, { "content-type": type, "content-length": size });
      // The file can grow while it is sent. Never send more than was promised.
      if (size)
        await pipeline(createReadStream("", { fd: handle, end: size - 1, autoClose: false }), response);
      else response.end();
    } finally {
      await handle.close();
    }
  }

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("cross-origin-resource-policy", "same-origin");
    const fail = (status: number, text: string) => {
      response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
    };
    const refused = refuse(request);
    if (refused) return fail(refused, "This request is not allowed.");
    const { pathname, searchParams } = new URL(request.url ?? "/", origin);
    if (pathname === "/" && matches(searchParams.get("token"), token)) {
      // Move the secret out of the address, so it is not left in the browser's history.
      const cookie = `${cookieName()}=${session}; HttpOnly; SameSite=Strict; Path=/`;
      response.writeHead(303, { "set-cookie": cookie, location: "/" }).end();
      return;
    }
    if (!signedIn(request)) return fail(401, "Open the address that the preview command printed.");

    if (pathname === "/") {
      const nonce = secret();
      response.setHeader(
        "content-security-policy",
        [
          "default-src 'none'",
          "script-src 'self'",
          `style-src 'nonce-${nonce}'`,
          // Characters unpack their own images as blobs. Nothing comes from the internet.
          "connect-src 'self' blob:",
          "img-src 'self' blob: data:",
          "font-src data:",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join("; "),
      );
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(previewPage(nonce, options.format));
    } else if (pathname === "/api/scene") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(project.state));
    } else if (pathname === "/events") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      pages.add(response);
      response.on("close", () => pages.delete(response));
      announce(response);
    } else if (SCRIPTS.includes(pathname)) {
      await send(response, path.join(PLAYER, pathname), "text/javascript; charset=utf-8");
    } else {
      const id = /^\/files\/([0-9a-f]{32})$/.exec(pathname)?.[1];
      const file = id ? await project.file(id) : null;
      if (!file) return fail(404, "Not found.");
      await send(response, file, TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream");
    }
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => {
      // The page left, or a file disappeared while it was read.
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error) => {
      const taken = errorCode(error) === "EADDRINUSE" || errorCode(error) === "EACCES";
      if (!taken) return reject(error);
      const message = `Port ${options.port} cannot be used.`;
      const hint = "Choose another one, or leave out --port to use any free port.";
      reject(new MotionError([{ code: "PORT_IN_USE", message, hint }]));
    });
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let closed = false;
  const update = async (first = false) => {
    if (!(await project.refresh()) || closed) return;
    const { errors, warnings } = project.state;
    options.onUpdate?.({ first, errors, warnings });
    for (const page of pages) announce(page);
  };
  // Watch before the first read, so that no change is missed in between. Reads never overlap.
  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  const watcher = watch(root, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => (queue = queue.then(() => update())), SETTLE_MS);
  });
  watcher.on("error", () => {});
  queue = queue.then(() => update(true));
  await queue;

  return {
    url: `${origin}/?token=${token}`,
    async close() {
      closed = true;
      clearTimeout(timer);
      watcher.close();
      await queue;
      const done = new Promise((resolve) => server.close(resolve));
      for (const page of pages) page.end();
      server.closeAllConnections();
      await done;
    },
  };
}
