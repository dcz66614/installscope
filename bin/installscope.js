#!/usr/bin/env node
// P044-T009: real CLI entry point — `installscope analyze | report | demo`
// (PROJECT_BOOK.md §11.3; IMPLEMENTATION_PLAN.md §5 "P044-T009").
//
// The CLI sources are TypeScript with bundler-style `.js` import
// specifiers, and the project has no build step that emits JavaScript
// (`build` is `tsc --noEmit && vite build`). This entry therefore runs
// the TypeScript directly on Node 24's built-in type stripping, with the
// small resolve hook in `src/cli/resolve-ts-hooks.mjs` rewriting a
// relative `.js` specifier to its `.ts` sibling when no `.js` file
// exists (see that file). No dependency, no subprocess, no network.
//
// Exit codes are set by the CLI itself (see src/cli/main.ts); this file
// only reports a failure to even load the CLI (e.g. an unsupported
// Node version) and exits 1 in that case.
import { register } from "node:module";
import { pathToFileURL } from "node:url";

try {
  register(
    new URL("../src/cli/resolve-ts-hooks.mjs", import.meta.url).href,
  );
  const { main } = await import("../src/cli/main.ts");
  main(process.argv.slice(2));
} catch (error) {
  const detail =
    error instanceof Error && error.message.length > 0
      ? `: ${error.message}`
      : "";
  console.error(
    `installscope: failed to start the CLI${detail} (requires Node >= 24 with built-in TypeScript support)`,
  );
  process.exitCode = 1;
}
