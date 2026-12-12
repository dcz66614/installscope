// P044-T003: lexer tests.
//
// Covers tokenization for posix-simple / powershell-simple / argv,
// operator and expansion rejection, quoting and escapes, and the shared
// flag parser (via the manager parsers' observable behaviour — see
// npm/pnpm/uv tests for flag-level cases).
import { describe, expect, it } from "vitest";
import {
  parseFlags,
  tokenizeArgv,
  tokenizeCommand,
} from "../../src/command/lexer.js";

function posix(command: string) {
  return tokenizeCommand(command, "posix-simple");
}

function powershell(command: string) {
  return tokenizeCommand(command, "powershell-simple");
}

function texts(
  result: ReturnType<typeof tokenizeCommand>,
): string[] | undefined {
  return result.ok ? result.ast.map((t) => t.text) : undefined;
}

describe("tokenizeCommand: normal cases", () => {
  it("splits on whitespace", () => {
    expect(texts(posix("npm install -g @google/gemini-cli"))).toEqual([
      "npm",
      "install",
      "-g",
      "@google/gemini-cli",
    ]);
  });

  it("handles tabs and repeated spaces", () => {
    expect(texts(posix("pnpm\tadd   zod"))).toEqual(["pnpm", "add", "zod"]);
  });

  it("keeps quoted spans together and marks them quoted", () => {
    const result = posix(`npm install "a b" 'c d'`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast).toEqual([
      { text: "npm", quoted: false },
      { text: "install", quoted: false },
      { text: "a b", quoted: true },
      { text: "c d", quoted: true },
    ]);
  });

  it("joins quoted and bare parts into one token", () => {
    expect(texts(posix(`npm install foo"bar baz"qux`))).toEqual([
      "npm",
      "install",
      "foobar bazqux",
    ]);
  });

  it("treats a quoted flag spelling as the flag once quotes are stripped", () => {
    // Quoting affects the shell, not argv parsing: "--global" is still
    // the flag. This is covered end-to-end in npm.test.ts; here we just
    // assert the lexer hands the bare text through.
    expect(texts(posix(`npm install "--global"`))).toEqual([
      "npm",
      "install",
      "--global",
    ]);
  });

  it("posix backslash escapes a space", () => {
    expect(texts(posix("npm install foo\\ bar"))).toEqual([
      "npm",
      "install",
      "foo bar",
    ]);
  });

  it("posix backslash escapes operators into literal text", () => {
    expect(texts(posix("npm install foo\\&\\&bar"))).toEqual([
      "npm",
      "install",
      "foo&&bar",
    ]);
  });

  it("posix single quotes keep $ literal", () => {
    expect(texts(posix("npm install '$FOO'"))).toEqual([
      "npm",
      "install",
      "$FOO",
    ]);
  });

  it("posix double quotes keep ~ literal (no tilde expansion in quotes)", () => {
    expect(texts(posix('npm install "~/x"'))).toEqual(["npm", "install", "~/x"]);
  });

  it("powershell backtick escapes $ into literal text", () => {
    expect(texts(powershell("npm install foo`$bar"))).toEqual([
      "npm",
      "install",
      "foo$bar",
    ]);
  });

  it("powershell strips a leading & call operator", () => {
    expect(texts(powershell("& pnpm add zod"))).toEqual([
      "pnpm",
      "add",
      "zod",
    ]);
  });

  it("powershell '' inside single quotes is an escaped quote", () => {
    expect(texts(powershell("npm install 'it''s'"))).toEqual([
      "npm",
      "install",
      "it's",
    ]);
  });

  it("powershell \"\" inside double quotes is an escaped quote", () => {
    expect(texts(powershell('npm install "a""b"'))).toEqual([
      "npm",
      "install",
      'a"b',
    ]);
  });

  it("a # mid-token is literal, not a comment", () => {
    expect(texts(posix("npm install foo#bar"))).toEqual([
      "npm",
      "install",
      "foo#bar",
    ]);
  });

  it("scoped packages starting with @ are literal in posix", () => {
    expect(texts(posix("npm install @scope/pkg@^1.0.0"))).toEqual([
      "npm",
      "install",
      "@scope/pkg@^1.0.0",
    ]);
  });
});

