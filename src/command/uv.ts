// P044-T003: uv command parser (PROJECT_BOOK.md §6.3).
//
// Supported grammar (only):
//   uv add <pkg>... [--dev] [--optional <g>] [--group <g>]
//       [--package <name>] [--project <path>] [--python <spec>]
//       [--active] [--system] [--no-sync] [--frozen] [--locked]
//   uv sync [--active] [--system] [--python <spec>] [--project <path>]
//       [--group <g>] [--optional <g>] [--package <name>]
//       [--all-packages] [--check] [--frozen] [--locked]
//   uv lock [--check] [--upgrade] [--python <spec>] [--project <path>]
//   uv pip install <pkg>... [-r <file>]... [-e <path>]...
//       [--python <spec>] [--system] [--target <path>]
//       [--prefix <path>] [--break-system-packages]
//   uv pip sync <file>... [-r <file>]... [--python <spec>] [--system]
//       [--target <path>] [--prefix <path>] [--break-system-packages]
//   uv tool install <tool>... [--python <spec>] [--with <pkg>]...
//       [--from <pkg>] [--force] [--reinstall]
//   uv tool upgrade [<tool>...] [--all] [--python <spec>] [--force]
//       [--reinstall]
//
// Notes on the supported subset:
// - uv global options may come BEFORE the subcommand, but only
//   `--project` and `--python` are in the supported subset there
//   (`uv --project <path> add ...`). Any other pre-subcommand flag —
//   including `--preview` (preview features are UNKNOWN per §6.4),
//   `--offline`, `--quiet`, `--help` — fails closed. Giving `--python`
//   or `--project` both globally and on the subcommand is a duplicate
//   and fails closed.
// - `--active` and `--system` select contradictory environments and
//   fail closed when combined. `--active` is a project-operation flag
//   (`add` / `sync`); `uv pip` operations select their environment with
//   `--system` / `--python` instead and do not accept `--active`.
// - `uv run`, `uvx`, `uv pip list/compile/freeze/uninstall`,
//   `uv tool run/list/uninstall`, `uv venv`, `uv build`, `uv publish`,
//   `uv init`, `uv version`, and every other subcommand are
//   `command.unknown-action`.
// - Package specs are recorded verbatim; the parser does not validate
//   spec syntax or resolve versions (that is out of scope by §5.2).
// - Any other flag is outside the supported subset and fails closed as
//   `command.unknown-flag`.

import { parseFailure, parseFlags, type ParseOutcome } from "./lexer.js";

export type UvAction =
  | "add"
  | "sync"
  | "lock"
  | "pip-install"
  | "pip-sync"
  | "tool-install"
  | "tool-upgrade";

export interface UvAst {
  manager: "uv";
  /** Canonical action (`pip install` -> "pip-install", etc.). */
  action: UvAction;
  /** Package specs (or tool names) after the subcommand, in order. */
  packages: string[];
  /** `--python <spec>` (global or subcommand-level, merged). */
  python?: string;
  /** `--project <path>` (global or subcommand-level, merged). */
  project?: string;
  /** `--active`: use the active environment (project operations only). */
  active: boolean;
  /** `--system`: use the system environment. */
  system: boolean;
  /** `uv add --dev`: add to the dev dependency group. */
  dev: boolean;
  /** `--group <name>` (add / sync). */
  group?: string;
  /** `--optional <name>` (add / sync). */
  optional?: string;
  /** `uv add --no-sync`: do not sync the environment after adding. */
  noSync: boolean;
  /** `--frozen`: do not update the lockfile. */
  frozen: boolean;
  /** `--locked`: assert the lockfile is up to date. */
  locked: boolean;
  /** `uv pip --target <path>`. */
  target?: string;
  /** `uv pip --prefix <path>`. */
  prefix?: string;
  /** `uv pip --break-system-packages`. */
  breakSystemPackages: boolean;
  /** Requirements files: `-r` values plus (pip sync only) positional
   *  requirement-file arguments. */
  requirements: string[];
  /** `uv pip install -e <path>` editable installs, in order. */
  editable: string[];
  /** `uv tool install --with <pkg>` extra packages (repeatable). */
  withPackages: string[];
  /** `uv tool install --from <pkg>`: the package providing the tool. */
  fromPackage?: string;
  /** `--force`. */
  force: boolean;
  /** `--reinstall`. */
  reinstall: boolean;
  /** `uv tool upgrade --all`: upgrade every installed tool. */
  all: boolean;
  /** `uv sync --all-packages`: sync every workspace package. */
  allPackages: boolean;
  /** `--check` (sync / lock): verify without writing. */
  check: boolean;
  /** `uv lock --upgrade`: allow version upgrades in the lockfile. */
  upgrade: boolean;
  /** `--package <name>`: select one workspace member (add / sync). */
  package?: string;
  /** Full token text of the parsed command, manager name included. */
  rawTokens: string[];
}

