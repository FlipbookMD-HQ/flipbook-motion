import pkg from "../package.json" with { type: "json" };

export const version: string = pkg.version;
export { createProject } from "./create.js";
export { evaluate, type ClipState, type NodeState, type SceneState } from "./evaluate.js";
export type { Quality } from "./encoder.js";
export { type ExportOptions, type ExportResult, exportScene } from "./export.js";
export { formatIssue, MotionError } from "./issues.js";
export { type Preview, type PreviewOptions, startPreview } from "./preview.js";
export { type Located, locate, type Project } from "./project.js";
export {
  checkProject,
  type CheckResult,
  inspectFile,
  type LoadedScene,
  type LoadOptions,
  loadScene,
  trackOf,
} from "./load.js";
export * from "./browser.js";
export type { TimingMap } from "./timing.js";
