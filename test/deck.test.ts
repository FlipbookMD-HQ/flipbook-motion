import { promises as fs } from "node:fs";
import path from "node:path";
import { checkAsset, discoverPresentation } from "@flipbook-md/core";
import { expect, it } from "vitest";
import { exportScene } from "../src/index.js";
import { project, tempDir } from "./helpers.js";

it("exports a video that a Flipbook deck accepts and shows as it is", async () => {
  const deck = path.join(await tempDir(), "deck");
  await fs.cp("examples/deck", deck, {
    recursive: true,
    filter: (file) => !["assets", "dist"].includes(path.basename(file)),
  });
  const { files } = await exportScene(await project(), { formats: ["16x9"], fps: 1, quality: "small" });
  const video = await fs.readFile(files[0]!);
  expect(checkAsset("robot.mp4", video)).toEqual({ ext: ".mp4", mime: "video/mp4" });

  await fs.mkdir(path.join(deck, "assets"));
  await fs.writeFile(path.join(deck, "assets/robot.mp4"), video);
  const { slides, warnings } = await discoverPresentation(deck);
  expect(warnings).toEqual([]);
  expect(slides).toHaveLength(3);
  expect(slides[1]!.html).toContain('<video src="/presentation-file/assets/robot.mp4"');
}, 30_000);
