// P044-T003: npm parser tests (PROJECT_BOOK.md §6.1).
import { describe, expect, it } from "vitest";
import { parseNpmTokens } from "../../src/command/npm.js";
import { tokenizeCommand } from "../../src/command/lexer.js";

// Exercises the lexer + npm parser (the dispatcher itself is covered in
// parse.test.ts); returns the npm-specific AST type.
function npm(command: string) {
  const lexed = tokenizeCommand(command, "posix-simple");
  if (!lexed.ok) return lexed;
  return parseNpmTokens(lexed.ast.map((t) => t.text));
}

describe("npm: normal parses", () => {
  it("parses bare npm install (no packages)", () => {
    const result = npm("npm install");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("npm");
    expect(result.ast.action).toBe("install");
    expect(result.ast.verb).toBe("install");
    expect(result.ast.packages).toEqual([]);
    expect(result.ast.global).toBe(false);
    expect(result.ast.prefix).toBeUndefined();
    expect(result.ast.workspaces).toEqual([]);
  });

  it("parses npm i and npm add aliases", () => {
    for (const command of ["npm i zod", "npm add zod"]) {
      const result = npm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.action).toBe("install");
      expect(result.ast.packages).toEqual(["zod"]);
    }
  });

  it("parses multiple packages in order", () => {
    const result = npm("npm install zod eslint @scope/pkg@^1.0.0");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.packages).toEqual(["zod", "eslint", "@scope/pkg@^1.0.0"]);
  });

  it("parses npm ci", () => {
    const result = npm("npm ci");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.action).toBe("ci");
    expect(result.ast.packages).toEqual([]);
  });

  it("parses npm update with and without packages", () => {
    const bare = npm("npm update");
    expect(bare.ok).toBe(true);
    const withPkg = npm("npm update zod eslint");
    expect(withPkg.ok).toBe(true);
    if (!withPkg.ok) return;
    expect(withPkg.ast.action).toBe("update");
    expect(withPkg.ast.packages).toEqual(["zod", "eslint"]);
  });

  it("parses -g and --global", () => {
    for (const command of [
      "npm install -g @google/gemini-cli",
      "npm install --global @google/gemini-cli",
      "npm update -g zod",
    ]) {
      const result = npm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.global).toBe(true);
    }
  });

  it("parses --prefix in separate and = forms", () => {
    for (const command of [
      "npm install --prefix /work/npm-global zod",
      "npm install --prefix=/work/npm-global zod",
    ]) {
      const result = npm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.prefix).toBe("/work/npm-global");
    }
  });

  it("parses --workspace in all supported forms", () => {
    const cases: Array<[string, string]> = [
      ["npm install --workspace @repo/api zod", "@repo/api"],
      ["npm install --workspace=@repo/api zod", "@repo/api"],
      ["npm install -w @repo/api zod", "@repo/api"],
      ["npm install -w@repo/api zod", "@repo/api"],
      ["npm install -w=@repo/api zod", "@repo/api"],
      ["npm install --workspace packages/api zod", "packages/api"],
    ];
    for (const [command, expected] of cases) {
      const result = npm(command);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.ast.workspaces).toEqual([expected]);
    }
  });

  it("records multiple --workspace values (uniqueness is the resolver's job)", () => {
    const result = npm("npm install -w a -w b zod");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.workspaces).toEqual(["a", "b"]);
  });

  it("treats tokens after -- as positionals", () => {
    const result = npm("npm install -- -g");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.global).toBe(false);
    expect(result.ast.packages).toEqual(["-g"]);
  });

  it("accepts flags after packages", () => {
    const result = npm("npm install zod -g");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.global).toBe(true);
    expect(result.ast.packages).toEqual(["zod"]);
  });

  it("parses a quoted --global as the flag (quotes are stripped by the shell)", () => {
    const result = npm(`npm install "--global" zod`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.global).toBe(true);
  });
});

describe("npm: unknown actions and managers", () => {
  it("rejects other npm subcommands", () => {
    for (const command of [
      "npm run test",
      "npm test",
      "npm publish",
      "npm uninstall zod",
      "npm remove zod",
      "npm exec foo",
      "npm audit",
      "npm init",
      "npm config get prefix",
      "npm in zod",
    ]) {
      const result = npm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-action");
        expect(result.manager).toBe("npm");
      }
    }
  });

  it("rejects bare npm with no subcommand", () => {
    const result = npm("npm");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-action");
  });

  it("rejects flags before the action verb", () => {
    const result = npm("npm --prefix /x install");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-action");
  });
});

describe("npm: unknown flags and bad values", () => {
  it("rejects flags outside the §6.1 subset", () => {
    for (const command of [
      "npm install --save-dev zod",
      "npm install -D zod",
      "npm install --save-exact zod",
      "npm install --dry-run zod",
      "npm install --workspaces zod",
      "npm install --include-workspace-root zod",
      "npm install --no-save zod",
      "npm install --omit=dev zod",
    ]) {
      const result = npm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-flag");
        expect(result.manager).toBe("npm");
      }
    }
  });

  it("rejects a missing --prefix / --workspace value", () => {
    for (const command of [
      "npm install --prefix",
      "npm install --workspace",
      "npm install -w",
      "npm install --prefix=",
    ]) {
      const result = npm(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("command.missing-flag-value");
    }
  });

  it("rejects a boolean flag given a value", () => {
    const result = npm("npm install --global=true zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-flag");
  });

  it("rejects a repeated --prefix", () => {
    const result = npm("npm install --prefix /a --prefix /b zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.duplicate-flag");
  });

  it("rejects an unknown short flag", () => {
    const result = npm("npm install -x zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-flag");
  });
});

describe("npm: contradictory and invalid combinations", () => {
  it("rejects packages after npm ci", () => {
    const result = npm("npm ci zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unexpected-argument");
  });

  it("rejects npm ci -g", () => {
    const result = npm("npm ci -g");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.conflicting-scope");
  });

  it("rejects -g combined with --workspace", () => {
    const result = npm("npm install -g --workspace foo zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.conflicting-scope");
  });

  it("rejects --prefix combined with --workspace", () => {
    const result = npm("npm install --prefix /x --workspace foo zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.conflicting-scope");
  });

  it("allows npm ci with --prefix and --workspace", () => {
    for (const command of ["npm ci --prefix /x", "npm ci --workspace foo"]) {
      expect(npm(command).ok).toBe(true);
    }
  });

  it("rejects shell compound input before npm parsing", () => {
    const result = npm("npm install zod && npm install eslint");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });
});

describe("parseNpmTokens: direct token API", () => {
  it("accepts a full token list including the manager name", () => {
    const result = parseNpmTokens(["npm", "install", "-g", "zod"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.rawTokens).toEqual(["npm", "install", "-g", "zod"]);
  });

  it("rejects a token list that does not start with npm", () => {
    const result = parseNpmTokens(["pnpm", "install"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-manager");
  });
});