describe("tokenizeCommand: compound / operator rejection", () => {
  const compoundCases: Array<[string, string]> = [
    ["cd packages/api && pnpm add zod", "&&"],
    ["npm install zod && npm install eslint", "&&"],
    ["npm install zod; npm install eslint", ";"],
    ["npm install zod | cat", "|"],
    ["npm install zod || npm install eslint", "||"],
    ["npm install zod > /tmp/x", ">"],
    ["npm install zod >> /tmp/x", ">>"],
    ["npm install zod < /tmp/x", "<"],
    ["npm install zod & npm install eslint", "&"],
    ["(npm install zod)", "("],
    ["npm install zod;echo hi", ";"],
  ];
  it.each(compoundCases)(
    "rejects %s as shell.compound-command",
    (command) => {
      const result = posix(command);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.ruleId).toBe("shell.compound-command");
      expect(result.reason).toBeTruthy();
    },
  );

  it("rejects powershell ; and | and >", () => {
    for (const command of [
      "pnpm add zod; pnpm add eslint",
      "pnpm add zod | Out-File x",
      "pnpm add zod > x.txt",
    ]) {
      const result = powershell(command);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.ruleId).toBe("shell.compound-command");
      }
    }
  });

  it("rejects a bare & in powershell (call operator needs a following command)", () => {
    const result = powershell("&pnpm add zod");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });

  it("rejects powershell subexpressions", () => {
    for (const command of ["$(pnpm add zod)", "@(1,2)"]) {
      const result = powershell(command);
      expect(result.ok).toBe(false);
    }
  });
});

