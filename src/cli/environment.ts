// P044-T009: environment snapshot for the CLI.
//
// The analyzer itself never reads `process.env` (frozen T004 rule:
// the input carries an explicit, whitelisted environment snapshot).
// The CLI is the one place that bridges the real process environment
// into that snapshot — and only for the whitelisted path variables in
// ENVIRONMENT_WHITELIST (PROJECT_BOOK.md §10.3, §11.1). PATH, tokens,
// passwords and credentials are never copied, even if present.

import { ENVIRONMENT_WHITELIST } from "../domain/types.js";

/**
 * Build the whitelisted environment snapshot from a process-env-like
 * mapping (normally `process.env`). Only keys on ENVIRONMENT_WHITELIST
 * with a non-empty string value are copied; everything else is dropped.
 */
export function snapshotEnvironment(
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const key of ENVIRONMENT_WHITELIST) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      snapshot[key] = value;
    }
  }
  return snapshot;
}
