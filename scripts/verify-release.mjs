// P044-T013 / P044-FIX-R1: freeze-package release verifier.
//
// Validates a frozen release package directory — the `04_source/`
// directory that holds SOURCE_MANIFEST.csv, SHA256SUMS.txt, and
// source-release.zip — against itself. Strict by design: a missing
// manifest, a missing SHA256SUMS file, or a missing zip is a FAIL,
// never a SKIP (a SKIP that still returns PASS was the P043 R2
// fail-open finding, and the same trap is closed here by
// construction: there is no lenient mode at all).
//
//   node scripts/verify-release.mjs [--dir <release-dir>]
//
// Default --dir is the release package that contains this source
// tree (../../ from scripts/). Exit 0 only if every check passes.
//
// P044-FIX-R2 (P3-R2-01): the default only works when the script is
// run from inside the frozen source tree. From an independently
// extracted copy of source-release.zip the default resolves to the
// PARENT of the extracted tree — which holds no manifest — so the
// run FAILs on the missing records. That is correct behaviour (a
// missing record is FAIL, never SKIP), but the failure used to say
// only "missing required record" with no hint. The call that works
// from an extract is:
//
//   node <extracted>/scripts/verify-release.mjs --dir <release-dir>
//
// where <release-dir> is the release package directory that holds
// SOURCE_MANIFEST.csv, SHA256SUMS.txt and source-release.zip (the
// freeze package's `04_source/` directory). The zip itself contains
// no manifest, so no smarter default can find the records from an
// extract — the failure message below now says so explicitly.
// See 08_release/HOW_TO_REPRODUCE.md for the full procedure.
//
// Checks:
//   1. Required records exist: SOURCE_MANIFEST.csv, SHA256SUMS.txt,
//      source-release.zip. (The `source/` subdirectory is the live
//      working tree — it holds node_modules/, dist/ and
//      test-results/, which the freeze deliberately excludes — so it
//      is NOT walked; the manifest describes the zip, and the zip is
//      what is verified.)
//   2. SHA256SUMS.txt verifies: every `<sha256>  <name>` line hashes
//      the file it names (covers the zip and the manifest itself).
//   3. SOURCE_MANIFEST.csv rows verify against the zip contents:
//      every listed file is extracted from the zip (central
//      directory + local headers + inflate, pure Node, no
//      dependency) and must match the listed byte size and SHA-256.
//   4. No extra or missing files: the zip's file list must equal the
//      manifest's file list exactly (same names, same count;
//      directory entries are ignored).
//   5. The manifest has no duplicate paths and no empty rows.
//
// The script never spawns a subprocess, never touches the network,
// and never writes. It reads only the directory it is asked to
// validate.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = path.resolve(HERE, "..", "..");

const argv = process.argv.slice(2);
let releaseDir = DEFAULT_DIR;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--dir") {
    releaseDir = path.resolve(argv[++i] ?? "");
  } else {
    console.error(`verify-release: unknown argument "${argv[i]}"`);
    process.exit(2);
  }
}

const failures = [];
const notes = [];

function fail(message) {
  failures.push(message);
}

function sha256Bytes(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256File(file) {
  return sha256Bytes(readFileSync(file));
}

/** Split text into lines, tolerating CRLF (the manifest generator
 *  writes CRLF line endings). */
function splitLines(text) {
  return text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** Parse a zip's central directory (pure Node, no dependency).
 *  Returns entries [{name, method, compressedSize, size,
 *  localHeaderOffset}] for files only (directory entries excluded). */
function zipCentralDirectory(zipPath) {
  const buf = readFileSync(zipPath);
  const EOCD_SIG = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      // A real EOCD ends exactly at the buffer end (comment length
      // field must account for the remaining bytes); anything else is
      // a coincidental signature inside file data.
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd === -1) throw new Error("no end-of-central-directory record found");
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < totalEntries; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`bad central directory signature at offset ${p}`);
    }
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localHeaderOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (!name.endsWith("/")) {
      entries.push({ name, method, compressedSize, size, localHeaderOffset });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, buf };
}

/** Extract one entry's raw bytes from the zip buffer, using its
 *  central-directory record + local header. Supports STORED (0) and
 *  DEFLATE (8) only; anything else fails loudly. */
