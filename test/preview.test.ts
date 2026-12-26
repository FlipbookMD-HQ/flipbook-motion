import { promises as fs } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Preview, type PreviewOptions, startPreview } from "../src/index.js";
import type { PreviewState } from "../src/preview.js";
import { project, run, tempDir } from "./helpers.js";

const open: Preview[] = [];
afterEach(() => Promise.all(open.splice(0).map((preview) => preview.close())));

/** Node's fetch does not allow a false Host header, so this uses plain HTTP. */
function get(url: string, headers: Record<string, string> = {}, method = "GET") {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const sent = request(url, { method, headers }, (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("end", () =>
          resolve({
            status: response.statusCode!,
            headers: response.headers,
            body: Buffer.concat(parts).toString("latin1"),
          }),
        );
      });
      sent.on("error", reject).end();
    },
  );
}

async function start(dir: string, options?: PreviewOptions) {
  const preview = await startPreview(dir, options);
  open.push(preview);
  const { origin } = new URL(preview.url);
  const entry = await get(preview.url);
  const cookie = String(entry.headers["set-cookie"]).split(";")[0]!;
  const state = async () => JSON.parse((await get(`${origin}/api/scene`, { cookie })).body) as PreviewState;
  return { ...preview, origin, entry, cookie, state };
}

