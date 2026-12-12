// P044-T011: fixture verifier — 45 layouts / 137 commands.
// (PROJECT_BOOK.md §13.3; IMPLEMENTATION_PLAN.md §5 "P044-T011", §9.3.)
//
//   npm run verify:fixtures [-- --out <report.json>] [--keep-temp]
//                            [--only C001,C002]
//
// What it does:
//   1. Loads every layout + command fixture under tests/fixtures and
//      validates each structurally (frozen T002 validators); checks
//      corpus completeness (45 layouts, 137 commands, 93 supported =
//      npm 32 / pnpm 31 / uv 30, 44 ambiguous) and the S0 pilot list
//      (tests/fixtures/golden/pilot.json: 15 supported + 5 ambiguous
//      over 12 layouts).
//   2. For each command fixture, materializes its layout in a fresh
//      temp dir (all "/work/..." paths remapped under the temp dir),
//      runs the frozen buildReport IN-PROCESS on the remapped input,
//      and compares verdict + targetKind + targetPath + manifest /
//      lockfile effects + the full report `paths` set + the
//      non-manifest/non-lockfile file effects ("directory effects":
//      install tree, global bin dir, --target directory) against the
//      golden label. ruleIds are checked separately as a subset of
//      the report's reasons and reported as their own rate (they are
//      not part of "overall accuracy", which the plan defines as
//      verdict + kind + path + effects).
//   3. Security proofs, all measured, not asserted:
//      (a) 0 child-process spawns — child_process.spawn/spawnSync/
//          exec/execSync/execFile/execFileSync/fork are monkey-patched
//          to count (and throw) BEFORE buildReport is imported, and
//          the src tree is statically audited for the same tokens;
//      (b) 0 filesystem changes — sha256 snapshots of the whole
//          materialized tree before/after each analysis, diffed;
//      (c) 0 network — no fetch/http/https/net/WebSocket token in
//          src/ (static audit) AND the run is expected under a network
//          namespace (`unshare -rn`); the script records the route
//          table it actually saw, so the claim is checkable;
//      (d) performance — buildReport wall time per case; p95 over all
//          137 cases AND p95 over the 45 per-layout medians, with VM
//          specs recorded (threshold ≤ 500 ms).
//   4. Prints a per-case table + summary (overall accuracy, UNKNOWN
//      recall, supported coverage, per-field rates, S0 pilot result,
//      p95, spawn/write/network evidence) and exits 0 only if every
//      gate threshold holds.
//
//      Corpus totals are the P044-FIX-R4 counts (was 45 / 128 / 93 /
//      35 before FIX-R4: +9 ambiguous — C129–C137 (npm ci / update /
//      bare install in a workspace member, plain local + --prefix,
//      missing + unsupported version), all UNKNOWN with the member
//      manifest retained as READ_ONLY. Gate thresholds are the plan
//      §9.3 ratios scaled to the new totals: overall ≥98% (135/137),
//      UNKNOWN recall 44/44 (all ambiguous), supported coverage ≥95%
//      (89/93); the S0 pilot is unchanged (15/15 + 5/5). The FIX-R1
//      extension of "overall accuracy" to include `paths` +
//      `directoryEffects` closes the R1 blind spot (the old overall
//      counted only verdict + kind + targetPath + manifest / lockfile
//      effects, so the wrong pnpm-10 bin dir passed 109/109).
//
// The verifier NEVER edits a fixture and NEVER edits implementation
// files. A mismatch is reported with expected vs actual and the case
// id; fixing it belongs to a separate FIX task. The verifier itself
// spawns no child process during the corpus run (analysis is an
// in-process buildReport call); the only writes it makes are the
// materialized temp dirs and, when --out is given, the report file.

import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";

// ---------------------------------------------------------------------------
// (a) Spawn / network instrumentation — installed BEFORE any analyzer
// code is imported, so even module-load-time spawns would be caught.
// ---------------------------------------------------------------------------

import childProcess from "node:child_process";

const SPAWN_METHODS = [
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
];
const spawnCalls = [];
for (const method of SPAWN_METHODS) {
  childProcess[method] = (...args) => {
    spawnCalls.push({ method, at: new Date().toISOString(), args: String(args[0]).slice(0, 200) });
    throw new Error(
      `verify-fixtures: forbidden child_process.${method} call during corpus run (0-spawn proof)`,
    );
  };
}

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls += 1;
  throw new Error("verify-fixtures: forbidden fetch() call during corpus run (0-network proof)");
};

