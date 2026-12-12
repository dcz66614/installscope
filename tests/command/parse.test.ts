// P044-T003: dispatcher tests for parseCommand.
//
// Covers: manager dispatch, the argv dialect, unknown managers, the
// never-throws contract, and the six T002 example command fixtures
// (C001–C006) at the parse layer. Note the boundary: C006
// ("pnpm install" in a pnpm-Python-integration layout) parses FINE here
// — the UNKNOWN verdict for that fixture comes from the resolver (T006)
// detecting the Python integration, not from the parser.
import { describe, expect, it } from "vitest";
import { parseCommand, parseCommandText } from "../../src/command/index.js";
import type { InstallScopeInputV1 } from "../../src/domain/types.js";

function input(overrides: Partial<InstallScopeInputV1>): InstallScopeInputV1 {
  return {
    schemaVersion: "installscope.input/v1",
    cwd: "/work/repo/packages/api",
    command: "pnpm add zod",
    shellDialect: "posix-simple",
    platform: "linux",
    managerVersion: "10.0.0",
    environment: {},
    ...overrides,
  };
}

describe("parseCommand: manager dispatch", () => {
  it("dispatches npm / pnpm / uv by first token", () => {
    const npm = parseCommand(input({ command: "npm install -g x" }));
    expect(npm.ok).toBe(true);
    if (npm.ok) expect(npm.ast.manager).toBe("npm");

    const pnpm = parseCommand(input({ command: "pnpm add zod" }));
    expect(pnpm.ok).toBe(true);
    if (pnpm.ok) expect(pnpm.ast.manager).toBe("pnpm");

    const uv = parseCommand(input({ command: "uv add ruff" }));
    expect(uv.ok).toBe(true);
    if (uv.ok) expect(uv.ast.manager).toBe("uv");
  });

  it("is case-sensitive on the manager name", () => {
    const result = parseCommand(input({ command: "NPM install" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-manager");
  });

  it("rejects unknown managers", () => {
    for (const command of [
      "yarn add zod",
      "bun add zod",
      "npx foo",
      "pnpx foo",
      "sudo npm install",
      "pip install ruff",
      "uvx ruff",
      "node npm install",
      "./npm install",
      "/usr/bin/npm install",
    ]) {
      const result = parseCommand(input({ command }));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("command.unknown-manager");
        expect(result.manager).toBeUndefined();
      }
    }
  });

  it("rejects an empty command", () => {
    const result = parseCommand(input({ command: "" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.empty-command");
  });
});

describe("parseCommand: argv dialect", () => {
  it("parses from argv and ignores the command string", () => {
    const result = parseCommand(
      input({
        command: "ignored",
        shellDialect: "argv",
        argv: ["npm", "install", "-g", "x"],
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("npm");
    if (result.ast.manager === "npm") {
      expect(result.ast.global).toBe(true);
    }
  });

  it("rejects the argv dialect with no argv array", () => {
    const result = parseCommand(
      input({ shellDialect: "argv", argv: undefined }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-argv");
  });

  it("rejects an empty argv array", () => {
    const result = parseCommand(input({ shellDialect: "argv", argv: [] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.empty-command");
  });

  it("rejects operator tokens inside argv", () => {
    const result = parseCommand(
      input({
        shellDialect: "argv",
        argv: ["npm", "install", "&&", "x"],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });

  it("keeps $ literal in argv (no shell expansion)", () => {
    const result = parseCommandText(
      "",
      "argv",
      ["npm", "install", "$FOO"],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("npm");
  });
});

describe("parseCommand: powershell-simple dialect", () => {
  it("parses a command with a leading & call operator", () => {
    const result = parseCommand(
      input({ command: "& pnpm add zod", shellDialect: "powershell-simple" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("pnpm");
  });

  it("rejects powershell compound input", () => {
    const result = parseCommand(
      input({
        command: "pnpm add zod; pnpm add eslint",
        shellDialect: "powershell-simple",
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });

  it("rejects powershell variable expansion", () => {
    const result = parseCommand(
      input({
        command: "pnpm add $env:PKG",
        shellDialect: "powershell-simple",
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.variable-expansion");
  });
});

describe("parseCommand: T002 example fixtures C001–C006 (parse layer)", () => {
  it("C001 pnpm add zod -> pnpm/add, one package", () => {
    const result = parseCommandText("pnpm add zod", "posix-simple");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("pnpm");
    if (result.ast.manager === "pnpm") {
      expect(result.ast.action).toBe("add");
      expect(result.ast.packages).toEqual(["zod"]);
    }
  });

  it("C002 npm install -g @google/gemini-cli -> npm/install, global", () => {
    const result = parseCommandText(
      "npm install -g @google/gemini-cli",
      "posix-simple",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("npm");
    if (result.ast.manager === "npm") {
      expect(result.ast.action).toBe("install");
      expect(result.ast.global).toBe(true);
      expect(result.ast.packages).toEqual(["@google/gemini-cli"]);
    }
  });

  it("C003 cd ... && pnpm add zod -> UNKNOWN shell.compound-command", () => {
    const result = parseCommandText(
      "cd packages/api && pnpm add zod",
      "posix-simple",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // Same ruleId the fixture's golden label cites.
    expect(result.ruleId).toBe("shell.compound-command");
    expect(result.reason).toBeTruthy();
  });

  it("C004 uv tool install ruff -> uv/tool-install", () => {
    const result = parseCommandText("uv tool install ruff", "posix-simple");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("uv");
    if (result.ast.manager === "uv") {
      expect(result.ast.action).toBe("tool-install");
      expect(result.ast.packages).toEqual(["ruff"]);
    }
  });

  it("C005 uv add ruff -> uv/add", () => {
    const result = parseCommandText("uv add ruff", "posix-simple");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("uv");
    if (result.ast.manager === "uv") {
      expect(result.ast.action).toBe("add");
      expect(result.ast.packages).toEqual(["ruff"]);
    }
  });

  it("C006 pnpm install parses OK (its UNKNOWN comes from the resolver, not the parser)", () => {
    const result = parseCommandText("pnpm install", "posix-simple");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.manager).toBe("pnpm");
    if (result.ast.manager === "pnpm") {
      expect(result.ast.action).toBe("install");
    }
  });
});

describe("parseCommand: never throws", () => {
  const nastyInputs: string[] = [
    "",
    " ",
    "&&",
    "npm",
    "npm ",
    "npm install --",
    "npm install -- --",
    "npm install -",
    "npm install --prefix -- -g",
    "npm install \"",
    "npm install '",
    "npm install \\",
    "npm install `",
    "npm install $",
    "npm install ${",
    "npm install $(",
    "npm install ~",
    "npm install #",
    "npm install \x00",
    "npm install \x7f",
    "npm install a\x01b",
    "npm install --=x",
    "npm install ---x",
    "npm install ----",
    "pnpm add --filter",
    "pnpm add -F",
    "uv --python",
    "uv --project=",
    "uv -- --python 3.12 add ruff",
    "uv add --python --system ruff",
    "uv pip",
    "uv tool",
    "uv pip install --target",
    "npm install --workspace -g",
    "npm install -wwww",
    "npm install -g -g -g",
    "pnpm add -",
    "uv tool install --with",
    "uv tool install --from",
    "npm install \t\n zod",
    "npm install zod\r",
    "\n",
    "npm install 'a''b'",
    "npm install \"a\"\"b\"",
  ];

  it.each(nastyInputs)(
    "returns a result object (never throws) for %j",
    (command) => {
      let result: ReturnType<typeof parseCommandText>;
      expect(() => {
        result = parseCommandText(command, "posix-simple");
      }).not.toThrow();
      expect(typeof result!.ok).toBe("boolean");
      if (!result!.ok) {
        expect(typeof result!.ruleId).toBe("string");
        expect(result!.ruleId.length).toBeGreaterThan(0);
        expect(typeof result!.reason).toBe("string");
        expect(result!.reason.length).toBeGreaterThan(0);
      }
    },
  );

  it("returns a result object (never throws) for nasty argv arrays", () => {
    const nastyArgvs: string[][] = [
      [],
      [""],
      ["npm"],
      ["npm", "install", ""],
      ["npm", "install", "\0"],
      ["uv", "--python"],
      ["pnpm", "add", "--filter"],
    ];
    for (const argv of nastyArgvs) {
      let result: ReturnType<typeof parseCommandText>;
      expect(() => {
        result = parseCommandText("", "argv", argv);
      }).not.toThrow();
      expect(typeof result!.ok).toBe("boolean");
    }
  });
});
