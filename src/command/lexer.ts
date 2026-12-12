// P044-T003: command lexer / tokenizer for InstallScope (SPEC 1.0.0).
//
// This file owns the lowest layer of command parsing (PROJECT_BOOK.md §6,
// §6.4, §10.1; IMPLEMENTATION_PLAN.md §5 "P044-T003"):
//
//   - `tokenizeCommand` splits one command string into tokens for the
//     `posix-simple` / `powershell-simple` dialects, honouring single and
//     double quotes, and REJECTS every shell construct outside the
//     supported grammar instead of guessing an AST.
//   - `tokenizeArgv` validates an already-split argv array.
//   - `parseFlags` is the shared flag parser used by the manager parsers
//     (npm.ts / pnpm.ts / uv.ts): long flags, `--flag=value`, short-flag
//     clusters, attached short values, and the `--` separator.
//
// FAIL-CLOSED CONTRACT (applies to this file and every manager parser):
// parsing NEVER throws and NEVER guesses. Any input outside the supported
// grammar returns `{ ok: false, ruleId, reason }` (optionally with the
// identified `manager`), which the resolver layer carries into the
// report's `unknownReasons`. A successful parse is `{ ok: true, ast }`.
//
// Rule IDs emitted by this file (kept stable; see src/command/README.md):
//   shell.compound-command, shell.variable-expansion,
//   shell.unterminated-quote, shell.empty-command,
//   shell.ambiguous-tokenization, shell.comment,
//   command.unknown-flag, command.missing-flag-value,
//   command.duplicate-flag

import type { Manager, ShellDialect } from "../domain/types.js";

// ---------------------------------------------------------------------------
// Result type shared by the lexer and all manager parsers
// ---------------------------------------------------------------------------

/** Discriminated parse result: a parsed AST, or a structured parse
 *  failure. `manager` is set when the failure was produced by a
 *  manager-specific parser (so the report layer can still name the
 *  manager); it is absent when even the manager could not be identified
 *  (e.g. a lexer failure on a compound command). */
export type ParseOutcome<T> =
  | { ok: true; ast: T }
  | { ok: false; ruleId: string; reason: string; manager?: Manager };

export function parseFailure<T>(
  ruleId: string,
  reason: string,
  manager?: Manager,
): ParseOutcome<T> {
  return manager === undefined
    ? { ok: false, ruleId, reason }
    : { ok: false, ruleId, reason, manager };
}

/** One token produced by the lexer. `quoted` is true when any part of
 *  the token came from a quoted span. Quoting affects how the lexer
 *  treats operators/expansions inside the span; it does NOT change how
 *  the manager parsers classify the token (a quoted `"--global"` is
 *  still the `--global` flag once the shell has stripped the quotes). */
export interface LexToken {
  text: string;
  quoted: boolean;
}

/** Internal control-flow exception: thrown by the scanner / flag parser
 *  and converted to a `ParseOutcome` failure at the public boundary, so
 *  no parse failure ever escapes as a thrown error. */
class LexFailure extends Error {
  readonly ruleId: string;
  constructor(ruleId: string, reason: string) {
    super(reason);
    this.name = "LexFailure";
    this.ruleId = ruleId;
  }
}

function fail(ruleId: string, reason: string): never {
  throw new LexFailure(ruleId, reason);
}

// ---------------------------------------------------------------------------
// tokenizeCommand: one command string -> tokens (posix / powershell simple)
// ---------------------------------------------------------------------------

const OPERATOR_CHARS = new Set(["&", ";", "|", ">", "<", "(", ")", "{", "}"]);
const GLOB_CHARS = new Set(["*", "?", "["]);

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\v" || ch === "\f";
}

