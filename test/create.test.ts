import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkProject, createProject, loadScene, version } from "../src/index.js";
import pkg from "../package.json" with { type: "json" };
import { run, tempDir } from "./helpers.js";

const rejects = (code: string) => ({ issues: [expect.objectContaining({ code })] });

describe("package", () => {
  it("reports its version", () => expect(version).toBe(pkg.version));
});

describe("createProject", () => {
  it("creates a starter that passes the check with no warnings", async () => {
    const dir = path.join(await tempDir(), "new", "video");
    const { files } = await createProject(dir);
    for (const file of files) expect((await fs.stat(path.join(dir, file))).isFile()).toBe(true);
    expect(await checkProject(dir)).toMatchObject({
      ok: true,
      errors: [],
      warnings: [],
      project: { title: "video" },
    });
    const { scene, timing } = await loadScene(dir);
    expect(scene).toMatchObject({ duration: 8, fps: 30 });
    expect(timing?.beats).toHaveLength(16);
    // The music can be changed too: the project names the score that its track was made from.
    expect(await fs.readFile(path.join(dir, "project.yml"), "utf8")).toContain("score: track.score.yml");
    const score = await fs.readFile(path.join(dir, "track.score.yml"), "utf8");
    for (const part of Object.keys(timing!.energy.parts)) expect(score).toContain(`id: ${part}\n`);
  });

  it("uses an existing empty folder", async () => {
    const dir = await tempDir();
    await createProject(dir);
    expect((await checkProject(dir)).ok).toBe(true);
  });

  it.each(["my file.txt", ".hidden"])("leaves a folder with %s unchanged", async (name) => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, name), "mine");
    await expect(createProject(dir)).rejects.toMatchObject(rejects("PROJECT_EXISTS"));
    expect(await fs.readdir(dir)).toEqual([name]);
    expect(await fs.readFile(path.join(dir, name), "utf8")).toBe("mine");
  });

  it("does not replace a file with the same name as the folder", async () => {
    const file = path.join(await tempDir(), "taken");
    await fs.writeFile(file, "mine");
    await expect(createProject(file)).rejects.toMatchObject(rejects("PROJECT_EXISTS"));
    expect(await fs.readFile(file, "utf8")).toBe("mine");
  });

  it.each(["with spaces", "vídeo número um", "映像"])("supports the folder name %s", async (name) => {
    const dir = path.join(await tempDir(), name);
    await createProject(dir);
    expect(await checkProject(dir)).toMatchObject({ ok: true, project: { title: name } });
  });

  it.each(['Quotes " and: colons #1', "yes", "- list", "42"])("keeps the title %s", async (title) => {
    const dir = path.join(await tempDir(), "video");
    await createProject(dir, { title });
    expect(await checkProject(dir)).toMatchObject({ ok: true, project: { title } });
  });

  it.each(["", "   ", "x".repeat(81)])("rejects a bad title before writing", async (title) => {
    const dir = path.join(await tempDir(), "video");
    await expect(createProject(dir, { title })).rejects.toMatchObject(rejects("PROJECT_INVALID"));
    await expect(fs.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.getuid?.() === 0)("explains a folder that cannot be written", async () => {
    const parent = await tempDir();
    await fs.chmod(parent, 0o500);
    await expect(createProject(path.join(parent, "video"))).rejects.toMatchObject(rejects("WRITE_FAILED"));
    await fs.chmod(parent, 0o700);
  });
});

describe("commands", () => {
  it("creates and checks a project", async () => {
    const dir = path.join(await tempDir(), "video");
    expect(await run("new", dir, "--title", "My clip")).toMatchObject({ code: 0, err: "" });
    const checked = await run("check", dir);
    expect(checked).toMatchObject({ code: 0, err: "" });
    expect(checked.out).toContain("My clip is ready");
  });

  it("prints one JSON result for check", async () => {
    const dir = path.join(await tempDir(), "video");
    await createProject(dir);
    const good = await run("check", dir, "--json");
    expect(good.code).toBe(0);
    expect(JSON.parse(good.out)).toEqual({ ok: true, files: ["main.scene.yml"], warnings: [], errors: [] });
    const bad = await run("check", path.join(dir, "nope"), "--json");
    expect(bad).toMatchObject({ code: 1, err: "" });
    expect(JSON.parse(bad.out)).toMatchObject({ ok: false, errors: [{ code: "PROJECT_INVALID" }] });
  });

  it.each([
    [["new"]],
    [["new", "a", "b"]],
    [["check", "--nope"]],
    [["check", "a", "b"]],
    [["nope"]],
    [["new", "a", "--title"]],
  ])("explains wrong use: %j", async (args) => {
    const result = await run(...args);
    expect(result.code).toBe(1);
    expect(result.err).toContain("[USAGE_INVALID]");
  });

  it("shows help", async () => {
    expect(await run()).toMatchObject({ code: 0, out: expect.stringContaining("flipbook motion new") });
  });
});