describe("preview access", () => {
  it("exchanges the token for a cookie that scripts cannot read", async () => {
    const { url, entry, origin, cookie } = await start(await project());
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect(entry).toMatchObject({ status: 303, headers: { location: "/" } });
    expect(String(entry.headers["set-cookie"])).toMatch(/; HttpOnly; SameSite=Strict/);
    expect(cookie).not.toContain(new URL(url).searchParams.get("token"));
    const page = await get(origin, { cookie });
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
  });

  it("refuses everything without the token or cookie", async () => {
    const { origin, state, cookie } = await start(await project());
    const audio = (await state()).view!.audio!;
    for (const target of ["/", "/?token=wrong", "/?token=", "/api/scene", "/events", "/player.js", audio]) {
      expect((await get(origin + target)).status, target).toBe(401);
      expect((await get(origin + target, { cookie: `${cookie}x` })).status, target).toBe(401);
    }
  });

  it("refuses other hosts, other websites and other methods", async () => {
    const { origin, url, cookie } = await start(await project());
    const { port } = new URL(origin);
    expect((await get(url, { host: `evil.example:${port}` })).status).toBe(403);
    expect((await get(`${origin}/api/scene`, { cookie, host: `localhost:${port}` })).status).toBe(403);
    expect((await get(`${origin}/api/scene`, { cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await get(`${origin}/api/scene`, { cookie, origin: "null" })).status).toBe(403);
    expect((await get(`${origin}/api/scene`, { cookie, origin })).status).toBe(200);
    expect((await get(`${origin}/api/scene`, { cookie }, "POST")).status).toBe(405);
  });

  it("reads only the files of the scene", async () => {
    const dir = await project({ "secret.txt": "secret" });
    const { origin, cookie, state } = await start(dir);
    const { audio, assets } = (await state()).view!;
    const robot = await get(origin + assets["assets/robot.glb"]!, { cookie });
    expect(robot).toMatchObject({ status: 200, headers: { "content-type": "model/gltf-binary" } });
    expect(robot.body.startsWith("glTF")).toBe(true);
    expect((await get(origin + audio!, { cookie })).body.startsWith("RIFF")).toBe(true);
    for (const target of [
      "/secret.txt",
      "/files/secret.txt",
      "/files/../secret.txt",
      "/files/%2e%2e%2fsecret.txt",
      `/files/${"0".repeat(32)}`,
      "/main.scene.yml",
      "/../package.json",
    ]) {
      expect((await get(origin + target, { cookie })).status, target).toBe(404);
    }
  });

  it.skipIf(process.platform === "win32")("does not follow a file that became a link out", async () => {
    const dir = await project();
    const { origin, cookie, state } = await start(dir);
    const robot = (await state()).view!.assets["assets/robot.glb"]!;
    const secret = path.join(await tempDir(), "secret.glb");
    await fs.writeFile(secret, "secret");
    await fs.rm(path.join(dir, "assets/robot.glb"));
    await fs.symlink(secret, path.join(dir, "assets/robot.glb"));
    expect((await get(origin + robot, { cookie })).status).toBe(404);
  });

  it("explains a used port, a wrong path and wrong options", async () => {
    const dir = await project();
    const { origin } = await start(dir);
    const port = Number(new URL(origin).port);
    await expect(startPreview(dir, { port })).rejects.toMatchObject({ issues: [{ code: "PORT_IN_USE" }] });
    expect(await run("preview", dir, "--port", String(port))).toMatchObject({
      code: 1,
      err: expect.stringContaining("[PORT_IN_USE]"),
    });
    await expect(startPreview(path.join(dir, "nope"))).rejects.toMatchObject({
      issues: [{ code: "PROJECT_INVALID" }],
    });
    for (const wrong of [
      ["--port", "x"],
      ["--port", "70000"],
      ["--format", "1x1"],
      ["a", "b"],
    ]) {
      expect((await run("preview", ...wrong)).err, wrong.join(" ")).toContain("[USAGE_INVALID]");
    }
  });

  it("stops completely, also with an open page", async () => {
    const { origin, cookie, close } = await start(await project());
    const events = request(`${origin}/events`, { headers: { cookie } });
    const ended = new Promise((resolve) => events.on("response", (r) => r.on("close", resolve).resume()));
    events.on("error", () => {}).end();
    await new Promise((resolve) => events.on("response", resolve));
    await close();
    await ended;
    await expect(get(origin, { cookie })).rejects.toThrow("ECONNREFUSED");
  });
});

describe("preview updates", () => {
  it("keeps the last good scene while a file has a mistake", async () => {
    const dir = await project();
    const file = path.join(dir, "main.scene.yml");
    const good = await fs.readFile(file, "utf8");
    let waiting = () => {};
    const updates: string[][] = [];
    const { state } = await start(dir, {
      onUpdate: ({ errors }) => {
        updates.push(errors.map(({ code }) => code));
        waiting();
      },
    });
    const save = async (text: string) => {
      const updated = new Promise<void>((resolve) => (waiting = resolve));
      await fs.writeFile(file, text);
      await updated;
      return state();
    };
    const before = await state();
    const broken = await save(good.replace("version: 1", "version: 1\nnope: 1"));
    expect(broken.errors).toEqual([expect.objectContaining({ code: "SCENE_INVALID", path: "nope" })]);
    expect(broken.view).toEqual(before.view);
    expect(broken.revision).toBe(before.revision + 1);
    const fixed = await save(good.replace("Hello, Motion", "Hello again"));
    expect(fixed.errors).toEqual([]);
    expect(fixed.view!.scene.nodes.find(({ id }) => id === "title")!.text).toBe("Hello again");
    // Nothing changed for the scene, so there is no update.
    await fs.writeFile(path.join(dir, "notes.txt"), "mine");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(updates).toEqual([[], ["SCENE_INVALID"], []]);
  });

  it("starts with a mistake, and leaves out only a broken character", async () => {
    const wrong = await start(await project({ "main.scene.yml": "version: 1\n" }));
    expect(await wrong.state()).toMatchObject({ view: null, errors: [{ code: "SCENE_INVALID" }] });
    const broken = await start(await project({ "assets/robot.glb": "not a robot" }));
    const { view, errors } = await broken.state();
    expect(errors).toEqual([expect.objectContaining({ code: "ASSET_UNSUPPORTED" })]);
    expect(view!.scene.nodes.map(({ id }) => id)).not.toContain("robot");
  });
});
