// P044-T010: InstallScope static UI (PROJECT_BOOK.md §8).
//
// Layout: input bar (cwd, command, shell dialect, manager version
// source) — preset selector — landing-path diagram — directory tree —
// side-effect cards — reasons chain — JSON report import.
//
// This is a STATIC viewer: it renders InstallScopeReportV1 reports
// (built-in synthetic presets, or a JSON file produced by the CLI).
// It does not re-implement resolution and cannot analyze a new command
// in the browser — the resolver reads the local filesystem, which a
// static page cannot do. Editing the command text updates the command
// node shown in the diagram; to analyze a new command, run
// `installscope analyze` in the CLI and import the JSON report. If the
// edited command exactly matches a preset, the matching preset is
// offered and can be applied, switching command + layout together.
//
// All user input and report content is rendered as React text (escaped
// by default). No remote fonts or scripts, no network calls.

import { useRef, useState, type ReactElement } from "react";
import type { ShellDialect } from "../domain/types.js";
import { DirectoryTree } from "./DirectoryTree.js";
import { EffectsCards } from "./EffectsCards.js";
import { LandingDiagram } from "./LandingDiagram.js";
import { ReasonsChain } from "./ReasonsChain.js";
import { parseImportedReport } from "./importReport.js";
import { PRESETS, getPreset, presetForCommand } from "./presets.js";
import { targetKindLabel } from "./LandingDiagram.js";

const DIALECTS: ShellDialect[] = ["posix-simple", "powershell-simple", "argv"];

export function App(): ReactElement {
  const [presetId, setPresetId] = useState<string>("pnpm-add-member");
  const [importedLabel, setImportedLabel] = useState<string | null>(null);
  const preset = getPreset(presetId) ?? PRESETS[0];
  const [report, setReport] = useState(preset.report);
  const [cwd, setCwd] = useState(preset.cwd);
  const [command, setCommand] = useState(preset.command);
  const [dialect, setDialect] = useState<ShellDialect>(preset.shellDialect);
  const [managerVersion, setManagerVersion] = useState(preset.managerVersion);
  const [importError, setImportError] = useState<string | null>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const applyPreset = (id: string): void => {
    const next = getPreset(id);
    if (next === undefined) return;
    setPresetId(id);
    setImportedLabel(null);
    setImportError(null);
    setImportFileName(null);
    setReport(next.report);
    setCwd(next.cwd);
    setCommand(next.command);
    setDialect(next.shellDialect);
    setManagerVersion(next.managerVersion);
  };

  const matchingPreset = presetForCommand(command);

  const onImportFile = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    const text = await file.text();
    const parsed = parseImportedReport(text);
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    setImportError(null);
    setImportFileName(file.name);
    setImportedLabel(`Imported report: ${file.name}`);
    setReport(parsed.report);
    setCwd(parsed.report.cwd);
    setCommand(command);
    setDialect("posix-simple");
    setManagerVersion(
      `analyzer ${parsed.report.analyzerVersion} (from report)`,
    );
  };

  const determinate = report.verdict === "DETERMINATE";

  return (
    <main className="app">
      <header className="app-header">
        <h1>InstallScope</h1>
        <p className="app-subtitle">
          Where would this install command land — before you run it. Read-only
          analysis: nothing is installed, no network calls are made.
        </p>
        <p
          className={
            determinate
              ? "status-label status-label--determinate verdict"
              : "status-label status-label--unknown verdict"
          }
          role="status"
          aria-live="polite"
        >
          {determinate
            ? `✓ Verdict: DETERMINATE — ${targetKindLabel(report.targetKind)}`
            : "? Verdict: UNKNOWN — no determinate install target"}
        </p>
      </header>

      <section aria-labelledby="input-heading" className="panel input-bar">
        <h2 id="input-heading">Command input</h2>
        <div className="input-grid">
          <label htmlFor="input-cwd">
            Current directory (cwd)
            <input
              id="input-cwd"
              type="text"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label htmlFor="input-command">
            Command
            <input
              id="input-command"
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label htmlFor="input-dialect">
            Shell dialect
            <select
              id="input-dialect"
              value={dialect}
              onChange={(e) => setDialect(e.target.value as ShellDialect)}
            >
              {DIALECTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <p className="version-source">
            Manager version source: {managerVersion}
          </p>
        </div>
        <p className="panel-hint">
          This static view renders a report; it does not analyze a new
          command in the browser. To analyze a different command, run{" "}
          <code>installscope analyze --format json</code> in the CLI and
          import the report below.
        </p>
        {matchingPreset !== undefined &&
          matchingPreset.id !== presetId &&
          importedLabel === null && (
            <p className="preset-match">
              This command matches the preset “{matchingPreset.label}”.{" "}
              <button type="button" onClick={() => applyPreset(matchingPreset.id)}>
                Apply preset (switch command + layout)
              </button>
            </p>
          )}
      </section>

      <section aria-labelledby="presets-heading" className="panel presets">
        <h2 id="presets-heading">Synthetic presets</h2>
        <div
          className="preset-buttons"
          role="group"
          aria-label="Synthetic presets"
        >
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={
                p.id === presetId && importedLabel === null
                  ? "preset-button preset-button--active"
                  : "preset-button"
              }
              aria-pressed={p.id === presetId && importedLabel === null}
              onClick={() => applyPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p className="panel-hint">
          {importedLabel !== null
            ? importedLabel
            : preset.description}
        </p>
      </section>

      <div className="layout">
        <LandingDiagram report={report} commandText={command} />
        <DirectoryTree report={report} />
        <EffectsCards effects={report.fileEffects} targetPath={report.targetPath} />
        <ReasonsChain report={report} />
      </div>

      <section aria-labelledby="import-heading" className="panel import">
        <h2 id="import-heading">Import a JSON report</h2>
        <p className="panel-hint">
          Load a report file produced by the CLI (
          <code>installscope analyze --format json --out report.json</code>
          ). The file is validated against installscope.report/v1 before it
          is rendered; invalid files are rejected, never rendered.
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          aria-label="Choose a JSON report file"
          onChange={onImportFile}
        />
        {importFileName !== null && (
          <p className="import-ok">Loaded: {importFileName}</p>
        )}
        {importError !== null && (
          <p className="import-error" role="alert">
            Import failed: {importError}
          </p>
        )}
      </section>

      <footer className="app-footer">
        <p>
          InstallScope {report.analyzerVersion} · Scope explainer, not a
          safety scan or an execution guarantee. Reports never contain
          credentials, tokens, or environment snapshots.
        </p>
      </footer>
    </main>
  );
}