const UV_MANAGER = "uv" as const;

function uvFailure<T>(ruleId: string, reason: string): ParseOutcome<T> {
  return parseFailure<T>(ruleId, reason, UV_MANAGER);
}

interface UvGlobalFlags {
  python?: string;
  project?: string;
}

/** Consume uv global options that appear BEFORE the subcommand. Only
 *  `--project` and `--python` are supported there. Returns the global
 *  flags and the index of the subcommand token. */
function parseUvGlobalFlags(
  tokens: readonly string[],
): ParseOutcome<{ globals: UvGlobalFlags; subcommandIndex: number }> {
  let python: string | undefined;
  let project: string | undefined;
  let i = 1; // tokens[0] is "uv"
  while (i < tokens.length) {
    const token = tokens[i];
    if (!token.startsWith("-")) {
      return { ok: true, ast: { globals: { python, project }, subcommandIndex: i } };
    }
    if (token === "--") {
      return uvFailure(
        "command.unknown-flag",
        "\"--\" before the uv subcommand is outside the supported grammar",
      );
    }
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);
    if (name !== "--python" && name !== "--project") {
      return uvFailure(
        "command.unknown-flag",
        `unknown flag "${name}" before the uv subcommand; only --python and --project are supported there`,
      );
    }
    let value = inlineValue;
    if (value === undefined) {
      const next = tokens[i + 1];
      if (
        next === undefined ||
        next === "--" ||
        (next.startsWith("-") && next.length > 1)
      ) {
        return uvFailure(
          "command.missing-flag-value",
          `flag "${name}" requires a value`,
        );
      }
      value = next;
      i++;
    }
    if (value.length === 0) {
      return uvFailure("command.missing-flag-value", `flag "${name}" requires a value`);
    }
    if (name === "--python") {
      if (python !== undefined) {
        return uvFailure(
          "command.duplicate-flag",
          "flag \"--python\" was given twice; the intended interpreter is ambiguous",
        );
      }
      python = value;
    } else {
      if (project !== undefined) {
        return uvFailure(
          "command.duplicate-flag",
          "flag \"--project\" was given twice; the intended project is ambiguous",
        );
      }
      project = value;
    }
    i++;
  }
  return uvFailure(
    "command.unknown-action",
    "\"uv\" with no subcommand is outside the supported grammar; expected add, sync, lock, pip or tool",
  );
}

/** Merge a subcommand-level --python/--project with the global ones:
 *  giving the same flag in both places is a duplicate and fails closed. */
function mergeGlobalFlag(
  kind: "python" | "project",
  local: string | undefined,
  globals: UvGlobalFlags,
): ParseOutcome<string | undefined> {
  const globalValue = kind === "python" ? globals.python : globals.project;
  if (local !== undefined && globalValue !== undefined) {
    return uvFailure(
      "command.duplicate-flag",
      `flag "--${kind}" was given both before the subcommand and on it; the intended value is ambiguous`,
    );
  }
  return { ok: true, ast: local ?? globalValue };
}

