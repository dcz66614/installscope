// P044-T003: pnpm command parser (PROJECT_BOOK.md §6.2).
//
// Supported grammar (only):
//   pnpm install | i [--lockfile-only] [--ignore-workspace]
//   pnpm add <pkg>... [-g|--global] [-w|--workspace] [--lockfile-only]
//       [--ignore-workspace]
//   pnpm update | up [<pkg>...] [-g|--global] [--lockfile-only]
//       [--ignore-workspace]
//
// Notes on the supported subset:
// - In pnpm, `-w` / `--workspace` is a BOOLEAN flag ("add to the
//   workspace root") — unlike npm, where `-w` takes a value. Do not
//   confuse the two; the parsers deliberately differ here.
// - `pnpm install` takes no package arguments (use `pnpm add`) and does
//   not support `-g` (use `pnpm add -g`).
// - `--filter` / `-F` (any form) is outside the supported subset:
//   complex filter combinations are UNKNOWN per §6.2, so any filter
//   token fails closed here with `pnpm.filter-unsupported`.
// - `--lockfile-only` and `--ignore-workspace` are meaningless with
//   `-g` (there is no project lockfile / workspace in global scope) and
//   fail closed when combined with it.
// - Any other flag (`--save-dev`, `--save-prod`, `--dir`, `--prod`,
//   `--workspace-root`, `--frozen-lockfile`, ...) is outside the §6.2
//   subset and fails closed as `command.unknown-flag`.
// - Every other pnpm subcommand (`remove`, `uninstall`, `run`, `dlx`,
//   `exec`, `ci`, `outdated`, `store`, `env`, `config`, ...) is
//   `command.unknown-action`.

import { parseFailure, parseFlags, type ParseOutcome } from "./lexer.js";

export type PnpmAction = "install" | "add" | "update";

export interface PnpmAst {
  manager: "pnpm";
  /** Canonical action. */
  action: PnpmAction;
  /** The literal verb token as typed ("install" | "i" | "add" | "update" | "up"). */
  verb: string;
  /** Package specs after the action verb, in order. */
  packages: string[];
  /** `-g` / `--global`. */
  global: boolean;
  /** `-w` / `--workspace`: add to the workspace root package. */
  workspaceRoot: boolean;
  /** `--lockfile-only`: only the lockfile is predicted to change. */
  lockfileOnly: boolean;
  /** `--ignore-workspace`: analyse as if there were no workspace. */
  ignoreWorkspace: boolean;
  /** Full token text of the parsed command, manager name included. */
  rawTokens: string[];
}

const PNPM_MANAGER = "pnpm" as const;

function pnpmFailure<T>(ruleId: string, reason: string): ParseOutcome<T> {
  return parseFailure<T>(ruleId, reason, PNPM_MANAGER);
}

/** `--filter` / `-F` in any spelling. Filter combinations are outside
 *  the supported subset (§6.2), so they are rejected before flag parsing
 *  with a specific reason instead of a generic unknown-flag error. */
function findFilterToken(tokens: readonly string[]): string | undefined {
  for (const token of tokens) {
    if (
      token === "--filter" ||
      token === "-F" ||
      token.startsWith("--filter=") ||
      token.startsWith("-F=")
    ) {
      return token;
    }
    // Attached short form: -F<value>, e.g. "-F@repo/api".
    if (token.startsWith("-F") && token.length > 2 && !token.startsWith("--")) {
      return token;
    }
  }
  return undefined;
}

export function parsePnpmTokens(tokens: readonly string[]): ParseOutcome<PnpmAst> {
  if (tokens.length === 0 || tokens[0] !== "pnpm") {
    return pnpmFailure(
      "command.unknown-manager",
      "expected a pnpm command (first token must be \"pnpm\")",
    );
  }
  const verb = tokens[1];
  let action: PnpmAction;
  if (verb === "install" || verb === "i") {
    action = "install";
  } else if (verb === "add") {
    action = "add";
  } else if (verb === "update" || verb === "up") {
    action = "update";
  } else if (verb === undefined) {
    return pnpmFailure(
      "command.unknown-action",
      "\"pnpm\" with no subcommand is outside the supported grammar; expected install, add or update",
    );
  } else {
    return pnpmFailure(
      "command.unknown-action",
      `unsupported pnpm subcommand "${verb}"; supported: install (i), add, update (up)`,
    );
  }

  const filterToken = findFilterToken(tokens.slice(2));
  if (filterToken !== undefined) {
    return pnpmFailure(
      "pnpm.filter-unsupported",
      `pnpm --filter combinations ("${filterToken}") are outside the supported subset; the target member cannot be determined from a filter expression`,
    );
  }

  const flags = parseFlags(tokens.slice(2), {
    boolean: {
      global: ["--global", "-g"],
      workspace: ["--workspace", "-w"],
      "lockfile-only": ["--lockfile-only"],
      "ignore-workspace": ["--ignore-workspace"],
    },
    value: {},
    repeatableValue: {},
  });
  if (!flags.ok) {
    return parseFailure(flags.ruleId, flags.reason, PNPM_MANAGER);
  }
  const { positionals, booleans } = flags.ast;

  const global = booleans.has("global");
  const workspaceRoot = booleans.has("workspace");
  const lockfileOnly = booleans.has("lockfile-only");
  const ignoreWorkspace = booleans.has("ignore-workspace");

  if (action === "install") {
    if (positionals.length > 0) {
      return pnpmFailure(
        "command.unexpected-argument",
        `pnpm install takes no package arguments (got "${positionals[0]}"); use pnpm add to add packages`,
      );
    }
    if (global) {
      return pnpmFailure(
        "command.conflicting-scope",
        "pnpm install does not support --global; use pnpm add -g to install a global package",
      );
    }
  }
  if (action === "add" && positionals.length === 0) {
    return pnpmFailure(
      "command.missing-argument",
      "pnpm add requires at least one package",
    );
  }
  if (global && workspaceRoot) {
    return pnpmFailure(
      "command.conflicting-scope",
      "pnpm --global and --workspace select contradictory scopes; give only one",
    );
  }
  if (global && lockfileOnly) {
    return pnpmFailure(
      "command.conflicting-scope",
      "pnpm --lockfile-only is meaningless with --global (there is no project lockfile in global scope)",
    );
  }
  if (global && ignoreWorkspace) {
    return pnpmFailure(
      "command.conflicting-scope",
      "pnpm --ignore-workspace is meaningless with --global (there is no workspace in global scope)",
    );
  }

  return {
    ok: true,
    ast: {
      manager: PNPM_MANAGER,
      action,
      verb,
      packages: positionals,
      global,
      workspaceRoot,
      lockfileOnly,
      ignoreWorkspace,
      rawTokens: [...tokens],
    },
  };
}
