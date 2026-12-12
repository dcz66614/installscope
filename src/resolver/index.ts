// P044: resolver barrel — combined npm + pnpm + uv exports.
// Resolved from the T005/T006/T007 add/add merges by the coordinator;
// each resolver file is owned by its own task.

export { resolveNpm, type ResolveNpmOptions, type ResolveNpmResult } from "./npmResolver.js";
export {
  resolvePnpm,
  resolvePnpmInput,
  type PnpmResolverOptions,
} from "./pnpmResolver.js";
export {
  resolveUv,
  uvResolutionToReport,
  type UvResolution,
  type UvResolverInput,
} from "./uvResolver.js";