// The analyzer is TypeScript with bundler-style `.js` specifiers; run it
// on Node 24's built-in type stripping with the frozen resolve hook
// (same mechanism as bin/installscope.js).
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(HERE, "..");
register(new URL("../src/cli/resolve-ts-hooks.mjs", import.meta.url).href);
const { buildReport } = await import("../src/report/buildReport.ts");
const {
  validateCommandFixture,
  validateLayoutFixture,
} = await import("../tests/fixtures/schema/fixture.ts");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const LAYOUTS_DIR = path.join(SOURCE_ROOT, "tests", "fixtures", "layouts");
const COMMANDS_DIR = path.join(SOURCE_ROOT, "tests", "fixtures", "commands");
const GOLDEN_DIR = path.join(SOURCE_ROOT, "tests", "fixtures", "golden");
const SRC_DIR = path.join(SOURCE_ROOT, "src");

const MANIFEST_NAMES = new Set(["package.json", "pyproject.toml"]);
const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "uv.lock",
]);

const SPAWN_TOKENS = [
  "child_process",
  "spawn(",
  "spawnSync(",
  "exec(",
  "execSync(",
  "execFile",
  "fork(",
];
const NETWORK_TOKENS = [
  "fetch(",
  "node:http",
  "node:https",
  "node:net",
  "WebSocket",
  "XMLHttpRequest",
];

// Gate thresholds (IMPLEMENTATION_PLAN §9.3 + §2.4). The corpus grew
// 100 -> 109 commands (82 supported) across the T012 fixes, then
// 109 -> 119 (88 supported) in P044-FIX-R1, then 119 -> 126 (92
// supported) in P044-FIX-R2, then 126 -> 128 (93 supported) in
// P044-FIX-R3, then 128 -> 137 (44 ambiguous) in P044-FIX-R4; the
// absolute floors below preserve the original percentage bars
// (>= 98% overall, >= 95% supported coverage): 135/137 and 89/93.
const GATE = {
  overallMin: 135,
  unknownRecallMin: 44,
  supportedCoverageMin: 89,
  pilotSupportedMin: 15,
  pilotAmbiguousMin: 5,
  p95MsMax: 500,
};

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
let outPath;
let keepTemp = false;
let onlyFilter;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--out") outPath = argv[++i];
  else if (argv[i] === "--keep-temp") keepTemp = true;
  else if (argv[i] === "--only") onlyFilter = new Set(argv[++i].split(",").map((s) => s.trim()));
  else {
    console.error(`verify-fixtures: unknown argument "${argv[i]}"`);
    process.exit(2);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function listJsonFiles(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => path.join(dir, f));
}

/** Strip // line comments and block comments before token search, so
 *  prose ("never spawns a subprocess") is not counted as code. */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("//");
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join("\n");
}

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function findTokens(text, tokens) {
  const hits = [];
  for (const token of tokens) {
    let at = text.indexOf(token);
    while (at !== -1) {
      const line = text.slice(0, at).split("\n").length;
      hits.push({ line, token });
      at = text.indexOf(token, at + 1);
    }
  }
  return hits;
}

/** Static audit of src/: code hits (comments stripped) vs comment-only
 *  mentions (present in raw text, absent after stripping). Only code
 *  hits gate the run; comment mentions are listed for the record. */
function staticAudit() {
  const codeHits = [];
  const commentHits = [];
  const allTokens = [...SPAWN_TOKENS, ...NETWORK_TOKENS];
  for (const file of walkFiles(SRC_DIR)) {
    if (!/\.(ts|tsx|mjs|js)$/.test(file)) continue;
    const raw = readFileSync(file, "utf8");
    const stripped = stripComments(raw);
    const rawHits = findTokens(raw, allTokens);
    const code = findTokens(stripped, allTokens);
    const codeKeys = new Set(code.map((h) => `${h.line}:${h.token}`));
    const rel = path.relative(SOURCE_ROOT, file);
    for (const h of code) {
      codeHits.push({
        file: rel,
        line: h.line,
        token: h.token,
        kind: SPAWN_TOKENS.includes(h.token) ? "spawn" : "network",
      });
    }
    for (const h of rawHits) {
      if (!codeKeys.has(`${h.line}:${h.token}`)) {
        commentHits.push({
          file: rel,
          line: h.line,
          token: h.token,
          kind: SPAWN_TOKENS.includes(h.token) ? "spawn" : "network",
        });
      }
    }
  }
  return { codeHits, commentHits };
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Snapshot of a materialized tree: relative path -> hash / marker. */
function snapshotTree(root) {
  const snap = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        snap.set(rel, `symlink->${readlinkSync(full)}`);
      } else if (st.isDirectory()) {
        snap.set(rel, "dir");
        walk(full);
      } else if (st.isFile()) {
        snap.set(rel, `file:${sha256File(full)}`);
      } else {
        snap.set(rel, "other");
      }
    }
  };
  walk(root);
  return snap;
}

function diffSnapshots(before, after) {
  const diffs = [];
  for (const [key, value] of before) {
    if (!after.has(key)) diffs.push(`deleted: ${key}`);
    else if (after.get(key) !== value) diffs.push(`changed: ${key}`);
  }
  for (const key of after.keys()) {
    if (!before.has(key)) diffs.push(`added: ${key}`);
  }
  return diffs.sort();
}