describe("tokenizeCommand: expansion rejection", () => {
  it("rejects unquoted $VAR", () => {
    const result = posix("npm install $HOME");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.variable-expansion");
  });

  it("rejects ${VAR} and $(...)", () => {
    for (const command of ["npm install ${PKG}", "npm install $(cat x)"]) {
      const result = posix(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("shell.variable-expansion");
    }
  });

  it("rejects backtick command substitution", () => {
    const result = posix("npm install `cat x`");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });

  it("rejects $ inside double quotes", () => {
    const result = posix('npm install "${PKG}"');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.variable-expansion");
  });

  it("rejects backticks inside double quotes", () => {
    const result = posix('npm install "`cat x`"');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });

  it("rejects powershell $env: expansion", () => {
    const result = powershell("npm install $env:HOME");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.variable-expansion");
  });

  it("rejects tilde expansion at token start (posix)", () => {
    const result = posix("npm install ~/x");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.variable-expansion");
  });

  it("accepts a literal $ escaped with backslash (posix)", () => {
    expect(texts(posix("npm install \\$FOO"))).toEqual(["npm", "install", "$FOO"]);
  });
});

describe("tokenizeCommand: ambiguity rejection", () => {
  it("rejects empty and whitespace-only commands", () => {
    for (const command of ["", "   ", "\t"]) {
      const result = posix(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("shell.empty-command");
    }
  });

  it("rejects multi-line commands", () => {
    const result = posix("npm install a\nnpm install b");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
  });

  it("rejects unterminated single and double quotes", () => {
    for (const command of ["npm install 'zod", 'npm install "zod']) {
      const result = posix(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("shell.unterminated-quote");
    }
  });

  it("rejects a dangling escape at end of command", () => {
    const result = posix("npm install foo\\");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.ambiguous-tokenization");
  });

  it("rejects a # comment at token start", () => {
    const result = posix("npm install # comment");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.comment");
  });

  it("rejects unquoted glob characters", () => {
    for (const command of ["npm install foo*", "npm install foo?", "npm install [a]"]) {
      const result = posix(command);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("shell.ambiguous-tokenization");
    }
  });

  it("accepts quoted glob characters as literal text", () => {
    expect(texts(posix('npm install "foo*"'))).toEqual(["npm", "install", "foo*"]);
  });

  it("rejects an empty quoted argument", () => {
    const result = posix('npm install ""');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.ambiguous-tokenization");
  });

  it("rejects control characters", () => {
    const result = posix("npm install a\x01b");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.ambiguous-tokenization");
  });
});

describe("tokenizeArgv", () => {
  it("passes pre-split tokens through literally", () => {
    const result = tokenizeArgv(["npm", "install", "-g", "@scope/pkg"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.map((t) => t.text)).toEqual([
      "npm",
      "install",
      "-g",
      "@scope/pkg",
    ]);
    expect(result.ast.every((t) => t.quoted === false)).toBe(true);
  });

  it("does not expand $ in argv (no shell involved)", () => {
    const result = tokenizeArgv(["npm", "install", "$FOO"]);
    expect(result.ok).toBe(true);
  });

  it("rejects an empty argv", () => {
    const result = tokenizeArgv([]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("shell.empty-command");
  });

  it("rejects bare operator tokens leaked from shell text", () => {
    for (const op of ["&&", ";", "|", ">", "<", "&"]) {
      const result = tokenizeArgv(["npm", "install", op, "x"]);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("shell.compound-command");
    }
  });

  it("rejects empty and NUL-containing arguments", () => {
    expect(tokenizeArgv(["npm", "install", ""]).ok).toBe(false);
    expect(tokenizeArgv(["npm", "install", "a\0b"]).ok).toBe(false);
  });
});

describe("parseFlags", () => {
  const spec = {
    boolean: { global: ["--global", "-g"], dev: ["--dev"] },
    value: { prefix: ["--prefix"], workspace: ["--workspace", "-w"] },
    repeatableValue: { with: ["--with"] },
  };

  it("parses long, short, = and attached forms", () => {
    const result = parseFlags(
      ["--global", "--prefix=/a/b", "-wfoo", "pkg"],
      spec,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.booleans.has("global")).toBe(true);
    expect(result.ast.values.get("prefix")).toEqual(["/a/b"]);
    expect(result.ast.values.get("workspace")).toEqual(["foo"]);
    expect(result.ast.positionals).toEqual(["pkg"]);
  });

  it("parses separate short values and -w=value", () => {
    const result = parseFlags(["-w", "foo", "--prefix", "/x"], spec);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.values.get("workspace")).toEqual(["foo"]);
    expect(result.ast.values.get("prefix")).toEqual(["/x"]);
  });

  it("expands combined boolean short clusters", () => {
    const result = parseFlags(["-g", "--dev"], spec);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.booleans.has("global")).toBe(true);
    expect(result.ast.booleans.has("dev")).toBe(true);
  });

  it("treats everything after -- as positional", () => {
    const result = parseFlags(["--global", "--", "--dev", "-g"], spec);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.booleans.has("global")).toBe(true);
    expect(result.ast.booleans.has("dev")).toBe(false);
    expect(result.ast.positionals).toEqual(["--dev", "-g"]);
  });

  it("accumulates repeatable value flags", () => {
    const result = parseFlags(["--with", "a", "--with=b"], spec);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ast.values.get("with")).toEqual(["a", "b"]);
  });

  it("rejects unknown long and short flags", () => {
    for (const tokens of [["--bogus"], ["-x"], ["--glob"]]) {
      const result = parseFlags(tokens, spec);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("command.unknown-flag");
    }
  });

  it("rejects a value on a boolean flag", () => {
    const result = parseFlags(["--global=true"], spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.unknown-flag");
  });

  it("rejects a missing value (end of tokens or next token is a flag)", () => {
    for (const tokens of [["--prefix"], ["--prefix", "-g"], ["-w"]]) {
      const result = parseFlags(tokens, spec);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.ruleId).toBe("command.missing-flag-value");
    }
  });

  it("rejects an empty = value", () => {
    const result = parseFlags(["--prefix="], spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.missing-flag-value");
  });

  it("rejects repeating a non-repeatable value flag", () => {
    const result = parseFlags(["--prefix", "/a", "--prefix", "/b"], spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.ruleId).toBe("command.duplicate-flag");
  });

  it("accepts repeating a boolean flag (idempotent)", () => {
    const result = parseFlags(["-g", "--global"], spec);
    expect(result.ok).toBe(true);
  });
});