/**
 * Tokenize a single command string.
 *
 * Accepted: one package-manager command, with single/double-quoted
 * arguments and (POSIX) backslash / (PowerShell) backtick escapes.
 *
 * Rejected as UNKNOWN (never tokenized into a guessed command):
 * - `&&`, `||`, `;`, `|`, `>`, `>>`, `<`, `<<`, `&` (except a leading
 *   PowerShell call operator), `(`, `)`, `{`, `}` — compound / pipeline /
 *   redirection / grouping syntax (PROJECT_BOOK.md §6.4);
 * - `$VAR`, `${VAR}`, `$(...)`, backticks, `~` at token start — variable
 *   expansion, command substitution, tilde expansion;
 * - unquoted `*`, `?`, `[` — glob expansion depends on the filesystem,
 *   so the tokenization would be ambiguous;
 * - `#` at token start — a comment makes the rest of the line ambiguous;
 * - `@(`/`@{` at token start in powershell-simple — subexpressions;
 * - unterminated quotes, a dangling escape, control characters, empty
 *   arguments, or a multi-line string.
 *
 * PowerShell notes: backslash is NOT an escape character (it is a path
 * separator), backtick is; `''` inside single quotes and `""` inside
 * double quotes are escaped quotes. A leading `&` followed by whitespace
 * is the PowerShell call operator and is stripped; any other `&` is a
 * compound operator and is rejected.
 */
export function tokenizeCommand(
  command: string,
  dialect: Exclude<ShellDialect, "argv">,
): ParseOutcome<LexToken[]> {
  try {
    return { ok: true, ast: tokenizeCommandOrThrow(command, dialect) };
  } catch (err) {
    if (err instanceof LexFailure) {
      return parseFailure(err.ruleId, err.message);
    }
    throw err;
  }
}

