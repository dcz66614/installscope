// P044-T008: file-effect unification (PROJECT_BOOK.md §10.4).
//
// The three manager resolvers (T005 npm, T006 pnpm, T007 uv) each emit
// their own `FileEffectEntry[]` in the frozen `FileEffect` taxonomy
// (WILL_WRITE / MAY_WRITE / READ_ONLY / DELETE_RECREATE / UNKNOWN).
// This module is the single place that unifies those lists into one
// normalized list for a report. It does NOT change any resolver's
// rules: it only de-duplicates and merges entries that name the same
// path.
//
// Merge rule (fail-closed, PROJECT_BOOK.md §6.4):
// - Entries on the same path collapse to ONE entry carrying the
//   STRONGEST applicable effect, where strength is the conservative
//   order in EFFECT_PRIORITY:
//       DELETE_RECREATE > WILL_WRITE > MAY_WRITE > UNKNOWN > READ_ONLY
//   DELETE_RECREATE subsumes WILL_WRITE (a delete + rebuild includes
//   a write); WILL_WRITE is never weakened to MAY_WRITE; READ_ONLY is
//   the weakest claim (it is only kept when every source agrees the
//   file is only read).
// - An UNKNOWN effect is NEVER promoted to a definite effect: when
//   UNKNOWN is the only information about a path, the merged entry
//   stays UNKNOWN. UNKNOWN also beats READ_ONLY (a source that cannot
//   prove the outcome blocks a read-only claim). A proven MAY_WRITE /
//   WILL_WRITE / DELETE_RECREATE from one source survives an UNKNOWN
//   from another: the UNKNOWN entry contributes no proof either way,
//   it does not cancel a claim another source proved. The two guards
//   the task brief states are therefore exactly:
//     (a) WILL_WRITE present  => merged is WILL_WRITE or stronger,
//     (b) only UNKNOWN present => merged is UNKNOWN.
// - The merged entry's reason comes from the entries that produced
//   the winning effect (deduplicated, joined with "; "). Reasons of
//   weaker, losing entries are dropped: they describe an effect the
//   merge did not choose, and keeping them would contradict the
//   merged effect.
// - Paths are matched after `path.normalize`, so two spellings of the
//   same path (e.g. with a redundant `.` or `..` segment) collapse.
//   The first-seen spelling is kept; entry order is first-seen order,
//   so merging is deterministic.
//
// Pure functions only: no subprocess, no network, no file I/O.

import path from "node:path";
import type { FileEffect, FileEffectEntry, ReportPath } from "../domain/types.js";

/**
 * Conservative strength of each effect, highest first. Higher means
 * "more consequential / less safe to understate". UNKNOWN sits above
 * READ_ONLY (an unprovable outcome is not a proven read) and below
 * MAY_WRITE (a proven possible write is a definite claim about the
 * command's semantics, which an UNKNOWN from another source does not
 * cancel).
 */
export const EFFECT_PRIORITY: Readonly<Record<FileEffect, number>> = {
  DELETE_RECREATE: 4,
  WILL_WRITE: 3,
  MAY_WRITE: 2,
  UNKNOWN: 1,
  READ_ONLY: 0,
} as const;

/** The stronger (more conservative) of two effects. Never weakens a
 *  WILL_WRITE / DELETE_RECREATE claim, never invents definiteness
 *  from UNKNOWN alone. */
export function strongerEffect(a: FileEffect, b: FileEffect): FileEffect {
  return EFFECT_PRIORITY[a] >= EFFECT_PRIORITY[b] ? a : b;
}

function dedupeKey(entryPath: string): string {
  return path.normalize(entryPath);
}

function isUsableEntry(entry: FileEffectEntry): boolean {
  return (
    typeof entry.path === "string" &&
    entry.path.length > 0 &&
    typeof entry.effect === "string" &&
    entry.effect in EFFECT_PRIORITY &&
    typeof entry.reason === "string" &&
    entry.reason.length > 0
  );
}

/**
 * De-duplicate and merge a list of file effects on the same paths.
 * Entries with an empty path or an unknown effect value are dropped
 * (they cannot be represented in a valid report); everything else is
 * preserved exactly once per normalized path, at its strongest effect.
 */
export function normalizeFileEffects(
  effects: readonly FileEffectEntry[],
): FileEffectEntry[] {
  interface Accumulator {
    path: string;
    effect: FileEffect;
    reasons: string[];
  }
  const merged = new Map<string, Accumulator>();
  for (const entry of effects) {
    if (!isUsableEntry(entry)) continue;
    const key = dedupeKey(entry.path);
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, {
        path: entry.path,
        effect: entry.effect,
        reasons: [entry.reason],
      });
      continue;
    }
    const winning = strongerEffect(existing.effect, entry.effect);
    if (winning === existing.effect && winning === entry.effect) {
      // Same effect: keep both reasons (deduplicated).
      if (!existing.reasons.includes(entry.reason)) {
        existing.reasons.push(entry.reason);
      }
    } else if (winning === entry.effect) {
      // The new entry is strictly stronger: it replaces the effect
      // and its reasons entirely (the weaker reasons described an
      // effect the merge did not choose).
      existing.effect = entry.effect;
      existing.reasons = [entry.reason];
    }
    // Else the existing entry is strictly stronger: the new entry's
    // effect and reason are subsumed; nothing changes.
  }
  return [...merged.values()].map((acc) => ({
    path: acc.path,
    effect: acc.effect,
    reason: acc.reasons.join("; "),
  }));
}

/**
 * For an UNKNOWN report: every manifest / lockfile path the report
 * already lists as a known fact (kind "manifest" or "lockfile", with
 * a determinate path) but which has no file-effect entry yet gets an
 * UNKNOWN effect — the file exists, but its fate cannot be predicted
 * because the target is undetermined. This mirrors what the pnpm
 * resolver already does for its own UNKNOWN reports, applied here so
 * all three managers behave the same. Paths of any other kind
 * (workspace-root, package-root, install-tree, ...) get no effect:
 * they are locations, not files whose write fate is in question.
 * Entries that already have an effect are left untouched.
 */
export function unknownEffectsForKnownPaths(
  paths: readonly ReportPath[],
  existingEffects: readonly FileEffectEntry[],
): FileEffectEntry[] {
  const covered = new Set(
    existingEffects.map((e) => dedupeKey(e.path)),
  );
  const added: FileEffectEntry[] = [];
  for (const entry of paths) {
    if (entry.kind !== "manifest" && entry.kind !== "lockfile") continue;
    if (entry.path === undefined || entry.path.length === 0) continue;
    if (entry.status !== "DETERMINATE") continue;
    if (covered.has(dedupeKey(entry.path))) continue;
    covered.add(dedupeKey(entry.path));
    added.push({
      path: entry.path,
      effect: "UNKNOWN",
      reason:
        "the install target cannot be determined, so the effect on this file cannot be predicted",
    });
  }
  return added;
}
