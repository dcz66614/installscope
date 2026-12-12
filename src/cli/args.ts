// P044-T009: argument parsing for the InstallScope CLI
// (PROJECT_BOOK.md §11.3; IMPLEMENTATION_PLAN.md §5 "P044-T009").
//
// Node built-in parsing only — no dependency (no commander), so
// package.json / package-lock.json stay untouched. This module is pure:
// it turns an argv array into a structured command and throws
// `UsageError` for anything it cannot parse. Exit-code mapping lives in
// ./main.ts (usage errors -> exit 2).

export type CliSubcommand = "analyze" | "report" | "demo";

export interface ParsedCliArgs {
  /** Subcommand, or "help" when --help / -h was given (or no args). */
  command: CliSubcommand | "help";
  /** Flag values, keyed by long flag name without the leading `--`. */
  flags: Record<string, string>;
  /** True when --help / -h was present (help wins over any subcommand). */
  help: boolean;
}

/** An argument problem: bad flag, missing value, missing subcommand. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** Long flags that take a value (all other `--x` flags are rejected). */
const VALUE_FLAGS = new Set([
  "cwd",
  "command",
  "shell",
  "format",
  "out",
  "input",
  "manager-version",
]);

/** Which value flags each subcommand accepts. */
const ALLOWED_FLAGS: Record<CliSubcommand, ReadonlySet<string>> = {
  analyze: new Set([
    "cwd",
    "command",
    "shell",
    "format",
    "out",
    "manager-version",
  ]),
  report: new Set(["input", "format", "out"]),
  demo: new Set([]),
};

const SUBCOMMANDS: readonly string[] = ["analyze", "report", "demo"];

/**
 * Parse an argv array (without the node / script entries).
 *
 * Accepted shapes:
 *   installscope analyze --cwd <path> --command "<cmd>" [--shell ...]
 *                      [--format text|json] [--out <file>]
 *                      [--manager-version <version>]
 *   installscope report --input <report.json> [--format text|json|html]
 *                      [--out <file>]
 *   installscope demo
 *   installscope --help | installscope <subcommand> --help
 *
 * Flags accept `--flag value` and `--flag=value`. No positional
 * arguments are accepted; anything else is a UsageError.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const flags: Record<string, string> = {};
  let command: CliSubcommand | undefined;
  let help = false;

  const readValue = (flag: string, value: string | undefined): string => {
    if (value === undefined || value.length === 0) {
      throw new UsageError(`--${flag} requires a non-empty value`);
    }
    return value;
  };

  let i = 0;
  while (i < argv.length) {
    const token = argv[i] as string;
    if (token === "--help" || token === "-h") {
      help = true;
      i += 1;
      continue;
    }
    if (token === "--") {
      throw new UsageError(
        `"--" is not supported; installscope takes no positional arguments`,
      );
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      if (!VALUE_FLAGS.has(name)) {
        throw new UsageError(`unknown flag "--${name}"`);
      }
      if (name in flags) {
        throw new UsageError(`--${name} was given more than once`);
      }
      if (eq !== -1) {
        flags[name] = readValue(name, token.slice(eq + 1));
        i += 1;
      } else {
        flags[name] = readValue(name, argv[i + 1]);
        i += 2;
      }
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      throw new UsageError(`unknown flag "${token}" (only --help / -h exist)`);
    }
    // Positional token: must be the (single) subcommand, before any flag.
    if (command !== undefined) {
      throw new UsageError(
        `unexpected argument "${token}"; installscope takes exactly one subcommand`,
      );
    }
    if (!(SUBCOMMANDS as readonly string[]).includes(token)) {
      throw new UsageError(
        `unknown subcommand "${token}"; expected one of: analyze, report, demo`,
      );
    }
    command = token as CliSubcommand;
    i += 1;
  }

  if (help) {
    return { command: "help", flags, help: true };
  }
  if (command === undefined) {
    return { command: "help", flags, help: true };
  }
  for (const name of Object.keys(flags)) {
    if (!ALLOWED_FLAGS[command].has(name)) {
      throw new UsageError(
        `--${name} is not accepted by "installscope ${command}"`,
      );
    }
  }
  return { command, flags, help: false };
}
