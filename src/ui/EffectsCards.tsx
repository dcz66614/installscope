// P044-T010: side-effect cards (PROJECT_BOOK.md §8.1, §10.4).
//
// File effects are grouped into manifest / lockfile / install-tree /
// other. Every effect is shown as a TEXT label (WILL_WRITE, MAY_WRITE,
// READ_ONLY, DELETE_RECREATE, UNKNOWN) — status is never color-only:
// the label text is always present and each label also has a distinct
// shape (prefix glyph + border style) so it survives monochrome.

import type { ReactElement } from "react";
import type { FileEffect, FileEffectEntry } from "../domain/types.js";

export const EFFECT_LABELS: Record<FileEffect, string> = {
  WILL_WRITE: "WILL_WRITE — will write",
  MAY_WRITE: "MAY_WRITE — may write",
  READ_ONLY: "READ_ONLY — read only",
  DELETE_RECREATE: "DELETE_RECREATE — delete and recreate",
  UNKNOWN: "UNKNOWN — effect unknown",
};

export const EFFECT_GLYPHS: Record<FileEffect, string> = {
  WILL_WRITE: "✎",
  MAY_WRITE: "~",
  READ_ONLY: "≡",
  DELETE_RECREATE: "↻",
  UNKNOWN: "?",
};

function categoryOf(path: string, targetPath?: string): string {
  const base = path.split("/").pop() ?? path;
  if (base === "package.json" || base === "pyproject.toml") return "Manifest";
  if (base.includes("lock") || base === "npm-shrinkwrap.json") return "Lockfile";
  if (
    (targetPath !== undefined && path === targetPath) ||
    path.includes("node_modules") ||
    path.endsWith(".venv") ||
    path.includes("/.venv/") ||
    path.includes("/tools/")
  ) {
    return "Install tree / environment";
  }
  return "Other file / directory";
}

export function EffectsCards(props: {
  effects: FileEffectEntry[];
  targetPath?: string;
}): ReactElement {
  const { effects, targetPath } = props;
  return (
    <section aria-labelledby="effects-heading" className="panel effects">
      <h2 id="effects-heading">File effects</h2>
      {effects.length === 0 ? (
        <p>
          No file effects could be determined for this report — the target
          is unknown, so no write is claimed for any file.
        </p>
      ) : (
        <ul className="effects-list">
          {effects.map((entry) => (
            <li
              key={entry.path}
              className={`effect-card effect-card--${entry.effect.toLowerCase().replace("_", "-")}`}
            >
              <span className="effect-category">
                {categoryOf(entry.path, targetPath)}
              </span>
              <span className="effect-path">{entry.path}</span>
              <span className="status-label status-label--effect">
                {EFFECT_GLYPHS[entry.effect]} {EFFECT_LABELS[entry.effect]}
              </span>
              <span className="effect-reason">{entry.reason}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="panel-hint">
        Effect legend: WILL_WRITE (will write) · MAY_WRITE (may write) ·
        READ_ONLY (read only) · DELETE_RECREATE (delete and recreate) ·
        UNKNOWN (effect unknown). Effects are predictions from the command
        semantics, not observed file diffs.
      </p>
    </section>
  );
}
