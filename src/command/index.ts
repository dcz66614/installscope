// P044-T003: command parsing entry point.
//
// `parseCommand` is the single entry point the resolver layer (T005–T007)
// uses: it takes a validated InstallScopeInputV1, tokenizes the command
// text (or argv) for the input's shell dialect, and dispatches on the
// first token to the npm / pnpm / uv parser.
//
// The result is always a `ParseOutcome<CommandAst>`: either a
// manager-specific AST or a structured parse failure (`{ ok: false,
// ruleId, reason, manager? }`). Parsing never throws — even a bug in a
// manager parser degrades to `command.parse-failure` rather than an
// uncaught error — and never guesses: anything outside the supported
// grammar in PROJECT_BOOK.md §6 is a failure the resolver carries into
// `unknownReasons`.

import type { InstallScopeInputV1, Manager } from "../domain/types.js";
import {
  parseFailure,
  tokenizeArgv,
  tokenizeCommand,
  type LexToken,
  type ParseOutcome,
} from "./lexer.js";
import { parseNpmTokens, type NpmAst } from "./npm.js";
import { parsePnpmTokens, type PnpmAst } from "./pnpm.js";
import { parseUvTokens, type UvAst } from "./uv.js";

export type { ParseOutcome, LexToken, FlagSpec, ParsedFlags } from "./lexer.js";
export type { NpmAst, NpmAction } from "./npm.js";
export type { PnpmAst, PnpmAction } from "./pnpm.js";
export type { UvAst, UvAction } from "./uv.js";

/** The parsed form of one supported install command. */
export type CommandAst = NpmAst | PnpmAst | UvAst;

/** The manager a parsed AST belongs to (mirrors the AST's own field). */
export function astManager(ast: CommandAst): Manager {
  return ast.manager;
}

/**
 * Parse one InstallScope input command into a manager-specific AST.
 *
 * - `shellDialect: "argv"` reads `input.argv` (it must be present and
 *   non-empty); the `command` string is ignored in that dialect.
 * - `posix-simple` / `powershell-simple` tokenize `input.command`.
 * - The first token must be exactly `npm`, `pnpm` or `uv`
 *   (case-sensitive); anything else — `yarn`, `bun`, `npx`, `sudo ...`,
 *   a bare path, an empty command — is `command.unknown-manager`.
 */
export function parseCommand(input: InstallScopeInputV1): ParseOutcome<CommandAst> {
  try {
    const lexed =
      input.shellDialect === "argv"
        ? input.argv === undefined
          ? parseFailure<LexToken[]>(
              "command.missing-argv",
              "shellDialect is \"argv\" but no argv array was provided",
            )
          : tokenizeArgv(input.argv)
        : tokenizeCommand(input.command, input.shellDialect);
    if (!lexed.ok) {
      return lexed;
    }
    const tokens = lexed.ast.map((token) => token.text);
    if (tokens.length === 0) {
      // Unreachable in practice (the lexer rejects empty input), but
      // kept as a fail-closed guard so the dispatcher never indexes
      // into an empty token list.
      return parseFailure("shell.empty-command", "command is empty; nothing to parse");
    }
    switch (tokens[0]) {
      case "npm":
        return parseNpmTokens(tokens);
      case "pnpm":
        return parsePnpmTokens(tokens);
      case "uv":
        return parseUvTokens(tokens);
      default:
        return parseFailure(
          "command.unknown-manager",
          `unsupported package manager "${tokens[0]}"; supported: npm, pnpm, uv`,
        );
    }
  } catch {
    // Last-resort guard: a parser bug must surface as an UNKNOWN parse
    // result, never as an uncaught exception escaping into the resolver.
    return parseFailure(
      "command.parse-failure",
      "the command could not be parsed; the failure is reported as UNKNOWN rather than guessed",
    );
  }
}

/**
 * Convenience wrapper for tests and callers that have a raw command
 * string and a dialect instead of a full InstallScopeInputV1.
 */
export function parseCommandText(
  command: string,
  dialect: "posix-simple" | "powershell-simple" | "argv",
  argv?: string[],
): ParseOutcome<CommandAst> {
  return parseCommand({
    schemaVersion: "installscope.input/v1",
    cwd: "/work",
    command,
    shellDialect: dialect,
    ...(argv !== undefined ? { argv } : {}),
    platform: "linux",
    environment: {},
  });
}
