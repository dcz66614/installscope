// P044-T003: uv parser tests (PROJECT_BOOK.md §6.3).
import { describe, expect, it } from "vitest";
import { parseUvTokens } from "../../src/command/uv.js";
import { tokenizeCommand } from "../../src/command/lexer.js";

// Exercises the lexer + uv parser (the dispatcher itself is covered in
// parse.test.ts); returns the uv-specific AST type.
function uv(command: string) {
  const lexed = tokenizeCommand(command, "posix-simple");
  if (!lexed.ok) return lexed;
  return parseUvTokens(lexed.ast.map((t) => t.text));
}

describe("uv add: normal parses", () => {
  it("parses uv add with packages", () => {
    const result = uv("uv add ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("uv");
    expect(result.ast.action).toBe("add");
    expect(result.ast.packages).toEqual(["ruff"]);
    expect(result.ast.active).toBe(false);
    expect(result.ast.system).toBe(false);
  });

  it("parses multiple packages in order", () => {
    const result = uv("uv add ruff black pytest");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.packages).toEqual(["ruff", "black", "pytest"]);
  });

  it("parses --dev, --group, --optional, --package", () => {
    const result = uv("uv add --dev --group dev --package api ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.dev).toBe(true);
    expect(result.ast.group).toBe("dev");
    expect(result.ast.package).toBe("api");
    expect(result.ast.packages).toEqual(["ruff"]);
  });

  it("parses --optional in separate and = forms", () => {
    for (const command of [
      "uv add --optional test ruff",
      "uv add --optional=test ruff",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.optional).toBe("test");
    }
  });

  it("parses --active, --system, --python, --project, --no-sync, --frozen, --locked", () => {
    const result = uv(
      "uv add --active --python 3.12 --project /work/py --no-sync --frozen --locked ruff",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.active).toBe(true);
    expect(result.ast.python).toBe("3.12");
    expect(result.ast.project).toBe("/work/py");
    expect(result.ast.noSync).toBe(true);
    expect(result.ast.frozen).toBe(true);
    expect(result.ast.locked).toBe(true);
  });

  it("parses --python=<spec> inline form", () => {
    const result = uv("uv add --python=3.12 ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.python).toBe("3.12");
  });

  it("rejects uv add with no package", () => {
    const result = uv("uv add");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argument");
  });

  it("rejects uv add --active --system together", () => {
    const result = uv("uv add --active --system ruff");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.conflicting-environment");
  });

  it("rejects a repeated --group", () => {
    const result = uv("uv add --group dev --group test ruff");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.duplicate-flag");
  });

  it("rejects flags outside the supported subset", () => {
    for (const command of [
      "uv add --raw ruff",
      "uv add --rev main ruff",
      "uv add --branch main ruff",
      "uv add --editable ruff",
      "uv add --no-cache ruff",
      "uv add --offline ruff",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-flag");
        expect(result.manager).toBe("uv");
      }
    }
  });
});

describe("uv sync / lock: normal parses", () => {
  it("parses bare uv sync", () => {
    const result = uv("uv sync");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("sync");
    expect(result.ast.packages).toEqual([]);
  });

  it("parses uv sync flags", () => {
    const result = uv(
      "uv sync --active --python 3.12 --all-packages --check --frozen",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.active).toBe(true);
    expect(result.ast.python).toBe("3.12");
    expect(result.ast.allPackages).toBe(true);
    expect(result.ast.check).toBe(true);
    expect(result.ast.frozen).toBe(true);
  });

  it("rejects package arguments after uv sync", () => {
    const result = uv("uv sync ruff");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unexpected-argument");
  });

  it("rejects uv sync --active --system together", () => {
    const result = uv("uv sync --active --system");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.conflicting-environment");
  });

  it("parses bare uv lock and its flags", () => {
    const bare = uv("uv lock");
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    expect(bare.ast.action).toBe("lock");

    const flags = uv("uv lock --check --upgrade --python 3.12 --project /work/py");
    expect(flags.ok).toBe(true);
    if (!flags.ok) return;
    expect(flags.ast.check).toBe(true);
    expect(flags.ast.upgrade).toBe(true);
    expect(flags.ast.python).toBe("3.12");
    expect(flags.ast.project).toBe("/work/py");
  });

  it("rejects package arguments after uv lock", () => {
    const result = uv("uv lock ruff");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unexpected-argument");
  });

  it("rejects --active on uv lock (lock touches no environment)", () => {
    const result = uv("uv lock --active");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-flag");
  });
});

describe("uv pip: normal parses", () => {
  it("parses uv pip install with packages", () => {
    const result = uv("uv pip install ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("pip-install");
    expect(result.ast.packages).toEqual(["ruff"]);
  });

  it("parses uv pip install --system / --python / --target / --prefix", () => {
    const result = uv(
      "uv pip install --system --python 3.12 --target /tmp/t --prefix /tmp/p --break-system-packages ruff",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.system).toBe(true);
    expect(result.ast.python).toBe("3.12");
    expect(result.ast.target).toBe("/tmp/t");
    expect(result.ast.prefix).toBe("/tmp/p");
    expect(result.ast.breakSystemPackages).toBe(true);
  });

  it("parses -r requirements and -e editable installs", () => {
    const result = uv("uv pip install -r requirements.txt -r dev.txt -e ./local ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.requirements).toEqual(["requirements.txt", "dev.txt"]);
    expect(result.ast.editable).toEqual(["./local"]);
    expect(result.ast.packages).toEqual(["ruff"]);
  });

  it("accepts uv pip install with only -r (no packages)", () => {
    const result = uv("uv pip install -r requirements.txt");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.packages).toEqual([]);
    expect(result.ast.requirements).toEqual(["requirements.txt"]);
  });

  it("rejects uv pip install with nothing to install", () => {
    const result = uv("uv pip install");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argument");
  });

  it("rejects --active on uv pip install (pip selects env via --system / --python)", () => {
    const result = uv("uv pip install --active ruff");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-flag");
  });

  it("parses uv pip sync with positional and -r requirements files", () => {
    const result = uv("uv pip sync requirements.txt -r dev.txt --system");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("pip-sync");
    expect(result.ast.requirements).toEqual(["requirements.txt", "dev.txt"]);
    expect(result.ast.system).toBe(true);
  });

  it("rejects uv pip sync with no requirements file", () => {
    const result = uv("uv pip sync");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argument");
  });

  it("rejects other uv pip subcommands", () => {
    for (const command of [
      "uv pip list",
      "uv pip compile requirements.in",
      "uv pip freeze",
      "uv pip uninstall ruff",
      "uv pip show ruff",
      "uv pip check",
      "uv pip",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-action");
        expect(result.manager).toBe("uv");
      }
    }
  });
});

describe("uv tool: normal parses", () => {
  it("parses uv tool install", () => {
    const result = uv("uv tool install ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("tool-install");
    expect(result.ast.packages).toEqual(["ruff"]);
  });

  it("parses uv tool install flags", () => {
    const result = uv(
      "uv tool install --python 3.12 --with black --with isort --from ruff-lsp ruff --force --reinstall",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.python).toBe("3.12");
    expect(result.ast.withPackages).toEqual(["black", "isort"]);
    expect(result.ast.fromPackage).toBe("ruff-lsp");
    expect(result.ast.force).toBe(true);
    expect(result.ast.reinstall).toBe(true);
  });

  it("rejects uv tool install with no tool", () => {
    const result = uv("uv tool install");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argument");
  });

  it("parses uv tool upgrade with tools and with --all", () => {
    const named = uv("uv tool upgrade ruff black");
    expect(named.ok).toBe(true);
    if (!named.ok) return;
    expect(named.ast.action).toBe("tool-upgrade");
    expect(named.ast.packages).toEqual(["ruff", "black"]);
    expect(named.ast.all).toBe(false);

    const all = uv("uv tool upgrade --all --force");
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(all.ast.all).toBe(true);
    expect(all.ast.force).toBe(true);
    expect(all.ast.packages).toEqual([]);
  });

  it("rejects uv tool upgrade with neither a tool nor --all", () => {
    const result = uv("uv tool upgrade");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argument");
  });

  it("rejects other uv tool subcommands", () => {
    for (const command of [
      "uv tool run ruff",
      "uv tool list",
      "uv tool uninstall ruff",
      "uv tool dir",
      "uv tool",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-action");
        expect(result.manager).toBe("uv");
      }
    }
  });
});

describe("uv: global flags before the subcommand", () => {
  it("accepts --project and --python before the subcommand", () => {
    const result = uv("uv --project /work/py --python 3.12 add ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.project).toBe("/work/py");
    expect(result.ast.python).toBe("3.12");
    expect(result.ast.action).toBe("add");
  });

  it("accepts = forms before the subcommand", () => {
    const result = uv("uv --project=/work/py pip install ruff");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.project).toBe("/work/py");
    expect(result.ast.action).toBe("pip-install");
  });

  it("rejects other pre-subcommand flags", () => {
    for (const command of [
      "uv --preview add ruff",
      "uv --offline add ruff",
      "uv --quiet add ruff",
      "uv --help add ruff",
      "uv -q add ruff",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-flag");
        expect(result.manager).toBe("uv");
      }
    }
  });

  it("rejects the same flag given globally and on the subcommand", () => {
    for (const command of [
      "uv --python 3.12 add --python 3.11 ruff",
      "uv --project /a add --project /b ruff",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("command.duplicate-flag");
    }
  });

  it("rejects a missing value for a pre-subcommand flag", () => {
    const result = uv("uv --python");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-flag-value");
  });

  it("consumes the next token as the value, getopt-style, and then fails on the leftover subcommand", () => {
    // "add" is consumed as the --python value, so "ruff" becomes the
    // (unknown) subcommand. The parse still fails closed as UNKNOWN.
    const result = uv("uv --python add ruff");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-action");
  });
});

describe("uv: unknown subcommands", () => {
  it("rejects non-install uv subcommands", () => {
    for (const command of [
      "uv run main.py",
      "uv venv",
      "uv build",
      "uv publish",
      "uv init",
      "uv version",
      "uv self update",
      "uv cache clean",
      "uv python install 3.12",
      "uv",
    ]) {
      const result = uv(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-action");
        expect(result.manager).toBe("uv");
      }
    }
  });

  it("rejects shell compound input before uv parsing", () => {
    const result = uv("uv add ruff && uv sync");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });
});

describe("parseUvTokens: direct token API", () => {
  it("accepts a full token list including the manager name", () => {
    const result = parseUvTokens(["uv", "tool", "install", "ruff"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.rawTokens).toEqual(["uv", "tool", "install", "ruff"]);
  });

  it("rejects a token list that does not start with uv", () => {
    const result = parseUvTokens(["npm", "install"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-manager");
  });
});
