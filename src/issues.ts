/** Error and warning codes. The catalog lives in the plan: motion-score/tech-spec/errors-edge-cases.md. */
export type IssueCode =
  | "PROJECT_EXISTS"
  | "PROJECT_INVALID"
  | "SCENE_INVALID"
  | "VERSION_UNSUPPORTED"
  | "PATH_OUTSIDE_PROJECT"
  | "ASSET_MISSING"
  | "ASSET_UNSUPPORTED"
  | "TIMING_MISSING"
  | "TIMING_MISMATCH"
  | "WRITE_FAILED"
  | "PORT_IN_USE"
  | "CHROMIUM_MISSING"
  | "FFMPEG_MISSING"
  | "WEBGL_UNAVAILABLE"
  | "RENDER_FAILED"
  | "ENCODE_FAILED"
  | "CANCELLED"
  | "SOFTWARE_RENDERING"
  | "VIDEO_TOO_LARGE_FOR_DECK"
  | "USAGE_INVALID"
  | "FRAMING_DEFAULTED";

export interface Issue {
  code: IssueCode;
  message: string;
  /** How to fix it. */
  hint: string;
  /** The file with the mistake, relative to the project folder. */
  file?: string;
  /** The field inside the file, for example `animations[2].part`. */
  path?: string;
  line?: number;
}

/** Carries every problem found, so a user can fix them in one go. */
export class MotionError extends Error {
  readonly issues: Issue[];

  constructor(issues: Issue[]) {
    super(issues.map(formatIssue).join("\n"));
    this.name = "MotionError";
    this.issues = issues;
  }
}

export function formatIssue(issue: Issue): string {
  const place = [issue.file && (issue.line ? `${issue.file}:${issue.line}` : issue.file), issue.path]
    .filter(Boolean)
    .join(" ");
  const text = `[${issue.code}] ${place ? `${place}: ` : ""}${issue.message} ${issue.hint}`;
  // Field names and YAML messages can hold text from the file. Keep it from controlling the terminal.
  return text.replace(/\p{Cc}/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}