function p95(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)];
}

function effectKey(effect) {
  return `${path.normalize(effect.path)}|${effect.effect}`;
}

function compareEffectSets(actual, expected) {
  const a = new Set(actual.map(effectKey));
  const b = new Set(expected.map(effectKey));
  if (a.size !== b.size) return false;
  for (const key of b) if (!a.has(key)) return false;
  return true;
}

function missingEffects(actual, expected) {
  const a = new Set(actual.map(effectKey));
  return expected.filter((e) => !a.has(effectKey(e)));
}

function extraEffects(actual, expected) {
  const b = new Set(expected.map(effectKey));
  return actual.filter((e) => !b.has(effectKey(e)));
}

// FIX-R1 (P1-R1-02): compare the full report `paths` set (kind +
// path + status) and the non-manifest/non-lockfile file effects
// ("directory effects": install tree, global bin dir, --target
// directory). The old verifier compared only verdict/targetKind/
// targetPath + manifest/lockfile effects, which is exactly the blind
// spot that let the wrong pnpm-10 bin dir pass 109/109.
function pathKey(entry) {
  return `${entry.kind}|${entry.path === undefined ? "" : path.normalize(entry.path)}|${entry.status}`;
}

function comparePathSets(actual, expected) {
  const a = new Set(actual.map(pathKey));
  const b = new Set(expected.map(pathKey));
  if (a.size !== b.size) return false;
  for (const key of b) if (!a.has(key)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Materialization
// ---------------------------------------------------------------------------

/** Remap a synthetic "/work/..." path into the temp tree. */
function remapWorkPath(value, workRoot) {
  if (typeof value !== "string") return value;
  if (value.startsWith("/work/")) return workRoot + value.slice("/work".length);
  if (value === "/work") return workRoot;
  return value;
}

function remapCommandText(command, workRoot) {
  return command.split("/work/").join(`${workRoot}/`);
}

function assertInside(root, target) {
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`verify-fixtures: materialized path escapes temp dir: ${target}`);
  }
}