function rejectActiveAndSystem(active: boolean, system: boolean): ParseOutcome<void> {
  if (active && system) {
    return uvFailure(
      "command.conflicting-environment",
      "--active and --system select contradictory environments; give only one",
    );
  }
  return { ok: true, ast: undefined };
}

function baseAst(action: UvAction, tokens: readonly string[]): UvAst {
  return {
    manager: UV_MANAGER,
    action,
    packages: [],
    active: false,
    system: false,
    dev: false,
    noSync: false,
    frozen: false,
    locked: false,
    breakSystemPackages: false,
    requirements: [],
    editable: [],
    withPackages: [],
    force: false,
    reinstall: false,
    all: false,
    allPackages: false,
    check: false,
    upgrade: false,
    rawTokens: [...tokens],
  };
}

function applyCommonFlags(
  ast: UvAst,
  flags: { booleans: ReadonlySet<string>; values: ReadonlyMap<string, readonly string[]> },
  globals: UvGlobalFlags,
): ParseOutcome<UvAst> {
  const python = mergeGlobalFlag("python", flags.values.get("python")?.[0], globals);
  if (!python.ok) return python;
  const project = mergeGlobalFlag("project", flags.values.get("project")?.[0], globals);
  if (!project.ok) return project;
  if (python.ast !== undefined) ast.python = python.ast;
  if (project.ast !== undefined) ast.project = project.ast;
  ast.active = flags.booleans.has("active");
  ast.system = flags.booleans.has("system");
  ast.frozen = flags.booleans.has("frozen");
  ast.locked = flags.booleans.has("locked");
  const env = rejectActiveAndSystem(ast.active, ast.system);
  if (!env.ok) return env;
  return { ok: true, ast };
}

