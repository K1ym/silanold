import type { SilanExecutionTurnItem } from "@t3tools/contracts/silan/execution";

export interface WorkBoundaryViolation {
  readonly kind: "write" | "externalAction";
  readonly detail: string;
}

const normalizeSlashes = (value: string) => value.replaceAll("\\", "/");

function resolveSegments(base: string, candidate: string): string {
  const parts = `${base}/${candidate}`.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

function pathOutsideCwd(candidate: string, cwd: string): boolean {
  const absolute = /^[/\\]|^[A-Za-z]:[\\/]/u.test(candidate);
  if (!absolute && !candidate.startsWith("..")) return false;
  const resolved = absolute
    ? resolveSegments("", normalizeSlashes(candidate))
    : resolveSegments(normalizeSlashes(cwd), candidate);
  const base = `${resolveSegments("", normalizeSlashes(cwd))}/`;
  return resolved !== base.slice(0, -1) && !resolved.startsWith(base);
}

// Commands that leave the machine or push data outward. Best-effort text
// scanning; an executor can always hide an indirect write.
const externalCommand =
  /\bgit\s+(?:-[a-zA-Z]+\s+)*push\b|\b(?:scp|rsync)\b|\b(?:curl|wget)\b[^\n|;]*(?:\s-d\b|\s--data(?:-[^\s]*)?\b|\s--post(?:-[^\s]*)?\b|\s-T\b|\s--upload-file\b|\s-F\b|\s--form\b)/iu;

// A shell token is a quoted or bare word, or an operator. Output redirections
// stay distinct from command separators so their write target can be read.
const shellToken = /"([^"\n]*)"|'([^'\n]*)'|([0-9&]*>>?\|?|[;|&()<]+|\n)|([^\s'";|&()<>]+)/gu;
const outputRedirect = /^[0-9&]*>>?\|?$/u;
// Targets carried by expansion cannot be resolved from the command text.
const dynamicTarget = /\$|`/u;
// The null device and the stdio aliases are sinks, not file writes.
const sinkPath = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);

// Every non-option operand is written, created or deleted.
const operands = (args: ReadonlyArray<string>) => {
  const targets: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (options && arg.startsWith("-")) continue;
    targets.push(arg);
  }
  return targets;
};

// cp/install/ln write only their destination; mv also deletes each source.
const destination = (args: ReadonlyArray<string>, sources: boolean) => {
  const positional: string[] = [];
  const targets: string[] = [];
  let options = true;
  for (const [index, arg] of args.entries()) {
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (options && (arg === "-t" || arg === "--target-directory")) {
      const directory = args[index + 1];
      if (directory !== undefined) targets.push(directory);
      continue;
    }
    if (options && arg.startsWith("--target-directory=")) {
      targets.push(arg.slice("--target-directory=".length));
      continue;
    }
    if (options && arg.startsWith("-")) continue;
    positional.push(arg);
  }
  if (sources || targets.length > 0) return [...targets, ...positional];
  const last = positional.at(-1);
  return last === undefined ? [] : [last];
};

// sed -i/perl -i rewrite their file operands; -e/-f consume a script argument.
const inlineEdit = (args: ReadonlyArray<string>) => {
  const targets: string[] = [];
  let options = true;
  let inline = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (!options || !arg.startsWith("-")) {
      if (inline) targets.push(arg);
      continue;
    }
    if (arg === "-e" || arg === "-f") {
      index += 1;
      continue;
    }
    if (/^-[^-]*i/u.test(arg)) inline = true;
  }
  return targets;
};

// Download clients write only where their output option points.
const optionTargets =
  (...flags: string[]) =>
  (args: ReadonlyArray<string>) => {
    const targets: string[] = [];
    for (const [index, arg] of args.entries()) {
      if (flags.includes(arg)) {
        const next = args[index + 1];
        if (next !== undefined) targets.push(next);
        continue;
      }
      const long = flags.find((flag) => flag.startsWith("--") && arg.startsWith(`${flag}=`));
      if (long !== undefined) {
        targets.push(arg.slice(long.length + 1));
        continue;
      }
      const short = flags.find(
        (flag) => !flag.startsWith("--") && arg.startsWith(flag) && arg.length > flag.length,
      );
      if (short !== undefined) targets.push(arg.slice(short.length));
    }
    return targets;
  };

const writeVerbs: Record<string, (args: ReadonlyArray<string>) => ReadonlyArray<string>> = {
  rm: operands,
  rmdir: operands,
  mkdir: operands,
  touch: operands,
  tee: operands,
  chmod: operands,
  chown: operands,
  setfacl: operands,
  mv: (args) => destination(args, true),
  cp: (args) => destination(args, false),
  install: (args) => destination(args, false),
  ln: (args) => destination(args, false),
  dd: (args) => args.flatMap((arg) => (arg.startsWith("of=") ? [arg.slice(3)] : [])),
  curl: optionTargets("-o", "--output"),
  wget: optionTargets("-o", "-O", "-P", "--output", "--output-document", "--directory-prefix"),
  sed: inlineEdit,
  perl: inlineEdit,
};

// Wrappers execute another command; their own flags may consume values and
// `env` additionally consumes VAR=value assignments before the command word.
const wrapperValueFlags: Record<string, ReadonlyArray<string>> = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-T", "-R"],
  env: ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"],
  nice: ["-n"],
  ionice: ["-c", "-n", "-p", "-t"],
  time: ["-o", "-f"],
  stdbuf: ["-o", "-e", "-i"],
  nohup: [],
  exec: ["-a", "-l"],
  command: [],
  builtin: [],
  xargs: [
    "-a",
    "-d",
    "-e",
    "-E",
    "-i",
    "-I",
    "-L",
    "-n",
    "-P",
    "-s",
    "--arg-file",
    "--delimiter",
    "--eof",
    "--max-args",
    "--max-chars",
    "--max-lines",
    "--max-procs",
    "--replace",
  ],
  busybox: [],
};

const shells = new Set(["sh", "bash", "dash", "zsh", "ksh"]);

interface SimpleCommand {
  readonly verb: string;
  readonly args: ReadonlyArray<string>;
}

// Splits a command line into simple commands plus redirection targets. Words
// are unquoted; `>`/`>>` targets count as writes while `<` targets are reads.
function splitCommands(command: string): {
  readonly commands: SimpleCommand[];
  readonly targets: string[];
} {
  const commands: SimpleCommand[] = [];
  const targets: string[] = [];
  let verb: string | undefined;
  let args: string[] = [];
  let commandStart = true;
  let redirect = false;
  const flush = () => {
    if (verb !== undefined) commands.push({ verb, args });
    verb = undefined;
    args = [];
  };
  for (const match of command.matchAll(shellToken)) {
    const op = match[3];
    if (op !== undefined) {
      if (outputRedirect.test(op)) redirect = true;
      else {
        redirect = false;
        commandStart = true;
        flush();
      }
      continue;
    }
    const word = match[1] ?? match[2] ?? match[4] ?? "";
    if (redirect) {
      redirect = false;
      targets.push(word);
      continue;
    }
    if (commandStart) {
      commandStart = false;
      verb = word;
      continue;
    }
    args.push(word);
  }
  flush();
  return { commands, targets };
}

function commandTargets(command: SimpleCommand, depth: number): ReadonlyArray<string> {
  const base = command.verb.slice(command.verb.lastIndexOf("/") + 1);
  if (depth < 2 && shells.has(base)) {
    const index = command.args.indexOf("-c");
    const script = index < 0 ? undefined : command.args[index + 1];
    return script === undefined ? [] : writeTargets(script, depth + 1);
  }
  const flags = depth < 2 ? wrapperValueFlags[base] : undefined;
  if (flags !== undefined) {
    let index = 0;
    for (; index < command.args.length; index += 1) {
      const arg = command.args[index]!;
      if (arg === "--") {
        index += 1;
        break;
      }
      if (flags.includes(arg)) {
        index += 1;
        continue;
      }
      if (arg.startsWith("-")) continue;
      if (base === "env" && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg)) continue;
      break;
    }
    const next = command.args[index];
    if (next === undefined) return [];
    return commandTargets({ verb: next, args: command.args.slice(index + 1) }, depth + 1);
  }
  const rule = writeVerbs[base];
  return rule === undefined ? [] : rule(command.args);
}

// Only operands a command actually writes, deletes or modifies are collected:
// redirection targets, mutating verbs' destinations, and download options.
// Paths a command merely reads never reach pathOutsideCwd.
function writeTargets(command: string, depth = 0): string[] {
  const { commands, targets } = splitCommands(command);
  for (const entry of commands) targets.push(...commandTargets(entry, depth));
  return targets;
}

// A dynamic target ($f, $(...), `...`) cannot be checked, so a command whose
// write target is unresolved falls back to flagging any outside word it holds.
function outsideTokenIn(command: string, cwd: string): boolean {
  for (const match of command.matchAll(shellToken)) {
    if (match[3] !== undefined) continue;
    const token = match[1] ?? match[2] ?? match[4] ?? "";
    if (token !== "" && !sinkPath.has(token) && pathOutsideCwd(normalizeSlashes(token), cwd))
      return true;
  }
  return false;
}

/**
 * Scans the turn items a provider reported for evidence that an attempt wrote
 * outside its working directory or reached outward. This is best-effort:
 * provider events only cover what the provider chose to report, so a clean
 * result cannot prove no indirect write happened.
 */
export function detectWorkBoundaryViolations(input: {
  readonly cwd: string;
  readonly turnItems: ReadonlyArray<SilanExecutionTurnItem>;
}): WorkBoundaryViolation[] {
  const violations: WorkBoundaryViolation[] = [];
  for (const item of input.turnItems) {
    if (item.type === "file_change") {
      const candidates = [
        item.fileName,
        ...(item.changes ?? []).flatMap((change) =>
          change.oldPath === undefined ? [change.path] : [change.path, change.oldPath],
        ),
      ];
      for (const candidate of candidates) {
        if (pathOutsideCwd(candidate, input.cwd)) {
          violations.push({ kind: "write", detail: `file change outside cwd: ${candidate}` });
          break;
        }
      }
      continue;
    }
    if (item.type !== "command_execution") continue;
    const command = item.input;
    if (externalCommand.test(command)) {
      violations.push({
        kind: "externalAction",
        detail: `outward action: ${command.slice(0, 120)}`,
      });
      continue;
    }
    const targets = writeTargets(command);
    if (
      targets.some(
        (target) => !sinkPath.has(target) && pathOutsideCwd(normalizeSlashes(target), input.cwd),
      ) ||
      (targets.some((target) => dynamicTarget.test(target)) && outsideTokenIn(command, input.cwd))
    ) {
      violations.push({
        kind: "write",
        detail: `command writes outside cwd: ${command.slice(0, 120)}`,
      });
    }
  }
  return violations;
}