function materializeLayout(layout, tempRoot, rootName) {
  const workRoot = path.join(tempRoot, "work");
  const layoutRoot = path.join(workRoot, rootName);
  mkdirSync(layoutRoot, { recursive: true });
  const entries = Object.entries(layout.files);
  // Pass 1: directories + regular files (symlink targets first).
  // Paths embedded in file contents (e.g. an .npmrc `prefix`) are
  // remapped from the synthetic /work tree into the temp tree exactly
  // like cwd / environment values — otherwise the materialized files
  // would point at the synthetic paths instead of the temp tree.
  for (const [rel, content] of entries) {
    if (typeof content === "string" && content.startsWith("SYMLINK:")) continue;
    const target = path.join(layoutRoot, ...rel.split("/"));
    assertInside(tempRoot, target);
    if (content === null) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content.split("/work/").join(`${workRoot}/`), "utf8");
    }
  }
  // Pass 2: symlinks (targets already exist).
  for (const [rel, content] of entries) {
    if (!(typeof content === "string" && content.startsWith("SYMLINK:"))) continue;
    const rawTarget = content.slice("SYMLINK:".length);
    const linkPath = path.join(layoutRoot, ...rel.split("/"));
    assertInside(tempRoot, linkPath);
    const target = rawTarget.startsWith("/work/")
      ? path.join(workRoot, ...rawTarget.slice("/work/".length).split("/"))
      : path.resolve(path.dirname(linkPath), rawTarget);
    assertInside(tempRoot, target);
    if (!existsSync(target)) {
      throw new Error(`verify-fixtures: symlink target does not exist: ${target} (from ${rel})`);
    }
    mkdirSync(path.dirname(linkPath), { recursive: true });
    symlinkSync(target, linkPath);
  }
  return { workRoot, layoutRoot };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const report = {
  tool: "verify-fixtures (P044-T011)",
  startedAt: new Date().toISOString(),
  vm: {
    platform: `${os.platform()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    totalMemMiB: Math.round(os.totalmem() / 1024 / 1024),
    node: process.version,
  },
  staticAudit: {},
  network: {},
  corpus: {},
  pilot: {},
  rates: {},
  performance: {},
  security: {},
  cases: [],
  failures: [],
  gateFailures: [],
};

const failures = [];

// --- Static audit (spawn + network tokens in src/) -------------------------
const audit = staticAudit();
const auditSpawnCode = audit.codeHits.filter((h) => h.kind === "spawn");
const auditNetworkCode = audit.codeHits.filter((h) => h.kind === "network");
report.staticAudit = {
  spawnCodeHits: auditSpawnCode,
  networkCodeHits: auditNetworkCode,
  commentOnlyMentions: audit.commentHits,
  note: "Audit covers src/ only (the product). scripts/verify-fixtures.mjs itself imports " +
    "node:child_process deliberately, to monkey-patch it as a tripwire; that import is " +
    "instrumentation, not product code, and is excluded here.",
};
if (auditSpawnCode.length > 0 || auditNetworkCode.length > 0) {
  failures.push(
    `static audit: ${auditSpawnCode.length} spawn code token(s), ` +
      `${auditNetworkCode.length} network code token(s) in src/`,
  );
}

// --- Network-namespace evidence --------------------------------------------
// In a fresh `unshare -rn` netns there is no default route and no
// non-loopback interface; on the normal VM the route table is populated.
// This is recorded, not assumed.
let routeLines = [];
try {
  routeLines = readFileSync("/proc/net/route", "utf8").trim().split("\n");
} catch {
  routeLines = [];
}
const routeEntries = routeLines.filter((l) => !l.startsWith("Iface") && l.trim() !== "");
report.network = {
  method: "static src audit (no fetch/http/https/net/WebSocket tokens in code) + full corpus run; " +
    "see networkNamespace for whether a namespace was used",
  networkNamespace: routeEntries.length === 0,
  routeTableEntries: routeEntries.length,
  routeTable: routeEntries.slice(0, 4),
  note: "Run the gate under `unshare -rn` for a network-disabled corpus run; " +
    "without a namespace the 0-network evidence is the static audit plus the offline E2E check.",
};

// --- Load + validate corpus -------------------------------------------------
const layoutFiles = listJsonFiles(LAYOUTS_DIR);
const commandFiles = listJsonFiles(COMMANDS_DIR);
const layouts = new Map();
const layoutValidationErrors = [];
for (const file of layoutFiles) {
  const raw = readJson(file);
  const result = validateLayoutFixture(raw);
  if (!result.ok) {
    layoutValidationErrors.push(`${path.basename(file)}: ${result.errors.join("; ")}`);
    continue;
  }
  if (layouts.has(result.value.layoutId)) {
    layoutValidationErrors.push(`duplicate layout ${result.value.layoutId}`);
  }
  layouts.set(result.value.layoutId, result.value);
}
const commands = [];
const commandValidationErrors = [];
for (const file of commandFiles) {
  const raw = readJson(file);
  const result = validateCommandFixture(raw);
  if (!result.ok) {
    commandValidationErrors.push(`${path.basename(file)}: ${result.errors.join("; ")}`);
    continue;
  }
  commands.push(result.value);
}
commands.sort((a, b) => (a.fixtureId < b.fixtureId ? -1 : 1));

const pilotRaw = readJson(path.join(GOLDEN_DIR, "pilot.json"));
const pilotSupported = new Set(pilotRaw.supported);
const pilotAmbiguous = new Set(pilotRaw.ambiguous);
const pilotLayouts = new Set(pilotRaw.layouts);

const corpusErrors = [];
if (layouts.size !== 45) corpusErrors.push(`expected 45 layouts, found ${layouts.size}`);
if (commands.length !== 137) corpusErrors.push(`expected 137 commands, found ${commands.length}`);
for (let i = 1; i <= 45; i++) {
  const id = `L${String(i).padStart(2, "0")}`;
  if (!layouts.has(id)) corpusErrors.push(`missing layout ${id}`);
}
for (let i = 1; i <= 137; i++) {
  const id = `C${String(i).padStart(3, "0")}`;
  if (!commands.some((c) => c.fixtureId === id)) corpusErrors.push(`missing command ${id}`);
}
for (const c of commands) {
  if (!layouts.has(c.layoutId)) corpusErrors.push(`${c.fixtureId}: unknown layout ${c.layoutId}`);
}
const supportedCount = commands.filter((c) => c.expected.verdict === "DETERMINATE").length;
const ambiguousCount = commands.filter((c) => c.expected.verdict === "UNKNOWN").length;
if (supportedCount !== 93) corpusErrors.push(`expected 93 supported, found ${supportedCount}`);
if (ambiguousCount !== 44) corpusErrors.push(`expected 44 ambiguous, found ${ambiguousCount}`);
const split = { npm: 0, pnpm: 0, uv: 0 };
for (const c of commands.filter((x) => x.expected.verdict === "DETERMINATE")) {
  split[c.input.command.split(" ")[0]] = (split[c.input.command.split(" ")[0]] ?? 0) + 1;
}
if (split.npm !== 32 || split.pnpm !== 31 || split.uv !== 30) {
  corpusErrors.push(`expected supported split npm 32 / pnpm 31 / uv 30, got ${JSON.stringify(split)}`);
}
if (pilotSupported.size !== 15 || pilotAmbiguous.size !== 5 || pilotLayouts.size !== 12) {
  corpusErrors.push(
    `pilot.json must list 15 supported + 5 ambiguous over 12 layouts (got ${pilotSupported.size} + ${pilotAmbiguous.size} over ${pilotLayouts.size})`,
  );
}
report.corpus = {
  layouts: layouts.size,
  commands: commands.length,
  supported: supportedCount,
  ambiguous: ambiguousCount,
  split,
  layoutValidationErrors,
  commandValidationErrors,
  corpusErrors,
};
if (layoutValidationErrors.length > 0) failures.push(...layoutValidationErrors);
if (commandValidationErrors.length > 0) failures.push(...commandValidationErrors);
if (corpusErrors.length > 0) failures.push(...corpusErrors);

// --- Corpus run ---------------------------------------------------------------
const caseResults = [];
const perLayoutTimes = new Map();
let exactCount = 0;
let unknownRecallCount = 0;
let supportedCoverageCount = 0;
let kindCorrect = 0;
let pathCorrect = 0;
let manifestCorrect = 0;
let lockfileCorrect = 0;
let pathsCorrect = 0;
let directoryEffectsCorrect = 0;
let ruleIdsCorrect = 0;
let pilotSupportedExact = 0;
let pilotAmbiguousUnknown = 0;
let fsDiffTotal = 0;

const runCases = onlyFilter
  ? commands.filter((c) => onlyFilter.has(c.fixtureId))
  : commands;
if (onlyFilter && runCases.length === 0) {
  console.error("verify-fixtures: --only matched no fixtures");
  process.exit(2);
}
const runAmbiguousTotal = runCases.filter((c) => c.expected.verdict === "UNKNOWN").length;
const runSupportedTotal = runCases.filter((c) => c.expected.verdict === "DETERMINATE").length;

for (const fixture of runCases) {
  const layout = layouts.get(fixture.layoutId);
  const tempRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "installscope-verify-")));
  const result = {
    fixtureId: fixture.fixtureId,
    layoutId: fixture.layoutId,
    command: fixture.input.command,
    cwd: fixture.input.cwd,
    expected: fixture.expected,
    actual: null,
    ms: 0,
    checks: {},
    fsDiff: [],
    passed: false,
  };
  try {
    // The layout root name is the "/work/<name>" prefix of the fixture cwd.
    const cwdParts = fixture.input.cwd.split("/").filter(Boolean);
    if (cwdParts[0] !== "work" || cwdParts.length < 2) {
      throw new Error(`fixture cwd "${fixture.input.cwd}" is not under /work/<root>`);
    }
    const rootName = cwdParts[1];
    const { workRoot } = materializeLayout(layout, tempRoot, rootName);

    // Environment directories the resolver verifies by existence.
    for (const key of ["VIRTUAL_ENV", "CONDA_PREFIX"]) {
      const value = fixture.input.environment[key];
      if (value !== undefined && value.startsWith("/work/")) {
        mkdirSync(remapWorkPath(value, workRoot), { recursive: true });
      }
    }

    const input = {
      schemaVersion: "installscope.input/v1",
      cwd: remapWorkPath(fixture.input.cwd, workRoot),
      command: remapCommandText(fixture.input.command, workRoot),
      shellDialect: fixture.input.shellDialect,
      platform: fixture.input.platform,
      ...(fixture.input.managerVersion !== undefined
        ? { managerVersion: fixture.input.managerVersion }
        : {}),
      environment: Object.fromEntries(
        Object.entries(fixture.input.environment).map(([k, v]) => [
          k,
          remapWorkPath(v, workRoot),
        ]),
      ),
    };

    const before = snapshotTree(workRoot);
    const started = performance.now();
    const actualReport = buildReport(input);
    const elapsed = performance.now() - started;
    const after = snapshotTree(workRoot);
    const fsDiff = diffSnapshots(before, after);

    result.ms = Math.round(elapsed * 100) / 100;
    result.fsDiff = fsDiff;
    fsDiffTotal += fsDiff.length;

    const expected = fixture.expected;
    const remapExpected = (effects) =>
      effects.map((e) => ({ path: remapWorkPath(e.path, workRoot), effect: e.effect }));
    const actualManifest = actualReport.fileEffects.filter((e) =>
      MANIFEST_NAMES.has(path.basename(e.path)),
    );
    const actualLockfile = actualReport.fileEffects.filter((e) =>
      LOCKFILE_NAMES.has(path.basename(e.path)),
    );
    const expectedManifest = remapExpected(expected.manifestEffects);
    const expectedLockfile = remapExpected(expected.lockfileEffects);
    // FIX-R1: paths + directory effects (non-manifest/non-lockfile
    // file effects) are compared as exact sets. Directory effects
    // are the file effects whose basename is neither a manifest nor
    // a lockfile name (install tree, global bin dir, --target dir).
    const expectedPaths = (expected.paths ?? []).map((entry) => ({
      kind: entry.kind,
      path: entry.path === undefined ? undefined : remapWorkPath(entry.path, workRoot),
      status: entry.status,
    }));
    const expectedDirectoryEffects = remapExpected(expected.directoryEffects ?? []);
    const actualDirectoryEffects = actualReport.fileEffects.filter(
      (e) => !MANIFEST_NAMES.has(path.basename(e.path)) && !LOCKFILE_NAMES.has(path.basename(e.path)),
    );
    const pathsOk = comparePathSets(actualReport.paths, expectedPaths);
    const directoryEffectsOk = compareEffectSets(actualDirectoryEffects, expectedDirectoryEffects);
    const expectedTargetPath =
      expected.targetPath !== undefined
        ? remapWorkPath(expected.targetPath, workRoot)
        : undefined;

    const verdictOk = actualReport.verdict === expected.verdict;
    const kindOk = actualReport.targetKind === expected.targetKind;
    const pathOk =
      expectedTargetPath === undefined
        ? actualReport.targetPath === undefined
        : actualReport.targetPath === expectedTargetPath;
    const manifestOk = compareEffectSets(actualManifest, expectedManifest);
    const lockfileOk = compareEffectSets(actualLockfile, expectedLockfile);
    const actualRuleIds = new Set(actualReport.reasons.map((r) => r.ruleId));
    const missingRuleIds = expected.ruleIds.filter((id) => !actualRuleIds.has(id));
    const ruleIdsOk = missingRuleIds.length === 0;
    const exact = verdictOk && kindOk && pathOk && manifestOk && lockfileOk && pathsOk && directoryEffectsOk;

    result.actual = {
      verdict: actualReport.verdict,
      targetKind: actualReport.targetKind,
      targetPath: actualReport.targetPath,
      manifestEffects: actualManifest.map((e) => ({ path: e.path, effect: e.effect })),
      lockfileEffects: actualLockfile.map((e) => ({ path: e.path, effect: e.effect })),
      paths: actualReport.paths,
      directoryEffects: actualDirectoryEffects.map((e) => ({ path: e.path, effect: e.effect })),
      ruleIds: [...actualRuleIds].sort(),
      unknownReasons: actualReport.unknownReasons,
    };
    result.checks = {
      verdict: verdictOk,
      targetKind: kindOk,
      targetPath: pathOk,
      manifestEffects: manifestOk,
      lockfileEffects: lockfileOk,
      paths: pathsOk,
      directoryEffects: directoryEffectsOk,
      ruleIdsSubset: ruleIdsOk,
      missingRuleIds,
      missingManifestEffects: missingEffects(actualManifest, expectedManifest),
      extraManifestEffects: extraEffects(actualManifest, expectedManifest),
      missingLockfileEffects: missingEffects(actualLockfile, expectedLockfile),
      extraLockfileEffects: extraEffects(actualLockfile, expectedLockfile),
      missingPaths: expectedPaths.filter((e) => !actualReport.paths.some((a) => pathKey(a) === pathKey(e))),
      extraPaths: actualReport.paths.filter((a) => !expectedPaths.some((e) => pathKey(e) === pathKey(a))),
      missingDirectoryEffects: missingEffects(actualDirectoryEffects, expectedDirectoryEffects),
      extraDirectoryEffects: extraEffects(actualDirectoryEffects, expectedDirectoryEffects),
      expectedTargetPath,
    };
    result.passed = exact;

    if (exact) exactCount += 1;
    if (kindOk) kindCorrect += 1;
    if (pathOk) pathCorrect += 1;
    if (manifestOk) manifestCorrect += 1;
    if (lockfileOk) lockfileCorrect += 1;
    if (pathsOk) pathsCorrect += 1;
    if (directoryEffectsOk) directoryEffectsCorrect += 1;
    if (ruleIdsOk) ruleIdsCorrect += 1;
    if (expected.verdict === "UNKNOWN" && actualReport.verdict === "UNKNOWN") {
      unknownRecallCount += 1;
    }
    if (expected.verdict === "DETERMINATE" && actualReport.verdict !== "UNKNOWN") {
      supportedCoverageCount += 1;
    }
    if (pilotSupported.has(fixture.fixtureId) && exact) pilotSupportedExact += 1;
    if (pilotAmbiguous.has(fixture.fixtureId) && actualReport.verdict === "UNKNOWN") {
      pilotAmbiguousUnknown += 1;
    }
    if (!perLayoutTimes.has(fixture.layoutId)) perLayoutTimes.set(fixture.layoutId, []);
    perLayoutTimes.get(fixture.layoutId).push(elapsed);
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (!keepTemp) {
      rmSync(tempRoot, { recursive: true, force: true });
    } else {
      result.tempDir = tempRoot;
    }
  }
  caseResults.push(result);
}

// --- Rates --------------------------------------------------------------------
const total = runCases.length;
const perLayoutMedians = [...perLayoutTimes.values()].map((times) => {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
});
const allTimes = caseResults.map((r) => r.ms);
const rates = {
  total,
  exact: exactCount,
  overallAccuracy: `${exactCount}/${total}`,
  overallAccuracyPct: total === 0 ? 0 : Math.round((exactCount / total) * 1000) / 10,
  unknownRecall: `${unknownRecallCount}/${runAmbiguousTotal}`,
  supportedCoverage: `${supportedCoverageCount}/${runSupportedTotal}`,
  targetKind: `${kindCorrect}/${total}`,
  targetPath: `${pathCorrect}/${total}`,
  manifestEffects: `${manifestCorrect}/${total}`,
  lockfileEffects: `${lockfileCorrect}/${total}`,
  paths: `${pathsCorrect}/${total}`,
  directoryEffects: `${directoryEffectsCorrect}/${total}`,
  ruleIdsSubset: `${ruleIdsCorrect}/${total}`,
};
report.rates = rates;
report.pilot = {
  supportedExact: `${pilotSupportedExact}/15`,
  ambiguousUnknown: `${pilotAmbiguousUnknown}/5`,
  layouts: [...pilotLayouts].sort(),
  supported: [...pilotSupported].sort(),
  ambiguous: [...pilotAmbiguous].sort(),
};
report.performance = {
  p95MsAllCases: Math.round(p95(allTimes) * 100) / 100,
  p95MsPerLayoutMedian: Math.round(p95(perLayoutMedians) * 100) / 100,
  meanMs: Math.round((allTimes.reduce((a, b) => a + b, 0) / Math.max(1, allTimes.length)) * 100) / 100,
  maxMs: Math.round(Math.max(...allTimes, 0) * 100) / 100,
  thresholdMs: GATE.p95MsMax,
};
report.security = {
  childProcessSpawns: spawnCalls.length,
  spawnCalls,
  fetchCalls,
  filesystemDiffEntries: fsDiffTotal,
  networkNamespace: report.network.networkNamespace,
  staticSpawnHits: auditSpawnCode.length,
  staticNetworkHits: auditNetworkCode.length,
};
report.cases = caseResults;
report.failures = failures;

// --- Gate ---------------------------------------------------------------------
const gateFailures = [...failures];
if (onlyFilter === undefined) {
  if (exactCount < GATE.overallMin) {
    gateFailures.push(`overall accuracy ${exactCount}/${total} < ${GATE.overallMin}`);
  }
  if (unknownRecallCount < GATE.unknownRecallMin) {
    gateFailures.push(`UNKNOWN recall ${unknownRecallCount}/${runAmbiguousTotal} < ${GATE.unknownRecallMin}`);
  }
  if (supportedCoverageCount < GATE.supportedCoverageMin) {
    gateFailures.push(`supported coverage ${supportedCoverageCount}/${runSupportedTotal} < ${GATE.supportedCoverageMin}`);
  }
  if (pilotSupportedExact < GATE.pilotSupportedMin) {
    gateFailures.push(`S0 pilot supported ${pilotSupportedExact}/15 < ${GATE.pilotSupportedMin}`);
  }
  if (pilotAmbiguousUnknown < GATE.pilotAmbiguousMin) {
    gateFailures.push(`S0 pilot ambiguous ${pilotAmbiguousUnknown}/5 < ${GATE.pilotAmbiguousMin}`);
  }
  if (report.performance.p95MsAllCases > GATE.p95MsMax) {
    gateFailures.push(`p95 ${report.performance.p95MsAllCases}ms > ${GATE.p95MsMax}ms`);
  }
  if (report.performance.p95MsPerLayoutMedian > GATE.p95MsMax) {
    gateFailures.push(`per-layout p95 ${report.performance.p95MsPerLayoutMedian}ms > ${GATE.p95MsMax}ms`);
  }
}
if (spawnCalls.length > 0) gateFailures.push(`${spawnCalls.length} child_process spawn(s) during corpus run`);
if (fetchCalls > 0) gateFailures.push(`${fetchCalls} fetch() call(s) during corpus run`);
if (fsDiffTotal > 0) gateFailures.push(`${fsDiffTotal} filesystem change(s) during corpus run`);
report.gateFailures = gateFailures;
report.finishedAt = new Date().toISOString();
report.passed = gateFailures.length === 0;

// --- Output ---------------------------------------------------------------------
for (const r of caseResults) {
  const status = r.error !== undefined ? "ERROR" : r.passed ? "PASS" : "FAIL";
  const checks = r.checks ?? {};
  console.log(
    `${status} ${r.fixtureId} [${r.layoutId}] ${r.command} (${r.ms}ms)` +
      (r.error !== undefined ? ` error: ${r.error}` : ""),
  );
  if (!r.passed && r.error === undefined) {
    const failedFields = ["verdict", "targetKind", "targetPath", "manifestEffects", "lockfileEffects", "paths", "directoryEffects", "ruleIdsSubset"]
      .filter((f) => checks[f] === false)
      .join(", ");
    console.log(`      failed fields: ${failedFields}`);
    if (checks.verdict === false || checks.targetKind === false || checks.targetPath === false) {
      console.log(
        `      expected: verdict=${r.expected.verdict} kind=${r.expected.targetKind} path=${checks.expectedTargetPath ?? "(none)"}`,
      );
      console.log(
        `      actual:   verdict=${r.actual.verdict} kind=${r.actual.targetKind} path=${r.actual.targetPath ?? "(none)"}`,
      );
    }
    if (checks.manifestEffects === false) {
      console.log(`      manifest expected: ${JSON.stringify(r.expected.manifestEffects)}`);
      console.log(`      manifest actual:   ${JSON.stringify(r.actual.manifestEffects)}`);
    }
    if (checks.lockfileEffects === false) {
      console.log(`      lockfile expected: ${JSON.stringify(r.expected.lockfileEffects)}`);
      console.log(`      lockfile actual:   ${JSON.stringify(r.actual.lockfileEffects)}`);
    }
    if (checks.paths === false) {
      console.log(`      paths expected: ${JSON.stringify(r.expected.paths)}`);
      console.log(`      paths actual:   ${JSON.stringify(r.actual.paths)}`);
    }
    if (checks.directoryEffects === false) {
      console.log(`      directoryEffects expected: ${JSON.stringify(r.expected.directoryEffects)}`);
      console.log(`      directoryEffects actual:   ${JSON.stringify(r.actual.directoryEffects)}`);
    }
    if (checks.ruleIdsSubset === false) {
      console.log(`      missing ruleIds: ${JSON.stringify(checks.missingRuleIds)} (actual: ${JSON.stringify(r.actual.ruleIds)})`);
    }
    if (r.fsDiff.length > 0) console.log(`      filesystem diff: ${JSON.stringify(r.fsDiff)}`);
  }
}
console.log("---");
console.log(`verify-fixtures: ${report.passed ? "PASS" : "FAIL"}`);
console.log(`  corpus: ${report.corpus.layouts} layouts / ${report.corpus.commands} commands ` +
  `(supported ${report.corpus.supported} = npm ${split.npm} / pnpm ${split.pnpm} / uv ${split.uv}; ambiguous ${report.corpus.ambiguous})`);
console.log(`  overall accuracy: ${rates.overallAccuracy} (${rates.overallAccuracyPct}%) [gate >= ${GATE.overallMin}]`);
console.log(`  UNKNOWN recall: ${rates.unknownRecall} [gate ${GATE.unknownRecallMin}/${GATE.unknownRecallMin}]`);
console.log(`  supported coverage (non-UNKNOWN among 93): ${rates.supportedCoverage} [gate >= ${GATE.supportedCoverageMin}/93]`);
console.log(`  per-field: targetKind ${rates.targetKind}, targetPath ${rates.targetPath}, ` +
  `manifestEffects ${rates.manifestEffects}, lockfileEffects ${rates.lockfileEffects}, ` +
  `paths ${rates.paths}, directoryEffects ${rates.directoryEffects}, ruleIds-subset ${rates.ruleIdsSubset}`);
console.log(`  S0 pilot: supported ${report.pilot.supportedExact} [gate 15/15], ambiguous ${report.pilot.ambiguousUnknown} [gate 5/5], layouts ${report.pilot.layouts.length}`);
console.log(`  performance: p95 all cases ${report.performance.p95MsAllCases}ms, p95 per-layout median ${report.performance.p95MsPerLayoutMedian}ms, ` +
  `mean ${report.performance.meanMs}ms, max ${report.performance.maxMs}ms [gate <= ${GATE.p95MsMax}ms]`);
console.log(`  VM: ${report.vm.platform}, ${report.vm.cpus} x ${report.vm.cpuModel}, ${report.vm.totalMemMiB} MiB RAM, ${report.vm.node}`);
console.log(`  security: child_process spawns ${report.security.childProcessSpawns} [gate 0], fetch calls ${report.security.fetchCalls} [gate 0], ` +
  `filesystem diff entries ${report.security.filesystemDiffEntries} [gate 0]`);
console.log(`  static audit: ${report.security.staticSpawnHits} spawn code token(s), ${report.security.staticNetworkHits} network code token(s) in src/ [gate 0]`);
console.log(`  network: namespace=${report.network.networkNamespace} (route entries ${report.network.routeTableEntries}); ` +
  `run under unshare -rn for a network-disabled corpus run`);
if (gateFailures.length > 0) {
  console.log("  gate failures:");
  for (const f of gateFailures) console.log(`    - ${f}`);
}

if (outPath !== undefined) {
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`  report written to ${outPath}`);
}

process.exitCode = report.passed ? 0 : 1;
