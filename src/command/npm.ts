// P044-T003: npm command parser (PROJECT_BOOK.md §6.1).
//
// Supported grammar (only):
//   npm install | i | add [packages...] [-g|--global] [--prefix <path>]
//       [--workspace|-w <name-or-path>]...
//   npm ci [-g is NOT allowed] [--prefix <path>] [--workspace|-w ...]
//   npm update [packages...] [-g|--global] [--prefix <path>]
//       [--workspace|-w <name-or-path>]...
//
// Notes on the supported subset:
// - Flags must come AFTER the action verb (`npm --prefix /x install` is
//   not in the supported grammar).
// - `--workspace` / `-w` take a value in npm (unlike pnpm, where `-w` is
//   a boolean). Multiple `--workspace` values are recorded; whether they
//   map uniquely to workspace members is the resolver's job (T005) —
//   the parser does not guess.
// - `--workspaces` (plural, "all workspaces") is NOT in the supported
//   subset: it cannot be mapped to a single member, so it is an unknown
//   flag here.
// - Any other flag (`--save-dev`, `--save-exact`, `--dry-run`,
//   `--include-workspace-root`, ...) is outside the §6.1 subset and
//   fails closed as `command.unknown-flag`.
// - `npm ci` takes no package arguments and does not support `-g`.
// - `-g` combined with `--workspace`, and `--prefix` combined with
//   `--workspace`, are contradictory scopes and fail closed.
// - Every other npm subcommand (`run`, `test`, `publish`, `uninstall`,
//   `exec`, `audit`, ...) is `command.unknown-action`.

import { parseFailure, parseFlags, type ParseOutcome } from "./lexer.js";

export type NpmAction = "install" | "ci" | "update";

export interface NpmAst {
  manager: "npm";
  /** Canonical action. */
  action: NpmAction;
  /** The literal verb token as typed ("install" | "i" | "add" | "ci" | "update"). */
  verb: string;
  /** Package specs after the action verb, in order (may be empty for a
   *  bare `npm install` / `npm update`). */
  packages: string[];
  /** `-g` / `--global`. */
  global: boolean;
  /** `--prefix <path>`, when given. */
  prefix?: string;
  /** `--workspace` / `-w` values, in order (empty when not given). */
  workspaces: string[];
  /** Full token text of the parsed command, manager name included. */
  rawTokens: string[];
}

const NPM_MANAGER = "npm" as const;

function npmFailure<T>(ruleId: string, reason: string): ParseOutcome<T> {
  return parseFailure<T>(ruleId, reason, NPM_MANAGER);
}

export function parseNpmTokens(tokens: readonly string[]): ParseOutcome<NpmAst> {
  if (tokens.length === 0 || tokens[0] !== "npm") {
    return npmFailure(
      "command.unknown-manager",
      "expected an npm command (first token must be \"npm\")",
    );
  }
  const verb = tokens[1];
  let action: NpmAction;
  if (verb === "install" || verb === "i" || verb === "add") {
    action = "install";
  } else if (verb === "ci") {
    action = "ci";
  } else if (verb === "update") {
    action = "update";
  } else if (verb === undefined) {
    return npmFailure(
      "command.unknown-action",
      "\"npm\" with no subcommand is outside the supported grammar; expected install, ci or update",
    );
  } else {
    return npmFailure(
      "command.unknown-action",
      `unsupported npm subcommand "${verb}"; supported: install (i, add), ci, update`,
    );
  }

  const flags = parseFlags(tokens.slice(2), {
    boolean: { global: ["--global", "-g"] },
    value: { prefix: ["--prefix"] },
    // --workspace is repeatable in npm (install into several members);
    // whether the values map uniquely is the resolver's job (T005),
    // so the parser records all of them instead of rejecting the second.
    repeatableValue: { workspace: ["--workspace", "-w"] },
  });
  if (!flags.ok) {
    // Re-attach the manager so the report layer can name it.
    return parseFailure(flags.ruleId, flags.reason, NPM_MANAGER);
  }
  const { positionals, booleans, values } = flags.ast;

  const global = booleans.has("global");
  const prefix = values.get("prefix")?.[0];
  const workspaces = [...(values.get("workspace") ?? [])];

  if (action === "ci") {
    if (positionals.length > 0) {
      return npmFailure(
        "command.unexpected-argument",
        `npm ci takes no package arguments (got "${positionals[0]}"); use npm install to add packages`,
      );
    }
    if (global) {
      return npmFailure(
        "command.conflicting-scope",
        "npm ci does not support --global",
      );
    }
  }
  if (global && workspaces.length > 0) {
    return npmFailure(
      "command.conflicting-scope",
      "npm --global and --workspace select contradictory scopes; give only one",
    );
  }
  if (prefix !== undefined && workspaces.length > 0) {
    return npmFailure(
      "command.conflicting-scope",
      "npm --prefix and --workspace select contradictory scopes; give only one",
    );
  }

  return {
    ok: true,
    ast: {
      manager: NPM_MANAGER,
      action,
      verb,
      packages: positionals,
      global,
      ...(prefix !== undefined ? { prefix } : {}),
      workspaces,
      rawTokens: [...tokens],
    },
  };
}
