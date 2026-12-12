// P044-T007: shared helpers for the uv resolver tests.
//
// Every test builds a synthetic directory tree in a fresh temp dir and
// removes it afterwards (same pattern as tests/discovery/helpers.ts).
// Nothing here touches a real user repository.

import { tokenizeCommand } from "../../../src/command/lexer.js";
import { parseUvTokens, type UvAst } from "../../../src/command/uv.js";

export {
  cleanupTempDirs,
  pyprojectToml,
  tempDir,
  writeTree,
} from "../../discovery/helpers.js";

/** Parse a uv command string into its AST; throws when the parser
 *  fails closed (callers that expect a parse failure use
 *  `parseUvResult` instead). */
export function parseUv(command: string): UvAst {
  const result = parseUvResult(command);
  if (!result.ok) {
    throw new Error(
      `expected "${command}" to parse, got ${result.ruleId}: ${result.reason}`,
    );
  }
  return result.ast;
}

/** Parse a uv command string, returning the raw parse outcome so
 *  fail-closed cases can assert on ruleId. */
export function parseUvResult(command: string) {
  const lexed = tokenizeCommand(command, "posix-simple");
  if (!lexed.ok) return lexed;
  return parseUvTokens(lexed.ast.map((t) => t.text));
}

/** A uv workspace root pyproject (virtual root: no [project] table). */
export function workspacePyproject(members: string[]): string {
  return `[tool.uv.workspace]\nmembers = [${members.map((m) => `"${m}"`).join(", ")}]\n`;
}