function tokenizeCommandOrThrow(
  command: string,
  dialect: Exclude<ShellDialect, "argv">,
): LexToken[] {
  if (command.includes("\n") || command.includes("\r")) {
    fail(
      "shell.compound-command",
      "command spans multiple lines; only a single command is supported",
    );
  }
  const isPosix = dialect === "posix-simple";
  // POSIX escape char is backslash; PowerShell escape char is backtick.
  const escapeChar = isPosix ? "\\" : "`";
  const n = command.length;

  const tokens: LexToken[] = [];
  let current = "";
  let currentQuoted = false;
  let i = 0;

  const flush = (): void => {
    if (current.length > 0 || currentQuoted) {
      tokens.push({ text: current, quoted: currentQuoted });
      current = "";
      currentQuoted = false;
    }
  };

  /** Read a single-quoted span starting at `start` (the opening quote).
   *  Contents are literal: no expansion, no operator recognition. */
  const readSingleQuoted = (start: number): { text: string; next: number } => {
    let j = start + 1;
    let out = "";
    while (j < n) {
      const c = command[j];
      if (c === "'") {
        // PowerShell: '' inside single quotes is an escaped quote.
        if (!isPosix && command[j + 1] === "'") {
          out += "'";
          j += 2;
          continue;
        }
        return { text: out, next: j + 1 };
      }
      out += c;
      j++;
    }
    fail(
      "shell.unterminated-quote",
      "unterminated single-quoted string; tokenization is ambiguous",
    );
  };

  /** Read a double-quoted span starting at `start` (the opening quote).
   *  Contents are literal except that an unescaped `$` or backtick still
   *  expands / substitutes in both dialects, so it is rejected. */
  const readDoubleQuoted = (start: number): { text: string; next: number } => {
    let j = start + 1;
    let out = "";
    while (j < n) {
      const c = command[j];
      if (c === '"') {
        // PowerShell: "" inside double quotes is an escaped quote.
        if (!isPosix && command[j + 1] === '"') {
          out += '"';
          j += 2;
          continue;
        }
        return { text: out, next: j + 1 };
      }
      if (c === escapeChar) {
        if (j + 1 >= n) {
          fail(
            "shell.ambiguous-tokenization",
            "dangling escape at the end of a double-quoted string",
          );
        }
        out += command[j + 1];
        j += 2;
        continue;
      }
      if (c === "$") {
        fail(
          "shell.variable-expansion",
          "variable expansion inside double quotes is not supported",
        );
      }
      if (c === "`") {
        fail(
          "shell.compound-command",
          "command substitution with backticks inside double quotes is not supported",
        );
      }
      out += c;
      j++;
    }
    fail(
      "shell.unterminated-quote",
      "unterminated double-quoted string; tokenization is ambiguous",
    );
  };

  while (i < n) {
    const ch = command[i];
    const code = command.charCodeAt(i);
    if (code < 0x20 && !isWhitespace(ch)) {
      fail(
        "shell.ambiguous-tokenization",
        `command contains a control character (U+${code.toString(16).padStart(4, "0")}); tokenization is ambiguous`,
      );
    }
    if (code === 0x7f) {
      fail(
        "shell.ambiguous-tokenization",
        "command contains a DEL character; tokenization is ambiguous",
      );
    }
    if (isWhitespace(ch)) {
      flush();
      i++;
      continue;
    }
    if (ch === "'") {
      const span = readSingleQuoted(i);
      current += span.text;
      currentQuoted = true;
      i = span.next;
      continue;
    }
    if (ch === '"') {
      const span = readDoubleQuoted(i);
      current += span.text;
      currentQuoted = true;
      i = span.next;
      continue;
    }
    if (ch === escapeChar) {
      if (i + 1 >= n) {
        fail(
          "shell.ambiguous-tokenization",
          "dangling escape at the end of the command",
        );
      }
      current += command[i + 1];
      i += 2;
      continue;
    }
    if (OPERATOR_CHARS.has(ch)) {
      // PowerShell call operator: a leading `&` followed by whitespace.
      if (
        !isPosix &&
        ch === "&" &&
        tokens.length === 0 &&
        current.length === 0 &&
        i + 1 < n &&
        isWhitespace(command[i + 1])
      ) {
        i++;
        continue;
      }
      fail(
        "shell.compound-command",
        `unsupported shell operator "${ch}"; compound commands, pipelines and redirections are outside the supported grammar`,
      );
    }
    if (ch === "$") {
      fail(
        "shell.variable-expansion",
        "unquoted variable expansion or command substitution ($...) is not supported",
      );
    }
    if (isPosix && ch === "`") {
      fail(
        "shell.compound-command",
        "command substitution with backticks is not supported",
      );
    }
    if (isPosix && ch === "~" && current.length === 0) {
      fail(
        "shell.variable-expansion",
        "tilde expansion at the start of an argument is not supported",
      );
    }
    if (ch === "#" && current.length === 0) {
      fail(
        "shell.comment",
        "a comment marker (#) makes the rest of the command ambiguous; pass only the package-manager command",
      );
    }
    if (!isPosix && ch === "@" && current.length === 0) {
      const next = command[i + 1];
      if (next === "(" || next === "{") {
        fail(
          "shell.compound-command",
          `unsupported PowerShell subexpression "@${next}"; only a single package-manager command is supported`,
        );
      }
    }
    if (GLOB_CHARS.has(ch)) {
      fail(
        "shell.ambiguous-tokenization",
        `unquoted glob character "${ch}" would be expanded by the shell, so the argument is ambiguous`,
      );
    }
    current += ch;
    i++;
  }

  flush();

  if (tokens.length === 0) {
    fail("shell.empty-command", "command is empty; nothing to parse");
  }
  for (const token of tokens) {
    if (token.text.length === 0) {
      fail(
        "shell.ambiguous-tokenization",
        "command contains an empty argument (e.g. \"\"); empty arguments are not supported",
      );
    }
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// tokenizeArgv: an already-split argv array -> tokens
// ---------------------------------------------------------------------------

const ARGV_OPERATOR_TOKENS = new Set([
  "&&",
  "||",
  ";",
  "|",
  ">",
  ">>",
  "<",
  "<<",
  "&",
  "(",
  ")",
]);

/**
 * Validate an already-split argv array. No shell is involved, so tokens
 * are taken literally — except that a bare shell operator token
 * (`&&`, `;`, `|`, ...), an empty argument, or a NUL byte means the argv
 * came from shell text rather than a real argv array, and is rejected.
 */
export function tokenizeArgv(
  argv: readonly string[],
): ParseOutcome<LexToken[]> {
  try {
    if (argv.length === 0) {
      fail("shell.empty-command", "argv is empty; nothing to parse");
    }
    for (const token of argv) {
      if (token.length === 0) {
        fail(
          "shell.ambiguous-tokenization",
          "argv contains an empty argument; empty arguments are not supported",
        );
      }
      if (token.includes("\0")) {
        fail(
          "shell.ambiguous-tokenization",
          "argv contains a NUL byte; tokenization is ambiguous",
        );
      }
      if (ARGV_OPERATOR_TOKENS.has(token)) {
        fail(
          "shell.compound-command",
          `argv contains shell operator "${token}"; compound commands are outside the supported grammar`,
        );
      }
    }
    return {
      ok: true,
      ast: argv.map((text) => ({ text, quoted: false })),
    };
  } catch (err) {
    if (err instanceof LexFailure) {
      return parseFailure(err.ruleId, err.message);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// parseFlags: shared flag parser for the manager parsers
// ---------------------------------------------------------------------------

type FlagKind = "boolean" | "value" | "repeatableValue";

/** Flag specification for one manager parser.
 *  Keys are canonical names (the long form without `--`, e.g. "global");
 *  each key lists every accepted spelling, e.g. `global: ["--global", "-g"]`.
 *  - `boolean`: a flag that takes no value.
 *  - `value`: a flag that takes exactly one value; giving it twice is an
 *    error (ambiguous).
 *  - `repeatableValue`: a flag that takes one value per occurrence and
 *    may be repeated (e.g. uv `--with`). */
export interface FlagSpec {
  boolean: Readonly<Record<string, readonly string[]>>;
  value: Readonly<Record<string, readonly string[]>>;
  repeatableValue: Readonly<Record<string, readonly string[]>>;
}

export interface ParsedFlags {
  /** Non-flag tokens, in order (package specs, subcommands, ...). */
  positionals: string[];
  /** Canonical keys of boolean flags that were present. */
  booleans: ReadonlySet<string>;
  /** Canonical key -> values in occurrence order. */
  values: ReadonlyMap<string, readonly string[]>;
}

/**
 * Parse flags out of a token list.
 *
 * Supported forms: `--flag`, `--flag=value`, `-g` (short boolean),
 * `-w value` / `-wvalue` (short value flag, attached or separate),
 * combined boolean short clusters (`-gw` is only accepted when every
 * character is a known boolean short), and `--` (everything after it
 * is positional).
 *
 * Rejected as UNKNOWN: unknown flags (including `--no-*` negations and
 * long-flag abbreviations), a value for a boolean flag, a missing value
 * for a value flag (including a following token that itself looks like a
 * flag), and repeating a non-repeatable value flag.
 */
export function parseFlags(
  tokens: readonly string[],
  spec: FlagSpec,
): ParseOutcome<ParsedFlags> {
  try {
    const longLookup = new Map<string, { kind: FlagKind; key: string }>();
    const shortLookup = new Map<string, { kind: FlagKind; key: string }>();
    const register = (
      table: Readonly<Record<string, readonly string[]>>,
      kind: FlagKind,
    ): void => {
      for (const [key, spellings] of Object.entries(table)) {
        for (const spelling of spellings) {
          if (spelling.startsWith("--")) {
            longLookup.set(spelling, { kind, key });
          } else if (spelling.startsWith("-") && spelling.length === 2) {
            shortLookup.set(spelling[1], { kind, key });
          } else {
            fail(
              "command.unknown-flag",
              `internal flag specification error: unsupported spelling "${spelling}"`,
            );
          }
        }
      }
    };
    register(spec.boolean, "boolean");
    register(spec.value, "value");
    register(spec.repeatableValue, "repeatableValue");

    const booleans = new Set<string>();
    const values = new Map<string, string[]>();
    const positionals: string[] = [];

    const recordValue = (entry: { kind: FlagKind; key: string }, value: string): void => {
      if (entry.kind === "repeatableValue") {
        const list = values.get(entry.key) ?? [];
        list.push(value);
        values.set(entry.key, list);
        return;
      }
      if (values.has(entry.key)) {
        fail(
          "command.duplicate-flag",
          `flag "--${entry.key}" was given twice with different values; the intended value is ambiguous`,
        );
      }
      values.set(entry.key, [value]);
    };

    /** A value candidate is missing when there is no next token, when the
     *  next token is the `--` separator, or when it itself looks like a
     *  flag (a lone `-` is accepted as a value). */
    const isMissingValue = (value: string | undefined): boolean =>
      value === undefined ||
      value === "--" ||
      (value.startsWith("-") && value.length > 1);

    let afterDoubleDash = false;
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i];
      if (afterDoubleDash) {
        positionals.push(token);
        i++;
        continue;
      }
      if (token === "--") {
        afterDoubleDash = true;
        i++;
        continue;
      }
      if (token.startsWith("--")) {
        const eq = token.indexOf("=");
        if (eq !== -1) {
          const name = token.slice(0, eq);
          const inlineValue = token.slice(eq + 1);
          const entry = longLookup.get(name);
          if (entry === undefined) {
            fail("command.unknown-flag", `unknown flag "${name}"`);
          }
          if (entry.kind === "boolean") {
            fail(
              "command.unknown-flag",
              `boolean flag "${name}" must not take a value ("${token}")`,
            );
          }
          if (inlineValue.length === 0) {
            fail(
              "command.missing-flag-value",
              `flag "${name}" requires a value`,
            );
          }
          recordValue(entry, inlineValue);
          i++;
          continue;
        }
        const entry = longLookup.get(token);
        if (entry === undefined) {
          fail("command.unknown-flag", `unknown flag "${token}"`);
        }
        if (entry.kind === "boolean") {
          booleans.add(entry.key);
          i++;
          continue;
        }
        const value = tokens[i + 1];
        if (isMissingValue(value)) {
          fail(
            "command.missing-flag-value",
            `flag "${token}" requires a value`,
          );
        }
        recordValue(entry, value as string);
        i += 2;
        continue;
      }
      if (token.startsWith("-") && token.length > 1) {
        const cluster = token.slice(1);
        let j = 0;
        let consumedNext = false;
        while (j < cluster.length) {
          const ch = cluster[j];
          const entry = shortLookup.get(ch);
          if (entry === undefined) {
            fail(
              "command.unknown-flag",
              `unknown flag "-${ch}" in "${token}"`,
            );
          }
          if (entry.kind === "boolean") {
            booleans.add(entry.key);
            j++;
            continue;
          }
          // Value short flag: the rest of the cluster (after an optional
          // "=") is the attached value, otherwise the next token.
          let attached = cluster.slice(j + 1);
          if (attached.startsWith("=")) {
            attached = attached.slice(1);
          }
          if (attached.length > 0) {
            recordValue(entry, attached);
          } else {
            const value = tokens[i + 1];
            if (isMissingValue(value)) {
              fail(
                "command.missing-flag-value",
                `flag "-${ch}" requires a value`,
              );
            }
            recordValue(entry, value as string);
            consumedNext = true;
          }
          j = cluster.length;
        }
        i += consumedNext ? 2 : 1;
        continue;
      }
      positionals.push(token);
      i++;
    }

    return { ok: true, ast: { positionals, booleans, values } };
  } catch (err) {
    if (err instanceof LexFailure) {
      return parseFailure(err.ruleId, err.message);
    }
    throw err;
  }
}
