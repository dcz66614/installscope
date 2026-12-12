// P044-T003: pnpm parser tests (PROJECT_BOOK.md §6.2).
import { describe, expect, it } from "vitest";
import { parsePnpmTokens } from "../../src/command/pnpm.js";
import { tokenizeCommand } from "../../src/command/lexer.js";

// Exercises the lexer + pnpm parser (the dispatcher itself is covered in
// parse.test.ts); returns the pnpm-specific AST type.
function pnpm(command: string) {
  const lexed = tokenizeCommand(command, "posix-simple");
  if (!lexed.ok) return lexed;
  return parsePnpmTokens(lexed.ast.map((t) => t.text));
}

describe("pnpm: normal parses", () => {
  it("parses bare pnpm install and pnpm i", () => {
    for (const command of ["pnpm install", "pnpm i"]) {
      const result = pnpm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.manager).toBe("pnpm");
      expect(result.ast.action).toBe("install");
      expect(result.ast.packages).toEqual([]);
      expect(result.ast.global).toBe(false);
      expect(result.ast.workspaceRoot).toBe(false);
    }
  });

  it("parses pnpm add with packages", () => {
    const result = pnpm("pnpm add zod");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("add");
    expect(result.ast.packages).toEqual(["zod"]);
  });

  it("parses pnpm update and pnpm up", () => {
    for (const command of ["pnpm update", "pnpm up", "pnpm update zod"]) {
      const result = pnpm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.action).toBe("update");
    }
    const withPkg = pnpm("pnpm up zod eslint");
    expect(withPkg.ok).toBe(true);
    if (!withPkg.ok) return;
    expect(withPkg.ast.packages).toEqual(["zod", "eslint"]);
  });

  it("parses pnpm add -g", () => {
    for (const command of ["pnpm add -g ruff", "pnpm add --global ruff"]) {
      const result = pnpm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.global).toBe(true);
      expect(result.ast.packages).toEqual(["ruff"]);
    }
  });

  it("treats -w / --workspace as a BOOLEAN (workspace root), unlike npm", () => {
    for (const command of ["pnpm add -w zod", "pnpm add --workspace zod"]) {
      const result = pnpm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.workspaceRoot).toBe(true);
      expect(result.ast.packages).toEqual(["zod"]);
    }
  });

  it("does not consume the package after -w as a workspace value", () => {
    // pnpm -w takes no value: the next token is the package.
    const result = pnpm("pnpm add -w zod");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.packages).toEqual(["zod"]);
  });

  it("parses --lockfile-only and --ignore-workspace", () => {
    const lockfileOnly = pnpm("pnpm install --lockfile-only");
    expect(lockfileOnly.ok).toBe(true);
    if (!lockfileOnly.ok) return;
    expect(lockfileOnly.ast.lockfileOnly).toBe(true);
    expect(lockfileOnly.ast.ignoreWorkspace).toBe(false);

    const ignore = pnpm("pnpm add --ignore-workspace zod");
    expect(ignore.ok).toBe(true);
    if (!ignore.ok) return;
    expect(ignore.ast.ignoreWorkspace).toBe(true);
    expect(ignore.ast.packages).toEqual(["zod"]);
  });

  it("parses pnpm update -g", () => {
    const result = pnpm("pnpm update -g");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("update");
    expect(result.ast.global).toBe(true);
  });

  it("treats tokens after -- as positionals", () => {
    const result = pnpm("pnpm add -- -g");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.global).toBe(false);
    expect(result.ast.packages).toEqual(["-g"]);
  });
});

describe("pnpm: unknown actions", () => {
  it("rejects other pnpm subcommands", () => {
    for (const command of [
      "pnpm ci",
      "pnpm remove zod",
      "pnpm uninstall zod",
      "pnpm run test",
      "pnpm dlx foo",
      "pnpm exec foo",
      "pnpm outdated",
      "pnpm store status",
      "pnpm env list",
      "pnpm config get prefix",
      "pnpm list",
      "pnpm a zod",
    ]) {
      const result = pnpm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-action");
        expect(result.manager).toBe("pnpm");
      }
    }
  });

  it("rejects bare pnpm with no subcommand", () => {
    const result = pnpm("pnpm");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-action");
  });
});

describe("pnpm: filters and unknown flags", () => {
  it("rejects --filter in every spelling", () => {
    for (const command of [
      "pnpm add --filter @repo/api zod",
      "pnpm add --filter=@repo/api zod",
      "pnpm add -F @repo/api zod",
      "pnpm add -F@repo/api zod",
      "pnpm install --filter ...",
      "pnpm update --filter @repo/api",
    ]) {
      const result = pnpm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("pnpm.filter-unsupported");
        expect(result.manager).toBe("pnpm");
      }
    }
  });

  it("rejects flags outside the §6.2 subset", () => {
    for (const command of [
      "pnpm add --save-dev zod",
      "pnpm add -D zod",
      "pnpm add --save-prod zod",
      "pnpm add --dir /tmp/x zod",
      "pnpm add --prod zod",
      "pnpm add --workspace-root zod",
      "pnpm install --frozen-lockfile",
      "pnpm install --prefer-offline",
    ]) {
      const result = pnpm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-flag");
        expect(result.manager).toBe("pnpm");
      }
    }
  });
});

describe("pnpm: contradictory and invalid combinations", () => {
  it("rejects packages after pnpm install", () => {
    const result = pnpm("pnpm install zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unexpected-argument");
  });

  it("rejects pnpm add with no package", () => {
    const result = pnpm("pnpm add");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argument");
  });

  it("rejects pnpm install -g", () => {
    const result = pnpm("pnpm install -g");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.conflicting-scope");
  });

  it("rejects -g combined with -w / --lockfile-only / --ignore-workspace", () => {
    for (const command of [
      "pnpm add -g -w zod",
      "pnpm add -g --lockfile-only zod",
      "pnpm add -g --ignore-workspace zod",
      "pnpm add -gw zod",
    ]) {
      const result = pnpm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("command.conflicting-scope");
    }
  });

  it("rejects shell compound input before pnpm parsing", () => {
    const result = pnpm("pnpm add zod && pnpm add eslint");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });
});

describe("parsePnpmTokens: direct token API", () => {
  it("accepts a full token list including the manager name", () => {
    const result = parsePnpmTokens(["pnpm", "add", "-w", "zod"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.rawTokens).toEqual(["pnpm", "add", "-w", "zod"]);
    expect(result.ast.workspaceRoot).toBe(true);
  });

  it("rejects a token list that does not start with pnpm", () => {
    const result = parsePnpmTokens(["npm", "install"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-manager");
  });
});
