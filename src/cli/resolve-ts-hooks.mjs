// P044-T009: Node module-resolution hook for the CLI entry point.
//
// The frozen source tree is TypeScript with bundler-style `.js` import
// specifiers (e.g. `import { x } from "../command/index.js"`), while the
// CLI must run under plain `node bin/installscope.js` on a fresh checkout
// (no build step, no new dependency — IMPLEMENTATION_PLAN.md §8.1 keeps
// the `build` script as `tsc --noEmit && vite build`, which emits
// nothing). Node 24's built-in type stripping can load `.ts` files, but
// it does NOT rewrite a `.js` specifier to its `.ts` sibling, so a plain
// `import "../src/cli/main.ts"` would fail one level down when the
// analyzer's own `.js` imports resolve.
//
// This hook closes exactly that gap: when a relative `.js` specifier has
// no matching `.js` file on disk but a `.ts` sibling exists, resolution
// is rewritten to the `.ts` file (which Node then loads with type
// stripping). Bare specifiers (npm packages) and real `.js` files pass
// through untouched. It is registered once by `bin/installscope.js`
// before the CLI module is imported, and it is never used by the
// analyzer itself — analysis stays pure, read-only, and subprocess-free.

import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export async function resolve(specifier, context, nextResolve) {
  if (
    typeof specifier === "string" &&
    specifier.endsWith(".js") &&
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    typeof context.parentURL === "string" &&
    context.parentURL.startsWith("file://")
  ) {
    const parentPath = fileURLToPath(context.parentURL);
    const jsPath = path.resolve(path.dirname(parentPath), specifier);
    const tsPath = `${jsPath.slice(0, -".js".length)}.ts`;
    if (!existsSync(jsPath) && existsSync(tsPath)) {
      return { url: pathToFileURL(tsPath).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
