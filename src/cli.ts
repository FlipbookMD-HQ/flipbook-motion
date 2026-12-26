import { parseArgs, type ParseArgsConfig } from "node:util";
import { createProject } from "./create.js";
import { formatIssue, type Issue, MotionError } from "./issues.js";
import { checkProject } from "./scene.js";

const HELP = `Flipbook Motion

Usage:
  flipbook motion new <folder> [--title <text>]
  flipbook motion check [path] [--json]

path is a project folder or a .scene.yml file. It defaults to the current folder.`;

export interface Output {
  out(text: string): void;
  err(text: string): void;
}

const usage = (message: string) =>
  new MotionError([{ code: "USAGE_INVALID", message, hint: "Run: flipbook motion --help" }]);

function parse(args: string[], options: ParseArgsConfig["options"]) {
  try {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    return { values: values as Record<string, unknown>, positionals };
  } catch (error) {
    throw usage((error as Error).message.split(/\.\s/)[0]!.replace(/\.?$/, "."));
  }
}

async function create(args: string[], { out }: Output): Promise<number> {
  const { values, positionals } = parse(args, { title: { type: "string" } });
  const [folder, ...extra] = positionals;
  if (!folder || extra.length) throw usage("Give one folder for the new project.");
  const { files } = await createProject(folder, { title: values.title as string | undefined });
  out(`\n  Flipbook Motion: project created in ${folder}\n`);
  for (const file of files) out(`  ${file}`);
  out("");
  return 0;
}

async function check(args: string[], { out, err }: Output): Promise<number> {
  const { positionals } = parse(args, { json: { type: "boolean" } });
  if (positionals.length > 1) throw usage("Check one path at a time.");
  const { ok, project, files, warnings, errors } = await checkProject(positionals[0] ?? ".");
  if (args.includes("--json")) {
    out(JSON.stringify({ ok, files, warnings, errors }, null, 2));
    return ok ? 0 : 1;
  }
  for (const warning of warnings) err(`  Warning ${formatIssue(warning)}`);
  for (const error of errors) err(`  Error ${formatIssue(error)}`);
  if (ok)
    out(`\n  Flipbook Motion: ${project?.title ?? files[0]} is ready (${files.length} scene(s) checked)\n`);
  return ok ? 0 : 1;
}

/** Runs `flipbook motion <args>` and returns the exit code. The flipbook CLI calls this. */
export async function main(
  args: string[],
  output: Output = { out: (text) => console.log(text), err: (text) => console.error(text) },
): Promise<number> {
  const [command, ...rest] = args;
  try {
    if (command === "new") return await create(rest, output);
    if (command === "check") return await check(rest, output);
    if (!command || ["help", "--help", "-h"].includes(command)) {
      output.out(HELP);
      return 0;
    }
    throw usage(`Unknown command: ${JSON.stringify(command)}.`);
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    const errors: Issue[] = error.issues;
    if (args.includes("--json"))
      output.out(JSON.stringify({ ok: false, files: [], warnings: [], errors }, null, 2));
    else for (const issue of errors) output.err(`  Error ${formatIssue(issue)}`);
    return 1;
  }
}