export function parseUvTokens(tokens: readonly string[]): ParseOutcome<UvAst> {
  if (tokens.length === 0 || tokens[0] !== "uv") {
    return uvFailure(
      "command.unknown-manager",
      "expected a uv command (first token must be \"uv\")",
    );
  }
  const globalResult = parseUvGlobalFlags(tokens);
  if (!globalResult.ok) return globalResult;
  const { globals, subcommandIndex } = globalResult.ast;
  const subcommand = tokens[subcommandIndex];
  const rest = tokens.slice(subcommandIndex + 1);

  switch (subcommand) {
    case "add": {
      const flags = parseFlags(rest, {
        boolean: {
          dev: ["--dev"],
          active: ["--active"],
          system: ["--system"],
          "no-sync": ["--no-sync"],
          frozen: ["--frozen"],
          locked: ["--locked"],
        },
        value: {
          python: ["--python"],
          project: ["--project"],
          group: ["--group"],
          optional: ["--optional"],
          package: ["--package"],
        },
        repeatableValue: {},
      });
      if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
      if (flags.ast.positionals.length === 0) {
        return uvFailure("command.missing-argument", "uv add requires at least one package");
      }
      const ast = baseAst("add", tokens);
      ast.packages = flags.ast.positionals;
      ast.dev = flags.ast.booleans.has("dev");
      ast.noSync = flags.ast.booleans.has("no-sync");
      ast.group = flags.ast.values.get("group")?.[0];
      ast.optional = flags.ast.values.get("optional")?.[0];
      ast.package = flags.ast.values.get("package")?.[0];
      return applyCommonFlags(ast, flags.ast, globals);
    }

    case "sync": {
      const flags = parseFlags(rest, {
        boolean: {
          active: ["--active"],
          system: ["--system"],
          frozen: ["--frozen"],
          locked: ["--locked"],
          "all-packages": ["--all-packages"],
          check: ["--check"],
        },
        value: {
          python: ["--python"],
          project: ["--project"],
          group: ["--group"],
          optional: ["--optional"],
          package: ["--package"],
        },
        repeatableValue: {},
      });
      if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
      if (flags.ast.positionals.length > 0) {
        return uvFailure(
          "command.unexpected-argument",
          `uv sync takes no package arguments (got "${flags.ast.positionals[0]}"); select packages with --package / --group`,
        );
      }
      const ast = baseAst("sync", tokens);
      ast.group = flags.ast.values.get("group")?.[0];
      ast.optional = flags.ast.values.get("optional")?.[0];
      ast.package = flags.ast.values.get("package")?.[0];
      ast.allPackages = flags.ast.booleans.has("all-packages");
      ast.check = flags.ast.booleans.has("check");
      return applyCommonFlags(ast, flags.ast, globals);
    }

    case "lock": {
      const flags = parseFlags(rest, {
        boolean: {
          check: ["--check"],
          upgrade: ["--upgrade"],
        },
        value: {
          python: ["--python"],
          project: ["--project"],
        },
        repeatableValue: {},
      });
      if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
      if (flags.ast.positionals.length > 0) {
        return uvFailure(
          "command.unexpected-argument",
          `uv lock takes no package arguments (got "${flags.ast.positionals[0]}")`,
        );
      }
      const ast = baseAst("lock", tokens);
      ast.check = flags.ast.booleans.has("check");
      ast.upgrade = flags.ast.booleans.has("upgrade");
      // `uv lock` touches no environment, so --active/--system are not
      // accepted flags here; only --python/--project merge applies.
      const python = mergeGlobalFlag("python", flags.ast.values.get("python")?.[0], globals);
      if (!python.ok) return python;
      const project = mergeGlobalFlag("project", flags.ast.values.get("project")?.[0], globals);
      if (!project.ok) return project;
      if (python.ast !== undefined) ast.python = python.ast;
      if (project.ast !== undefined) ast.project = project.ast;
      return { ok: true, ast };
    }

    case "pip": {
      const pipSubcommand = rest[0];
      const pipRest = rest.slice(1);
      if (pipSubcommand === "install") {
        const flags = parseFlags(pipRest, {
          boolean: {
            system: ["--system"],
            "break-system-packages": ["--break-system-packages"],
          },
          value: {
            python: ["--python"],
            target: ["--target"],
            prefix: ["--prefix"],
          },
          repeatableValue: {
            requirement: ["--requirement", "-r"],
            editable: ["--editable", "-e"],
          },
        });
        if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
        const ast = baseAst("pip-install", tokens);
        ast.packages = flags.ast.positionals;
        ast.requirements = [...(flags.ast.values.get("requirement") ?? [])];
        ast.editable = [...(flags.ast.values.get("editable") ?? [])];
        ast.system = flags.ast.booleans.has("system");
        ast.breakSystemPackages = flags.ast.booleans.has("break-system-packages");
        ast.target = flags.ast.values.get("target")?.[0];
        ast.prefix = flags.ast.values.get("prefix")?.[0];
        const python = mergeGlobalFlag("python", flags.ast.values.get("python")?.[0], globals);
        if (!python.ok) return python;
        if (python.ast !== undefined) ast.python = python.ast;
        // Global --project applies to the whole invocation; pip
        // subcommands do not accept --project themselves, so there is
        // no duplicate to check for.
        if (globals.project !== undefined) ast.project = globals.project;
        if (ast.packages.length === 0 && ast.requirements.length === 0 && ast.editable.length === 0) {
          return uvFailure(
            "command.missing-argument",
            "uv pip install requires at least one package, -r file or -e path",
          );
        }
        return { ok: true, ast };
      }
      if (pipSubcommand === "sync") {
        const flags = parseFlags(pipRest, {
          boolean: {
            system: ["--system"],
            "break-system-packages": ["--break-system-packages"],
          },
          value: {
            python: ["--python"],
            target: ["--target"],
            prefix: ["--prefix"],
          },
          repeatableValue: {
            requirement: ["--requirement", "-r"],
          },
        });
        if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
        const ast = baseAst("pip-sync", tokens);
        // pip sync takes requirements files as positionals and via -r.
        ast.requirements = [
          ...flags.ast.positionals,
          ...(flags.ast.values.get("requirement") ?? []),
        ];
        ast.system = flags.ast.booleans.has("system");
        ast.breakSystemPackages = flags.ast.booleans.has("break-system-packages");
        ast.target = flags.ast.values.get("target")?.[0];
        ast.prefix = flags.ast.values.get("prefix")?.[0];
        const python = mergeGlobalFlag("python", flags.ast.values.get("python")?.[0], globals);
        if (!python.ok) return python;
        if (python.ast !== undefined) ast.python = python.ast;
        if (globals.project !== undefined) ast.project = globals.project;
        if (ast.requirements.length === 0) {
          return uvFailure(
            "command.missing-argument",
            "uv pip sync requires at least one requirements file",
          );
        }
        return { ok: true, ast };
      }
      if (pipSubcommand === undefined) {
        return uvFailure(
          "command.unknown-action",
          "\"uv pip\" with no subcommand is outside the supported grammar; expected pip install or pip sync",
        );
      }
      return uvFailure(
        "command.unknown-action",
        `unsupported uv pip subcommand "${pipSubcommand}"; supported: install, sync`,
      );
    }

    case "tool": {
      const toolSubcommand = rest[0];
      const toolRest = rest.slice(1);
      if (toolSubcommand === "install") {
        const flags = parseFlags(toolRest, {
          boolean: {
            force: ["--force"],
            reinstall: ["--reinstall"],
          },
          value: {
            python: ["--python"],
            from: ["--from"],
          },
          repeatableValue: {
            with: ["--with"],
          },
        });
        if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
        if (flags.ast.positionals.length === 0) {
          return uvFailure("command.missing-argument", "uv tool install requires at least one tool");
        }
        const ast = baseAst("tool-install", tokens);
        ast.packages = flags.ast.positionals;
        ast.withPackages = [...(flags.ast.values.get("with") ?? [])];
        ast.fromPackage = flags.ast.values.get("from")?.[0];
        ast.force = flags.ast.booleans.has("force");
        ast.reinstall = flags.ast.booleans.has("reinstall");
        const python = mergeGlobalFlag("python", flags.ast.values.get("python")?.[0], globals);
        if (!python.ok) return python;
        if (python.ast !== undefined) ast.python = python.ast;
        if (globals.project !== undefined) ast.project = globals.project;
        return { ok: true, ast };
      }
      if (toolSubcommand === "upgrade") {
        const flags = parseFlags(toolRest, {
          boolean: {
            all: ["--all"],
            force: ["--force"],
            reinstall: ["--reinstall"],
          },
          value: {
            python: ["--python"],
          },
          repeatableValue: {},
        });
        if (!flags.ok) return parseFailure(flags.ruleId, flags.reason, UV_MANAGER);
        const ast = baseAst("tool-upgrade", tokens);
        ast.packages = flags.ast.positionals;
        ast.all = flags.ast.booleans.has("all");
        ast.force = flags.ast.booleans.has("force");
        ast.reinstall = flags.ast.booleans.has("reinstall");
        const python = mergeGlobalFlag("python", flags.ast.values.get("python")?.[0], globals);
        if (!python.ok) return python;
        if (python.ast !== undefined) ast.python = python.ast;
        if (globals.project !== undefined) ast.project = globals.project;
        if (ast.packages.length === 0 && !ast.all) {
          return uvFailure(
            "command.missing-argument",
            "uv tool upgrade requires at least one tool or --all",
          );
        }
        return { ok: true, ast };
      }
      if (toolSubcommand === undefined) {
        return uvFailure(
          "command.unknown-action",
          "\"uv tool\" with no subcommand is outside the supported grammar; expected tool install or tool upgrade",
        );
      }
      return uvFailure(
        "command.unknown-action",
        `unsupported uv tool subcommand "${toolSubcommand}"; supported: install, upgrade`,
      );
    }

    case undefined: {
      return uvFailure(
        "command.unknown-action",
        "\"uv\" with no subcommand is outside the supported grammar; expected add, sync, lock, pip or tool",
      );
    }

    default: {
      return uvFailure(
        "command.unknown-action",
        `unsupported uv subcommand "${subcommand}"; supported: add, sync, lock, pip install, pip sync, tool install, tool upgrade`,
      );
    }
  }
}
