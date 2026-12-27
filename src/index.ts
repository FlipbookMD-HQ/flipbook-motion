import pkg from "../package.json" with { type: "json" };

export const version: string = pkg.version;
export { createProject } from "./create.js";
export { evaluate, type ClipState, type NodeState, type SceneState } from "./evaluate.js";
export type { Quality } from "./encoder.js";
export { type ExportOptions, type ExportResult, exportScene } from "./export.js";
export { formatIssue, type Issue, type IssueCode, MotionError } from "./issues.js";
export { type Preview, type PreviewOptions, startPreview } from "./preview.js";
export type { Project } from "./project.js";
export {
  type Animation,
  checkProject,
  type CheckResult,
  type Ease,
  type Format,
  FORMATS,
  type Framing,
  type LoadedScene,
  type LoadOptions,
  loadScene,
  type Scene,
  type SceneNode,
} from "./scene.js";
export type { TimingMap } from "./timing.js";