function zipExtract(buf, entry) {
  const p = entry.localHeaderOffset;
  if (buf.readUInt32LE(p) !== 0x04034b50) {
    throw new Error(`bad local header signature for ${entry.name} at offset ${p}`);
  }
  const nameLen = buf.readUInt16LE(p + 26);
  const extraLen = buf.readUInt16LE(p + 28);
  const dataStart = p + 30 + nameLen + extraLen;
  const compressed = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method === 8) return inflateRawSync(compressed);
  throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`);
}

// --- 1. Required records -----------------------------------------------
const manifestPath = path.join(releaseDir, "SOURCE_MANIFEST.csv");
const sumsPath = path.join(releaseDir, "SHA256SUMS.txt");
const zipPath = path.join(releaseDir, "source-release.zip");

for (const [label, file] of [
  ["SOURCE_MANIFEST.csv", manifestPath],
  ["SHA256SUMS.txt", sumsPath],
  ["source-release.zip", zipPath],
]) {
  if (!existsSync(file)) fail(`missing required record: ${label} (${file})`);
}
if (failures.length > 0) {
  console.log("verify-release: FAIL");
  for (const f of failures) console.log(`  - ${f}`);
  // P044-FIX-R2 (P3-R2-01): say HOW to run this correctly. The
  // default --dir only resolves inside the frozen source tree; from
  // an independently extracted copy of source-release.zip the
  // records live in the release package directory (the freeze
  // package's 04_source/), not in the extract — and the zip itself
  // contains no manifest, so the default cannot find them there.
  console.log(
    "  verify-release: the release directory must hold SOURCE_MANIFEST.csv, SHA256SUMS.txt and source-release.zip. " +
      "From inside the frozen source tree the default --dir (../../ from scripts/) is right; " +
      "from an independently extracted copy run: node <extracted>/scripts/verify-release.mjs --dir <release-dir>",
  );
  process.exit(1);
}

// --- 2. SHA256SUMS.txt verifies ------------------------------------------
const sumsLines = splitLines(readFileSync(sumsPath, "utf8")).filter((l) => l !== "");
if (sumsLines.length === 0) fail("SHA256SUMS.txt is empty");
const sumsChecked = [];
for (const line of sumsLines) {
  const match = line.match(/^([0-9a-f]{64})\s+[ *]?(\S+)$/);
  if (match === null) {
    fail(`SHA256SUMS.txt: unparsable line: ${JSON.stringify(line)}`);
    continue;
  }
  const [, expectedHash, name] = match;
  const target = path.join(releaseDir, name);
  if (!existsSync(target)) {
    fail(`SHA256SUMS.txt: listed file missing: ${name}`);
    continue;
  }
  const actualHash = sha256File(target);
  if (actualHash !== expectedHash) {
    fail(`SHA256SUMS.txt: hash mismatch for ${name}: expected ${expectedHash}, got ${actualHash}`);
  } else {
    sumsChecked.push(name);
  }
}
notes.push(`SHA256SUMS.txt: ${sumsChecked.length}/${sumsLines.length} entries verified`);

// --- 3. SOURCE_MANIFEST.csv rows verify against the zip -------------------
const manifestLines = splitLines(readFileSync(manifestPath, "utf8")).filter((l) => l !== "");
if (manifestLines[0] !== "path,bytes,sha256") {
  fail(`SOURCE_MANIFEST.csv: first line must be "path,bytes,sha256" (got ${JSON.stringify(manifestLines[0])})`);
}
const manifestRows = [];
const seenPaths = new Set();
for (const line of manifestLines.slice(1)) {
  const match = line.match(/^(.+),(\d+),([0-9a-f]{64})$/);
  if (match === null) {
    fail(`SOURCE_MANIFEST.csv: unparsable row: ${JSON.stringify(line)}`);
    continue;
  }
  const [, relPath, bytes, hash] = match;
  if (seenPaths.has(relPath)) fail(`SOURCE_MANIFEST.csv: duplicate path: ${relPath}`);
  seenPaths.add(relPath);
  manifestRows.push({ relPath, bytes: Number(bytes), hash });
}

let zipEntries = [];
let zipBuf = null;
try {
  ({ entries: zipEntries, buf: zipBuf } = zipCentralDirectory(zipPath));
} catch (error) {
  fail(`source-release.zip: cannot parse central directory: ${error instanceof Error ? error.message : String(error)}`);
}
const zipByName = new Map(zipEntries.map((e) => [e.name, e]));
let manifestChecked = 0;
for (const row of manifestRows) {
  const entry = zipByName.get(row.relPath);
  if (entry === undefined) {
    fail(`SOURCE_MANIFEST.csv: listed file absent from source-release.zip: ${row.relPath}`);
    continue;
  }
  let content;
  try {
    content = zipExtract(zipBuf, entry);
  } catch (error) {
    fail(`source-release.zip: cannot extract ${row.relPath}: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  if (content.length !== row.bytes) {
    fail(`SOURCE_MANIFEST.csv: byte size mismatch for ${row.relPath}: expected ${row.bytes}, got ${content.length}`);
    continue;
  }
  const actualHash = sha256Bytes(content);
  if (actualHash !== row.hash) {
    fail(`SOURCE_MANIFEST.csv: hash mismatch for ${row.relPath}: expected ${row.hash}, got ${actualHash}`);
    continue;
  }
  manifestChecked += 1;
}
notes.push(`SOURCE_MANIFEST.csv: ${manifestChecked}/${manifestRows.length} rows verified against source-release.zip`);

// --- 4. Zip file list equals manifest file list ---------------------------
const manifestNames = [...seenPaths].sort();
const zipNames = zipEntries.map((e) => e.name).sort();
if (zipNames.length !== manifestNames.length) {
  fail(`source-release.zip: ${zipNames.length} files in zip vs ${manifestNames.length} in manifest`);
} else {
  const missing = manifestNames.filter((n) => !zipByName.has(n));
  const extra = zipNames.filter((n) => !seenPaths.has(n));
  if (missing.length > 0) fail(`source-release.zip: ${missing.length} manifest file(s) absent from zip: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ", …" : ""}`);
  if (extra.length > 0) fail(`source-release.zip: ${extra.length} file(s) in zip not in manifest: ${extra.slice(0, 10).join(", ")}${extra.length > 10 ? ", …" : ""}`);
}
notes.push(`source-release.zip: ${zipNames.length} files, matches manifest: ${failures.length === 0}`);

// --- Report ------------------------------------------------------------------
if (failures.length > 0) {
  console.log("verify-release: FAIL");
  for (const n of notes) console.log(`  ${n}`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log("verify-release: PASS");
for (const n of notes) console.log(`  ${n}`);
console.log(`  release dir: ${releaseDir}`);
process.exit(0);
