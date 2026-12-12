// P044-T011: independent oracle corpus generator (45 layouts / 137 commands).
//
// This script is the ORACLE RECORD for the T011 verification corpus. It
// encodes golden truth derived by reasoning FROM THE FROZEN SPEC
// (PROJECT_BOOK.md §6, §10; IMPLEMENTATION_PLAN.md §9.1–9.3) — never by
// running the implementation and copying its output. Run it to
// (re)generate tests/fixtures/layouts/L01–L45 and
// tests/fixtures/commands/C001–C137:
//
//   node tests/fixtures/golden/generate-corpus.mjs
//
// Derivation rules applied to every golden label (see GOLDEN_INDEX.md
// for the full per-case reasoning):
//  - verdict/targetKind/targetPath from PROJECT_BOOK §6 per-manager
//    semantics and §10.2–10.3 discovery rules;
//  - manifest/lockfile effects from §10.4 (WILL_WRITE / MAY_WRITE /
//    READ_ONLY / DELETE_RECREATE / UNKNOWN). Only manifest files
//    (package.json, pyproject.toml) and lockfiles (package-lock.json,
//    npm-shrinkwrap.json, pnpm-lock.yaml, uv.lock) are labelled in
//    the manifest/lockfile effect sets; install-tree / bin-dir /
//    environment-directory / --target-directory writes are labelled
//    separately in the golden `directoryEffects` set, derived by
//    deriveDirectoryEffects() from the command + expected label
//    (FIX-R1: the R1 blind spot — the old generator excluded them
//    entirely, so a wrong global bin dir passed the oracle).
//  - `paths` is derived by derivePaths() from the layout + command +
//    expected label and lists every path the report is expected to
//    carry (DETERMINATE paths) plus the pathless UNKNOWN entries an
//    UNKNOWN report is expected to carry (FIX-R1).
//  - UNKNOWN verdicts list manifest/lockfile effects ONLY for files
//    the layout proves to exist, with effect UNKNOWN (§10.4: the fate
//    of a known file cannot be proven when the target is undetermined).
//    A layout that proves no manifest/lockfile exists lists none.
//    FIX-R3 (GPT R3 P2-R3-01) exception: an UNKNOWN verdict may carry
//    a DETERMINATE WILL_WRITE manifest effect when the write does not
//    depend on the undetermined fact. A plain `npm install <pkg>` in a
//    proven package always writes that package's package.json — the
//    missing/unsupported npm version only gates where the TREE is
//    hoisted, not whether the manifest is written — so C124/C126/C128
//    retain the member manifest WILL_WRITE. The exception does NOT
//    apply to --workspace-flag UNKNOWNs (C125: the flag itself is what
//    the version gates, so no manifest write is determined) or to
//    global UNKNOWNs (no manifest is written at all).
//    FIX-R4 (GPT R4 P1-R4-01) refinement: the retained effect is
//    decided by the COMMAND, not defaulted to WILL_WRITE. Only a
//    package-naming install writes the manifest; `npm ci`,
//    `npm update`, and a bare `npm install` only READ it, so their
//    UNKNOWN reports retain the member manifest READ_ONLY
//    (C129–C137). The retained path still enters `paths` as a
//    DETERMINATE manifest entry in both cases.
//  - ruleIds are resolver rule identifiers from the frozen T005–T007
//    registry (see src/resolver/*Resolver.ts). The verifier checks
//    them as a SUBSET of the report's reasons (extra reasons are fine).
//  - Layout file entries: string = file content, null = directory
//    marker. Content "SYMLINK:<target>" is a VERIFIER-ONLY convention
//    (not part of the T002 format): the verifier creates a symlink
//    instead of a file, because the JSON format cannot express one.
//    Targets are layout-relative, except "/work/..." absolute targets
//    (remapped to the materialized temp tree like every other path).
//    A file key may start with "../" to place a directory OUTSIDE the
//    layout root but inside the materialized /work tree (used by L39
//    for the symlink-escape target).
//  - All paths in fixtures are synthetic "/work/..." paths. The
//    verifier remaps the "/work" prefix to a fresh temp dir per case,
//    so no fixture ever touches a real repository.
//
// Corrections to the six T002 example fixtures (made by the oracle
// BEFORE the first verifier run, on spec grounds — see GOLDEN_INDEX.md
// §"Corrections to T002 examples"; the verifier was never run against
// the uncorrected values):
//  - C001 ruleIds: "pnpm.workspace-member-add" does not exist in the
//    frozen rule registry; replaced with the real emitted IDs
//    ["pnpm.workspace-member", "pnpm.shared-lockfile",
//     "pnpm.add-member-manifest"].
//  - C002 ruleIds: "npm.global-install" does not exist; replaced with
//    ["npm.global-prefix-env", "npm.global-target"].
//  - C006 ruleIds: "pnpm.python-integration-unsupported" does not
//    exist; replaced with ["pnpm.python-integration"]. Effects:
//    the layout proves a package.json exists, so §10.4 requires a
//    manifest UNKNOWN effect (the T002 [] claimed "no effect", which
//    is not provable under an UNKNOWN verdict); lockfile stays [] (no
//    pnpm-lock.yaml exists in L37).
//  - C003, C004, C005 are reproduced unchanged.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(HERE, "..", "..", "..");
const LAYOUTS_DIR = path.join(SOURCE_ROOT, "tests", "fixtures", "layouts");
const COMMANDS_DIR = path.join(SOURCE_ROOT, "tests", "fixtures", "commands");

// Stable key order (alphabetical, matching the T002 examples).
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys(value[k])]),
    );
  }
  return value;
}

function writeJson(dir, name, value) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, name),
    JSON.stringify(sortKeys(value), null, 2) + "\n",
    "utf8",
  );
}

const pkg = (name, extra = {}) =>
  JSON.stringify({ name, version: "0.1.0", ...extra }, null, 2) + "\n";
const pyproject = (name, extra = "") =>
  `[project]\nname = "${name}"\nversion = "0.1.0"\nrequires-python = ">=3.12"\ndependencies = []\n${extra}`;

// ---------------------------------------------------------------------------
// Layouts (45). root = synthetic directory name under /work.
// ---------------------------------------------------------------------------

/** @type {Array<{id: string, root: string, description: string, files: Record<string, string | null>}>} */
const LAYOUTS = [
  {
    id: "L01",
    root: "pkg-a",
    description: "single npm package at root, package-lock.json present",
    files: {
      "package.json": pkg("pkg-a"),
      "package-lock.json":
        JSON.stringify({ name: "pkg-a", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      node_modules: null,
    },
  },
  {
    id: "L02",
    root: "pkg-b",
    description: "single npm package, deep cwd src/deep/nested, no lockfile",
    files: {
      "package.json": pkg("pkg-b"),
      "src/deep/nested": null,
    },
  },
  {
    id: "L03",
    root: "pkg-c",
    description: "single npm package with npm-shrinkwrap.json instead of package-lock.json",
    files: {
      "package.json": pkg("pkg-c"),
      "npm-shrinkwrap.json":
        JSON.stringify({ name: "pkg-c", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      node_modules: null,
    },
  },
  {
    id: "L04",
    root: "pkg-d",
    description: "single npm package, no lockfile on disk",
    files: { "package.json": pkg("pkg-d") },
  },
  {
    id: "L05",
    root: "pkg-e",
    description: "single npm package with unparseable package.json",
    files: { "package.json": "{ not valid json\n" },
  },
  {
    id: "L06",
    root: "pkg-f",
    description: "single npm package with .npmrc stating a global prefix",
    files: {
      "package.json": pkg("pkg-f"),
      ".npmrc": "prefix=/work/npm-global-f\n",
    },
  },
  {
    id: "L07",
    root: "empty",
    description: "directory with no package manifest anywhere on the chain",
    files: { "README.md": "synthetic empty directory (no package manifest)\n" },
  },
  {
    id: "L08",
    root: "pkg-h",
    description: "single npm package containing a nested independent package (no workspaces field)",
    files: {
      "package.json": pkg("pkg-h"),
      "packages/inner/package.json": pkg("@pkg-h/inner"),
    },
  },
  {
    id: "L09",
    root: "ws-npm",
    description: "npm workspace: root + packages/api + packages/web, package-lock.json at root",
    files: {
      "package.json": pkg("ws-npm", { private: true, workspaces: ["packages/*"] }),
      "package-lock.json":
        JSON.stringify({ name: "ws-npm", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      node_modules: null,
      "packages/api/package.json": pkg("@ws-npm/api"),
      "packages/api/src": null,
      "packages/web/package.json": pkg("@ws-npm/web"),
    },
  },
  {
    id: "L10",
    root: "ws-npm2",
    description: "npm workspace with apps/* + packages/* members (name and path selection)",
    files: {
      "package.json": pkg("ws-npm2", { private: true, workspaces: ["apps/*", "packages/*"] }),
      "package-lock.json":
        JSON.stringify({ name: "ws-npm2", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      "apps/web/package.json": pkg("@ws/web"),
      "packages/api/package.json": pkg("@ws/api"),
      "packages/cli/package.json": pkg("@ws/cli"),
    },
  },
  {
    id: "L11",
    root: "ws-npm3",
    description: "npm workspace with a package outside the workspace globs (tools/helper)",
    files: {
      "package.json": pkg("ws-npm3", { private: true, workspaces: ["packages/*"] }),
      "package-lock.json":
        JSON.stringify({ name: "ws-npm3", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      "packages/api/package.json": pkg("@ws-npm3/api"),
      "tools/helper/package.json": pkg("@ws-npm3/helper"),
    },
  },
  {
    id: "L12",
    root: "ws-npm4",
    description: "npm workspace with an unsupported brace-expansion glob (packages/{api,web})",
    files: {
      "package.json": pkg("ws-npm4", { private: true, workspaces: ["packages/{api,web}"] }),
      "packages/api/package.json": pkg("@ws-npm4/api"),
      "packages/web/package.json": pkg("@ws-npm4/web"),
    },
  },
  {
    id: "L13",
    root: "ws-mixed",
    description:
      "conflicting declarations: package.json#workspaces [packages/*] vs pnpm-workspace.yaml [apps/*]",
    files: {
      "package.json": pkg("ws-mixed", { private: true, workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "package-lock.json":
        JSON.stringify({ name: "ws-mixed", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      "packages/api/package.json": pkg("@ws-mixed/api"),
      "apps/web/package.json": pkg("@ws-mixed/web"),
    },
  },
  {
    id: "L14",
    root: "ws-npm5",
    description: "npm workspace with no lockfile on disk (npm ci must fail closed)",
    files: {
      "package.json": pkg("ws-npm5", { private: true, workspaces: ["packages/*"] }),
      "packages/api/package.json": pkg("@ws-npm5/api"),
    },
  },
  {
    id: "L15",
    root: "ws-npm6",
    description: "npm workspace for --prefix member selection",
    files: {
      "package.json": pkg("ws-npm6", { private: true, workspaces: ["packages/*"] }),
      "package-lock.json":
        JSON.stringify({ name: "ws-npm6", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      "packages/api/package.json": pkg("@ws-npm6/api"),
      "packages/web/package.json": pkg("@ws-npm6/web"),
    },
  },
  {
    id: "L16",
    root: "ws-npm7",
    description: "npm workspace with two members sharing one name (ambiguous --workspace)",
    files: {
      "package.json": pkg("ws-npm7", { private: true, workspaces: ["packages/*"] }),
      "package-lock.json":
        JSON.stringify({ name: "ws-npm7", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      "packages/a/package.json": pkg("shared"),
      "packages/b/package.json": pkg("shared"),
    },
  },
  {
    id: "L17",
    root: "repo",
    description:
      "pnpm JS workspace: root + apps/web + packages/api, shared pnpm-lock.yaml (PROJECT_BOOK.md §12.1 synthetic layout)",
    files: {
      "package.json":
        '{\n  "name": "repo",\n  "private": true,\n  "packageManager": "pnpm@10.0.0"\n}\n',
      "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n  - "packages/*"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      node_modules: null,
      "apps/web/package.json": pkg("@repo/web"),
      "packages/api/package.json": pkg("@repo/api"),
    },
  },
  {
    id: "L18",
    root: "ws-pnpm2",
    description: "pnpm workspace with no packages key (root-only workspace)",
    files: {
      "package.json": pkg("ws-pnpm2", { private: true }),
      "pnpm-workspace.yaml": "sharedWorkspaceLockfile: true\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      node_modules: null,
    },
  },
  {
    id: "L19",
    root: "ws-pnpm3",
    description: "pnpm workspace with sharedWorkspaceLockfile: false (out of MVP scope)",
    files: {
      "package.json": pkg("ws-pnpm3", { private: true }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\nsharedWorkspaceLockfile: false\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-pnpm3/api"),
    },
  },
  {
    id: "L20",
    root: "ws-pnpm4",
    description: "pnpm workspace with a package outside the member globs (other/standalone)",
    files: {
      "package.json": pkg("ws-pnpm4", { private: true }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/api/package.json": pkg("@ws-pnpm4/api"),
      "other/standalone/package.json": pkg("standalone"),
    },
  },
  {
    id: "L21",
    root: "pkg-pnpm",
    description: "standalone pnpm package (no pnpm-workspace.yaml; pnpm ignores package.json#workspaces)",
    files: {
      "package.json": pkg("pkg-pnpm"),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      node_modules: null,
    },
  },
  {
    id: "L22",
    root: "ws-pnpm5",
    description: "pnpm workspace with no lockfile on disk (lockfile path is predicted)",
    files: {
      "package.json": pkg("ws-pnpm5", { private: true }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/api/package.json": pkg("@ws-pnpm5/api"),
    },
  },
  {
    id: "L23",
    root: "ws-pnpm6",
    description: "pnpm workspace for PNPM_HOME global installs",
    files: {
      "package.json": pkg("ws-pnpm6", { private: true, packageManager: "pnpm@10.0.0" }),
      "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n  - "packages/*"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      node_modules: null,
      "apps/web/package.json": pkg("@ws-pnpm6/web"),
      "packages/api/package.json": pkg("@ws-pnpm6/api"),
    },
  },
  {
    id: "L24",
    root: "ws-pnpm7",
    description: "pnpm workspace for HOME/XDG-derived global installs",
    files: {
      "package.json": pkg("ws-pnpm7", { private: true, packageManager: "pnpm@10.0.0" }),
      "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n  - "packages/*"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      node_modules: null,
      "apps/web/package.json": pkg("@ws-pnpm7/web"),
      "packages/api/package.json": pkg("@ws-pnpm7/api"),
    },
  },
  {
    id: "L25",
    root: "pyproj",
    description: "uv Python project with default .venv project environment",
    files: {
      ".venv": null,
      "pyproject.toml": pyproject("pyproj"),
      "uv.lock": "",
    },
  },
  {
    id: "L26",
    root: "pyproj2",
    description: "uv Python project for UV_PROJECT_ENVIRONMENT override",
    files: {
      "pyproject.toml": pyproject("pyproj2"),
      "uv.lock": "",
    },
  },
  {
    id: "L27",
    root: "pyproj3",
    description: "uv Python project with no .venv (VIRTUAL_ENV cases)",
    files: {
      "pyproject.toml": pyproject("pyproj3"),
      "uv.lock": "",
    },
  },
  {
    id: "L28",
    root: "uvws",
    description: "uv workspace: root project + [tool.uv.workspace] members packages/*",
    files: {
      "pyproject.toml":
        pyproject("uvws") +
        '[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      "uv.lock": "",
      ".venv": null,
      "packages/api/pyproject.toml": pyproject("api"),
      "packages/lib/pyproject.toml": pyproject("lib"),
    },
  },
  {
    id: "L29",
    root: "pyproj4",
    description: "uv Python project with a verifiable venv for --python (pyvenv.cfg marker)",
    files: {
      "pyproject.toml": pyproject("pyproj4"),
      "uv.lock": "",
      "venvs/py312/pyvenv.cfg": "home = /usr/bin\n",
      "venvs/py312/bin/python": "",
    },
  },
  {
    id: "L30",
    root: "pyproj5",
    description: "uv Python project with no .venv and no environment variables set",
    files: {
      "pyproject.toml": pyproject("pyproj5"),
      "uv.lock": "",
    },
  },
  {
    id: "L31",
    root: "uvempty",
    description: "directory with only a .venv (no pyproject.toml): pip has a target, add has none",
    files: { ".venv": null },
  },
  {
    id: "L32",
    root: "uvws2",
    description: "uv workspace root whose [tool.uv.workspace] has no members list",
    files: {
      "pyproject.toml": "[tool.uv.workspace]\n",
      "members/a/pyproject.toml": pyproject("a"),
      "uv.lock": "",
    },
  },
  {
    id: "L33",
    root: "pyproj",
    description: "uv Python project for explicit UV_TOOL_DIR / UV_TOOL_BIN_DIR tool installs",
    files: {
      "pyproject.toml": pyproject("pyproj"),
      "uv.lock": "",
    },
  },
  {
    id: "L34",
    root: "toolhome",
    description: "uv Python project for HOME-default tool installs",
    files: {
      "pyproject.toml": pyproject("toolhome"),
      "uv.lock": "",
    },
  },
  {
    id: "L35",
    root: "toolhome2",
    description: "uv Python project for XDG_DATA_HOME tool installs",
    files: {
      "pyproject.toml": pyproject("toolhome2"),
      "uv.lock": "",
    },
  },
  {
    id: "L36",
    root: "toolhome3",
    description: "uv Python project for tool installs with no derivable tool directories",
    files: {
      "pyproject.toml": pyproject("toolhome3"),
      "uv.lock": "",
    },
  },
  {
    id: "L37",
    root: "py-pnpm",
    description:
      "pnpm workspace with Python project integration enabled — MVP unsupported, must resolve UNKNOWN (PROJECT_BOOK.md §5.2)",
    files: {
      "package.json": '{\n  "name": "py-pnpm",\n  "private": true\n}\n',
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "pyproject.toml": '[project]\nname = "py-pnpm"\nversion = "0.1.0"\n',
    },
  },
  {
    id: "L38",
    root: "mixed",
    description:
      "mixed repo: npm + pnpm workspace (packages/api) plus a Python project outside the JS members (tools/py)",
    files: {
      "package.json": pkg("mixed", { private: true, workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "package-lock.json":
        JSON.stringify({ name: "mixed", lockfileVersion: 3, packages: {} }, null, 2) + "\n",
      node_modules: null,
      "packages/api/package.json": pkg("@mixed/api"),
      "tools/py/pyproject.toml": pyproject("pytools"),
      "tools/py/uv.lock": "",
    },
  },
  {
    id: "L39",
    root: "ws-sym",
    description:
      "pnpm/npm workspace with a symlinked member marker (packages/link/package.json) and a member directory symlink escaping the workspace root (packages/escape -> /work/outside-pkg)",
    files: {
      "package.json": pkg("ws-sym", { private: true, workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-sym/api"),
      "packages/link/package.json": "SYMLINK:../../package.json",
      "packages/escape": "SYMLINK:../../outside-pkg",
      "../outside-pkg/package.json": pkg("outside-pkg"),
    },
  },
  {
    id: "L40",
    root: "ws-compete",
    description:
      "nested workspaces: root declares packages/** (npm + pnpm) and packages/sub declares libs/* — a package under packages/sub/libs/* matches both roots",
    files: {
      "package.json": pkg("ws-compete", { private: true, workspaces: ["packages/**"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/**"\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/sub/package.json": pkg("@ws-compete/sub", { private: true, workspaces: ["libs/*"] }),
      "packages/sub/pnpm-workspace.yaml": 'packages:\n  - "libs/*"\n',
      "packages/sub/libs/x/package.json": pkg("@ws-compete/x"),
    },
  },
  {
    id: "L41",
    root: "ws-pnpm-vsd",
    description:
      "pnpm workspace with virtual-store-dir: .custom-store (non-default install layout → UNKNOWN, PROJECT_BOOK.md §6.2; P044-T012 review P1-1)",
    files: {
      "package.json": pkg("ws-pnpm-vsd", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nvirtual-store-dir: .custom-store\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-pnpm-vsd/api"),
    },
  },
  {
    id: "L42",
    root: "ws-pnpm-nl",
    description:
      "pnpm workspace with node-linker: hoisted (flat node_modules, no .pnpm virtual store → UNKNOWN, PROJECT_BOOK.md §6.2; P044-T012 review P1-1)",
    files: {
      "package.json": pkg("ws-pnpm-nl", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nnode-linker: hoisted\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-pnpm-nl/api"),
    },
  },
  {
    id: "L43",
    root: "ws-pnpm-md",
    description:
      "pnpm workspace with modules-dir: libs/modules (non-default install layout → UNKNOWN, PROJECT_BOOK.md §6.2; P044-T012 review P1-1)",
    files: {
      "package.json": pkg("ws-pnpm-md", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nmodules-dir: libs/modules\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-pnpm-md/api"),
    },
  },
  {
    id: "L44",
    root: "ws-pnpm-def",
    description:
      "pnpm workspace with the layout keys set to exactly their pnpm defaults (virtual-store-dir node_modules/.pnpm, node-linker isolated, modules-dir node_modules) — stays DETERMINATE (P044-T012 review P1-1)",
    files: {
      "package.json": pkg("ws-pnpm-def", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nvirtual-store-dir: node_modules/.pnpm\nnode-linker: isolated\nmodules-dir: node_modules\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-pnpm-def/api"),
    },
  },
  {
    id: "L45",
    root: "ws-pnpm-unk",
    description:
      "pnpm workspace with an unrecognized key in pnpm-workspace.yaml (unknown-layout-key) — could affect the install layout, so UNKNOWN (PROJECT_BOOK.md §6.4; P044-T012 review P1-1)",
    files: {
      "package.json": pkg("ws-pnpm-unk", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nunknown-layout-key: true\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": pkg("@ws-pnpm-unk/api"),
    },
  },
];

for (const layout of LAYOUTS) {
  // Keep the three T002 example filenames exactly (L17/L25/L37); the
  // generator reproduces their contents, so re-running it is a no-op
  // for them.
  const fileName =
    layout.id === "L17"
      ? "L17-pnpm-workspace.json"
      : layout.id === "L25"
        ? "L25-uv-project.json"
        : layout.id === "L37"
          ? "L37-pnpm-python-integration.json"
          : `${layout.id}-${slug(layout.description)}.json`;
  writeJson(LAYOUTS_DIR, fileName, {
    schemaVersion: "installscope.fixture-layout/v1",
    layoutId: layout.id,
    description: layout.description,
    files: layout.files,
  });
}

function slug(description) {
  return description
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

// ---------------------------------------------------------------------------
// Command fixtures (119). C001–C006 reproduce the T002 examples (with the
// corrections documented at the top of this file); C007–C100 are new;
// C101 was added by P044-T012 FIX-R02 (uv sync from a workspace member);
// C102–C109 were added by P044-T012 FIX-R01 (P1-1 pnpm layout keys,
// P2-3 L32/L36 coverage; the pnpm virtual-store-dir case was C101 in
// R01 and was renumbered C109 on merge because R02 already owned C101).
// C110–C119 were added by P044-FIX-R1 (GPT final review R1, P1-R1-01
// relative UV_PROJECT_ENVIRONMENT + P1-R1-02 version profiles).
// ---------------------------------------------------------------------------

const M = (path, effect) => ({ path, effect });
const DET = "DETERMINATE";
const UNK = "UNKNOWN";

/**
 * One golden command fixture.
 * pilot: true marks the S0 pilot subset (IMPLEMENTATION_PLAN §2.4 /
 * PROJECT_BOOK §13.2): 15 supported + 5 ambiguous, 12 layouts. The flag
 * lives ONLY in this generator — never in the fixture JSON itself (the
 * frozen validator forbids extra keys there). The pilot list is written
 * to tests/fixtures/golden/pilot.json.
 */
function cmd(fixtureId, slugText, layoutId, cwd, command, expected, opts = {}) {
  return {
    fixtureId,
    slug: slugText,
    layoutId,
    cwd,
    command,
    expected,
    env: opts.env ?? {},
    version: opts.version,
    dialect: opts.dialect ?? "posix-simple",
    pilot: opts.pilot ?? false,
  };
}

// ---------------------------------------------------------------------------
// Paths + directory-effects derivation (P044-FIX-R1, GPT final review
// R1, P1-R1-02).
//
// The golden label also carries the report's `paths` and the
// non-manifest/non-lockfile file effects ("directoryEffects": the
// install tree, the global bin dir, a --target directory). These are
// derived here from the LAYOUT JSON + the frozen spec (PROJECT_BOOK
// §6, §10.2–10.4) + the frozen resolver rule registry — never by
// running the implementation and copying its output. The derivation
// re-implements the layout facts discovery needs (nearest marker
// ancestors, workspace membership, env-var defaults) from the layout
// files, so a resolver that reported the right targetKind/targetPath
// but the wrong bin dir (the R1 P1-R1-02 failure) now fails the
// oracle: C051 pins the pnpm-10 bin dir, C114/C115 pin the pnpm-11
// bin dir, and the verifier compares both exactly.
//
// Derivation rules (see GOLDEN_INDEX.md for the per-case reasoning):
//  - DETERMINATE npm local/workspace: paths [target, install-tree,
//    manifest, lockfile, package-root]; the install tree effect is
//    DELETE_RECREATE for `ci`, WILL_WRITE for `update` and for an
//    install naming packages, MAY_WRITE for a bare install.
//  - DETERMINATE npm global: paths [target, install-tree, bin-dir,
//    global-prefix]; effects [tree WILL_WRITE, bin MAY_WRITE].
//    Prefix/bin/tree are derived from the fixture environment
//    (NPM_CONFIG_PREFIX) and cross-checked against targetPath.
//  - DETERMINATE pnpm local: paths [workspace-root?, package-root,
//    install-tree, lockfile, manifest]; the install tree effect is
//    READ_ONLY for --lockfile-only, else WILL_WRITE. The workspace
//    root is the nearest pnpm-workspace.yaml ancestor and is omitted
//    for --ignore-workspace (the workspace is ignored there).
//  - DETERMINATE pnpm global: paths [workspace-root?, package-root?,
//    global-package-dir, global-package-instance?, global-bin-dir];
//    effects [global WILL_WRITE, bin MAY_WRITE]. The bin dir AND the
//    package store root branch on the pnpm major version (11+ →
//    PNPM_HOME/bin and global/v11; 9/10 → PNPM_HOME itself and
//    global/5; pnpm 11.0 release notes + pnpm "Global
//    packages" docs) — derived from PNPM_HOME / XDG_DATA_HOME /
//    HOME in the fixture environment. For pnpm 11+ the per-install
//    {hash} instance inside v11 cannot be determined, so it is
//    listed as an UNKNOWN path entry (FIX-R2).
//  - DETERMINATE uv project: paths [project-root?, workspace-root?,
//    project-environment, manifest, lockfile]; no directory effects
//    (the environment directory itself carries no file effect).
//    `uv add --no-sync` (PROJECT_METADATA) lists [project-root?,
//    workspace-root?, manifest, lockfile] — no project-environment.
//    `uv lock` (LOCKFILE) lists [project-root?, workspace-root?,
//    lockfile].
//  - DETERMINATE uv pip: paths [pip-environment]; no directory
//    effects. `uv pip install --target` (PIP_TARGET_DIR) lists
//    [pip-target] with a WILL_WRITE effect on the target directory.
//  - DETERMINATE uv tool: paths [tool-dir, tool-bin-dir,
//    tool-environment?]; the tool environment is omitted for
//    `tool upgrade --all` (no single tool). Tool dirs come from
//    UV_TOOL_DIR / UV_TOOL_BIN_DIR or the platform defaults
//    ($XDG_DATA_HOME/uv/tools or $HOME/.local/share/uv/tools;
//    $HOME/.local/bin). No directory effects.
//  - UNKNOWN: paths are the resolver's known facts only (see
//    deriveUnknownPaths): npm [workspace-root?, package-root?,
//    target]; pnpm [workspace-root?, package-root?, install-target];
//    uv varies by the failing branch (see below); parse-level
//    UNKNOWNs (compound shell / unknown flag) carry only
//    [install-target]. UNKNOWN reports carry no directory effects:
//    the fate of a directory cannot be proven when the target is
//    undetermined (the one apparent exception, the old C073, was a
//    salvage artifact of the pre-FIX-R1 schema bug and is now a
//    DETERMINATE PIP_TARGET_DIR case).
// ---------------------------------------------------------------------------

/** Layout facts re-derived from the layout JSON (oracle-side). */
function layoutIndex(layout) {
  const pkgJsonDirs = new Set();
  const pkgNames = new Map();
  const npmWsDirs = new Set();
  const pnpmWsDirs = new Set();
  const pyproject = new Map();
  const npmrcPrefix = new Map();
  for (const [rel, content] of Object.entries(layout.files)) {
    if (typeof content !== "string") continue;
    const slash = rel.lastIndexOf("/");
    const dir = slash === -1 ? "" : rel.slice(0, slash);
    const base = slash === -1 ? rel : rel.slice(slash + 1);
    if (base === ".npmrc") {
      const match = content.match(/^prefix=(.+)$/m);
      if (match) npmrcPrefix.set(dir, match[1].trim());
    }
    if (base === "package.json") {
      // A package.json that is a SYMLINK: entry resolves to the real
      // file: discovery reads through the symlink, so the package
      // root is the directory of the RESOLVED package.json (L39:
      // packages/link/package.json -> ../../package.json, so the
      // package root is the workspace root, not packages/link).
      let markerDir = dir;
      let markerContent = content;
      if (content.startsWith("SYMLINK:")) {
        const resolved = resolveLayoutPath(dir, content.slice("SYMLINK:".length));
        const resolvedContent = layout.files[resolved];
        if (typeof resolvedContent !== "string" || resolvedContent.startsWith("SYMLINK:")) {
          throw new Error(`generate-corpus: layout ${layout.id}: symlinked package.json ${rel} does not resolve to a readable package.json`);
        }
        const resolvedSlash = resolved.lastIndexOf("/");
        markerDir = resolvedSlash === -1 ? "" : resolved.slice(0, resolvedSlash);
        markerContent = resolvedContent;
      }
      // Only a PARSEABLE package.json counts as a marker: discovery
      // requires a valid package.json (L05's "{ not valid json"
      // yields no package root at all, and the install is UNKNOWN).
      try {
        const parsed = JSON.parse(markerContent);
        pkgJsonDirs.add(markerDir);
        if (typeof parsed.name === "string") pkgNames.set(markerDir, parsed.name);
        if (parsed.workspaces !== undefined) npmWsDirs.add(markerDir);
      } catch {
        // Unparseable package.json: not a usable marker.
      }
    }
    if (base === "pnpm-workspace.yaml") pnpmWsDirs.add(dir);
    if (base === "pyproject.toml") pyproject.set(dir, content);
  }
  return { pkgJsonDirs, pkgNames, npmWsDirs, pnpmWsDirs, pyproject, npmrcPrefix };
}

/** Resolve a layout-relative path with ".." segments (used for
 *  SYMLINK: targets). Throws when the target escapes the layout
 *  root — no fixture needs that, and a silent wrong root would be
 *  worse than a loud failure. */
function resolveLayoutPath(dir, target) {
  const parts = [...(dir === "" ? [] : dir.split("/")), ...target.split("/")];
  const out = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) throw new Error(`generate-corpus: symlink target escapes the layout root: ${target}`);
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join("/");
}

function ancestorsOf(relDir) {
  const out = [];
  let cur = relDir;
  for (;;) {
    out.push(cur);
    if (cur === "") break;
    const i = cur.lastIndexOf("/");
    cur = i === -1 ? "" : cur.slice(0, i);
  }
  return out;
}

function nearestDir(relDir, dirSet) {
  for (const d of ancestorsOf(relDir)) if (dirSet.has(d)) return d;
  return undefined;
}

function nearestPyproject(relDir, idx, marker) {
  for (const d of ancestorsOf(relDir)) {
    const content = idx.pyproject.get(d);
    if (content !== undefined && content.includes(marker)) return d;
  }
  return undefined;
}

/** Nearest .npmrc `prefix` value walking up from relDir (npm's own
 *  precedence: env NPM_CONFIG_PREFIX beats .npmrc). */
function nearestNpmrcPrefix(relDir, idx) {
  for (const d of ancestorsOf(relDir)) {
    if (idx.npmrcPrefix.has(d)) return idx.npmrcPrefix.get(d);
  }
  return undefined;
}

function absPath(layout, relDir, leaf) {
  const base = `/work/${layout.root}`;
  const mid = relDir === "" ? "" : `/${relDir}`;
  return leaf === undefined ? `${base}${mid}` : `${base}${mid}/${leaf}`;
}

function dirnamePosix(p) {
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

/** Command tokens (the corpus commands are simple; flags with values
 *  are skipped by name so package arguments can be counted). */
function commandTokens(command) {
  return command.split(/\s+/).filter((t) => t.length > 0);
}

const FLAG_VALUES = new Set(["--workspace", "-w", "--prefix", "--package", "--python", "--target"]);
function commandPackages(command) {
  const tokens = commandTokens(command);
  const pkgs = [];
  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith("-")) {
      if (FLAG_VALUES.has(t)) i += 1;
      continue;
    }
    pkgs.push(t);
  }
  return pkgs;
}

function flagValue(command, flag) {
  const tokens = commandTokens(command);
  const at = tokens.indexOf(flag);
  return at === -1 || at + 1 >= tokens.length ? undefined : tokens[at + 1];
}

/** uv tool directories from the fixture environment (uv docs,
 *  Tool / environment variables + platform defaults). */
function uvToolDirs(env) {
  const toolDir =
    env.UV_TOOL_DIR ??
    (env.XDG_DATA_HOME !== undefined
      ? `${env.XDG_DATA_HOME}/uv/tools`
      : env.HOME !== undefined
        ? `${env.HOME}/.local/share/uv/tools`
        : undefined);
  const toolBinDir =
    env.UV_TOOL_BIN_DIR ??
    (env.HOME !== undefined ? `${env.HOME}/.local/bin` : undefined);
  return { toolDir, toolBinDir };
}

/** pnpm global base (PNPM_HOME) from the fixture environment, in
 *  pnpm's own precedence (PNPM_HOME, XDG_DATA_HOME, home default). */
function pnpmGlobalBase(env) {
  if (env.PNPM_HOME !== undefined && env.PNPM_HOME !== "") return env.PNPM_HOME;
  if (env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== "") return `${env.XDG_DATA_HOME}/pnpm`;
  if (env.HOME !== undefined && env.HOME !== "") return `${env.HOME}/.local/share/pnpm`;
  return undefined;
}

/** pnpm global bin directory for a supported version: PNPM_HOME/bin
 *  for pnpm 11+, PNPM_HOME itself for pnpm 10 and earlier (pnpm 11.0
 *  release notes). Undefined when no supported version is given —
 *  the bin dir is then unprovable (P1-R1-02). */
function pnpmGlobalBinDir(env, version) {
  const base = pnpmGlobalBase(env);
  if (base === undefined || version === undefined) return undefined;
  const major = Number(version.split(".")[0]);
  if (!Number.isFinite(major) || major < 9 || major > 12) return undefined;
  return major >= 11 ? `${base}/bin` : base;
}
// FIX-R2 (P1-R2-01): the global package STORE ROOT branches on the
// pnpm major version too — `globalDir/v11` for pnpm 11+ (each global
// install in its own {hash} subdirectory there), `globalDir/5` for
// pnpm 9/10. FIX-R3 (P1-R3-01) corrects the ≤10 branch: FIX-R2 said
// "the global directory itself", but pnpm 9/10 install global
// packages under a `5` subdirectory of the global directory (pnpm
// 12.8 release notes: pnpm 10 used `<global-dir>/5`). Undefined when
// no supported version is given: the store root cannot be derived
// without it.
function pnpmGlobalStoreRoot(env, version) {
  const base = pnpmGlobalBase(env);
  if (base === undefined || version === undefined) return undefined;
  const major = Number(version.split(".")[0]);
  if (!Number.isFinite(major) || major < 9 || major > 12) return undefined;
  return major >= 11 ? `${base}/global/v11` : `${base}/global/5`;
}
function isPnpm11Plus(version) {
  if (version === undefined) return false;
  const major = Number(version.split(".")[0]);
  return Number.isFinite(major) && major >= 11;
}

function failDerivation(c, message) {
  throw new Error(`generate-corpus: ${c.fixtureId}: ${message}`);
}

/**
 * Derive the golden `paths` for one command fixture from its layout,
 * command, environment, version and already-declared expected label.
 * A path entry is {kind, path, status} for a proven path, or {kind,
 * status: "UNKNOWN"} for a pathless unknown entry (the schema
 * requires `path` exactly when status is DETERMINATE).
 */
function derivePaths(c, layout, idx) {
  const exp = c.expected;
  const cwdRel = c.cwd.slice(`/work/${layout.root}`.length).replace(/^\//, "");
  const P = (kind, pth, status = "DETERMINATE") =>
    pth === undefined ? { kind, status: "UNKNOWN" } : { kind, path: pth, status };
  const manager = c.command.split(" ")[0];
  const manifestPath = exp.manifestEffects[0]?.path;
  const lockfilePath = exp.lockfileEffects[0]?.path;
  const pkgRootRel = nearestDir(cwdRel, idx.pkgJsonDirs);
  const pkgRoot = pkgRootRel === undefined ? undefined : absPath(layout, pkgRootRel);
  const npmWsRel = nearestDir(cwdRel, idx.npmWsDirs);
  const npmWsRoot = npmWsRel === undefined ? undefined : absPath(layout, npmWsRel);
  const pnpmWsRel = nearestDir(cwdRel, idx.pnpmWsDirs);
  const pnpmWsRoot = pnpmWsRel === undefined ? undefined : absPath(layout, pnpmWsRel);
  const pyRootRel = nearestPyproject(cwdRel, idx, "[project]");
  const uvWsRel = nearestPyproject(cwdRel, idx, "[tool.uv.workspace]");
  // --package selects a member project, not the cwd's own project.
  const packageValue = flagValue(c.command, "--package");
  let pyRoot = pyRootRel === undefined ? undefined : absPath(layout, pyRootRel);
  let uvWsRoot = uvWsRel === undefined ? undefined : absPath(layout, uvWsRel);
  if (packageValue !== undefined) {
    const memberDir = [...idx.pyproject.keys()].find(
      (dir) =>
        idx.pyproject.get(dir).includes(`name = "${packageValue}"`) ||
        dir.endsWith(`/${packageValue}`) ||
        dir === packageValue,
    );
    if (memberDir !== undefined) {
      pyRoot = absPath(layout, memberDir);
    } else {
      // Unknown member: the operation is UNKNOWN (see below) and no
      // project root is proven.
      pyRoot = undefined;
    }
  }

  if (exp.verdict === UNK) return deriveUnknownPaths(c, layout, idx, {
    P, pkgRoot, npmWsRoot, pnpmWsRoot, pyRoot, uvWsRoot, cwdRel,
  });

  // --- DETERMINATE ---
  switch (exp.targetKind) {
    case "PROJECT_LOCAL":
    case "WORKSPACE": {
      if (manifestPath === undefined || lockfilePath === undefined) {
        failDerivation(c, `${manager} DETERMINATE case needs manifest + lockfile effects to derive paths`);
      }
      if (manager === "npm") {
        return [
          P("target", exp.targetPath),
          P("install-tree", exp.targetPath),
          P("manifest", manifestPath),
          P("lockfile", lockfilePath),
          P("package-root", dirnamePosix(manifestPath)),
        ];
      }
      // pnpm: the workspace root is the nearest pnpm-workspace.yaml
      // ancestor, omitted for --ignore-workspace (the workspace is
      // ignored there, so no workspace root is reported). With NO
      // pnpm-workspace.yaml above the package, pnpm ignores
      // package.json#workspaces and the package is its own workspace
      // root (src/resolver/pnpmResolver.ts, standalone branch), so
      // the workspace root is the package root itself.
      const out = [];
      if (!c.command.includes("--ignore-workspace")) {
        const wsRoot = pnpmWsRoot ?? dirnamePosix(manifestPath);
        out.push(P("workspace-root", wsRoot));
      }
      out.push(
        P("package-root", dirnamePosix(manifestPath)),
        P("install-tree", exp.targetPath),
        P("lockfile", lockfilePath),
        P("manifest", manifestPath),
      );
      return out;
    }
    case "NPM_GLOBAL": {
      // Global prefix precedence (npm docs + resolver): CLI --prefix
      // flag, then env NPM_CONFIG_PREFIX, then the nearest .npmrc
      // `prefix`.
      const prefix =
        flagValue(c.command, "--prefix") ??
        c.env.NPM_CONFIG_PREFIX ??
        nearestNpmrcPrefix(cwdRel, idx);
      if (prefix === undefined) failDerivation(c, "npm global case needs a --prefix flag, NPM_CONFIG_PREFIX in env, or an .npmrc prefix in the layout");
      if (exp.targetPath !== `${prefix}/lib/node_modules`) {
        failDerivation(c, `npm global targetPath ${exp.targetPath} does not match prefix ${prefix}`);
      }
      return [
        P("target", exp.targetPath),
        P("install-tree", exp.targetPath),
        P("bin-dir", `${prefix}/bin`),
        P("global-prefix", prefix),
      ];
    }
    case "PNPM_GLOBAL": {
      // FIX-R2 (P1-R2-01): the target is the versioned package store
      // root — `globalDir/5` for pnpm 9/10, `globalDir/v11` for pnpm
      // 11+ (each install in its own {hash} subdirectory there).
      // FIX-R3 (P1-R3-01): the ≤10 branch was `globalDir` itself.
      // The per-install instance cannot be determined, so it is
      // listed as an UNKNOWN path entry for pnpm 11+.
      const storeRoot = pnpmGlobalStoreRoot(c.env, c.version);
      if (storeRoot === undefined) failDerivation(c, "pnpm global DETERMINATE case needs a supported version for the store root");
      if (exp.targetPath !== storeRoot) {
        failDerivation(c, `pnpm global targetPath ${exp.targetPath} does not match store root ${storeRoot}`);
      }
      const binDir = pnpmGlobalBinDir(c.env, c.version);
      if (binDir === undefined) failDerivation(c, "pnpm global DETERMINATE case needs a supported version for the bin dir");
      const out = [];
      if (pnpmWsRoot !== undefined) out.push(P("workspace-root", pnpmWsRoot));
      if (pkgRoot !== undefined) out.push(P("package-root", pkgRoot));
      out.push(P("global-package-dir", exp.targetPath));
      if (isPnpm11Plus(c.version)) out.push(P("global-package-instance", undefined));
      out.push(P("global-bin-dir", binDir));
      return out;
    }
    case "PYTHON_PROJECT_ENV": {
      const out = [];
      if (pyRoot !== undefined) out.push(P("project-root", pyRoot));
      if (uvWsRoot !== undefined) out.push(P("workspace-root", uvWsRoot));
      out.push(P("project-environment", exp.targetPath));
      if (manifestPath !== undefined) out.push(P("manifest", manifestPath));
      if (lockfilePath !== undefined) out.push(P("lockfile", lockfilePath));
      return out;
    }
    case "PROJECT_METADATA": {
      const out = [];
      if (pyRoot !== undefined) out.push(P("project-root", pyRoot));
      if (uvWsRoot !== undefined) out.push(P("workspace-root", uvWsRoot));
      out.push(P("manifest", exp.targetPath));
      if (lockfilePath !== undefined) out.push(P("lockfile", lockfilePath));
      return out;
    }
    case "LOCKFILE": {
      const out = [];
      if (pyRoot !== undefined) out.push(P("project-root", pyRoot));
      if (uvWsRoot !== undefined) out.push(P("workspace-root", uvWsRoot));
      out.push(P("lockfile", exp.targetPath));
      return out;
    }
    case "PYTHON_PIP_ENV":
      return [P("pip-environment", exp.targetPath)];
    case "PIP_TARGET_DIR":
      return [P("pip-target", exp.targetPath)];
    case "UV_TOOL_ENV": {
      const { toolDir, toolBinDir } = uvToolDirs(c.env);
      if (toolDir === undefined || toolBinDir === undefined) {
        failDerivation(c, "uv tool DETERMINATE case needs derivable tool dirs");
      }
      const out = [P("tool-dir", toolDir), P("tool-bin-dir", toolBinDir)];
      if (!c.command.includes("--all")) out.push(P("tool-environment", exp.targetPath));
      return out;
    }
    default:
      failDerivation(c, `no path derivation for targetKind ${exp.targetKind}`);
      return [];
  }
}

/** UNKNOWN paths: the resolver's known facts only. */
function deriveUnknownPaths(c, layout, idx, ctx) {
  const { P, pkgRoot, npmWsRoot, pnpmWsRoot, pyRoot, uvWsRoot } = ctx;
  const ruleIds = c.expected.ruleIds;
  // Parse-level UNKNOWNs never run discovery: no known facts.
  if (ruleIds.includes("shell.compound-command") || ruleIds.includes("command.unknown-flag")) {
    return [P("install-target", undefined, "UNKNOWN")];
  }
  const manager = c.command.split(" ")[0];
  if (manager === "npm") {
    const out = [];
    if (npmWsRoot !== undefined) out.push(P("workspace-root", npmWsRoot));
    if (pkgRoot !== undefined) out.push(P("package-root", pkgRoot));
    // FIX-R3 (P2-R3-01), refined by FIX-R4 (P1-R4-01): an UNKNOWN
    // verdict may still carry a DETERMINATE manifest path when the
    // manifest effect does not depend on the undetermined fact
    // (plain local / --prefix member installs retain the member
    // manifest effect). The golden manifestEffects[0] is that
    // retained effect — WILL_WRITE for a package-naming install,
    // READ_ONLY for `npm ci`, `npm update`, and a bare `npm install`.
    // --workspace-flag UNKNOWNs list no manifest effect, so they
    // gain no path.
    const m0 = c.expected.manifestEffects[0];
    if (m0 !== undefined && (m0.effect === "WILL_WRITE" || m0.effect === "READ_ONLY")) {
      out.push(P("manifest", m0.path));
    }
    out.push(P("target", undefined, "UNKNOWN"));
    return out;
  }
  if (manager === "pnpm") {
    const out = [];
    if (pnpmWsRoot !== undefined) out.push(P("workspace-root", pnpmWsRoot));
    if (pkgRoot !== undefined) out.push(P("package-root", pkgRoot));
    out.push(P("install-target", undefined, "UNKNOWN"));
    return out;
  }
  // uv: the failing branch decides which facts are known.
  if (ruleIds.includes("uv.version-unsupported")) return [];
  if (ruleIds.includes("uv.pip-system")) return [P("system-python", undefined, "UNKNOWN")];
  if (ruleIds.includes("uv.pip-prefix")) return [];
  if (ruleIds.includes("uv.pip-python")) return [P("pip-environment", undefined, "UNKNOWN")];
  if (ruleIds.includes("uv.pip-no-environment")) return [];
  if (ruleIds.includes("uv.project-system")) {
    const out = [];
    if (pyRoot !== undefined) out.push(P("project-root", pyRoot));
    if (uvWsRoot !== undefined) out.push(P("workspace-root", uvWsRoot));
    return out;
  }
  if (ruleIds.includes("uv.tool-dir")) return [];
  if (ruleIds.includes("discovery.uv-workspace-found")) {
    // --package names no member: nothing is proven. A competing
    // workspace roots case (L32): discovery's evidencePaths are the
    // claiming workspace root's manifest + lockfile.
    const hasPackage = flagValue(c.command, "--package") !== undefined;
    if (hasPackage) return [];
    const out = [];
    if (uvWsRoot !== undefined) {
      out.push(P("evidence", `${uvWsRoot}/pyproject.toml`));
      out.push(P("evidence", `${uvWsRoot}/uv.lock`));
    }
    return out;
  }
  failDerivation(c, `no unknown-path derivation for ruleIds ${ruleIds.join(", ")}`);
  return [];
}

/**
 * Derive the golden `directoryEffects`: the non-manifest /
 * non-lockfile file effects (install tree, global bin dir,
 * --target directory). Manifest/lockfile effects stay in their own
 * golden sets; everything else is derived here from the command +
 * the declared expected label.
 */
function deriveDirectoryEffects(c, layout, idx) {
  const exp = c.expected;
  if (exp.verdict === UNK) return [];
  const manager = c.command.split(" ")[0];
  const tokens = commandTokens(c.command);
  const action = tokens[1];
  switch (exp.targetKind) {
    case "PROJECT_LOCAL":
    case "WORKSPACE": {
      if (manager === "npm") {
        const effect =
          action === "ci"
            ? "DELETE_RECREATE"
            : action === "update"
              ? "WILL_WRITE"
              : commandPackages(c.command).length > 0
                ? "WILL_WRITE"
                : "MAY_WRITE";
        return [{ path: exp.targetPath, effect }];
      }
      return [
        {
          path: exp.targetPath,
          effect: c.command.includes("--lockfile-only") ? "READ_ONLY" : "WILL_WRITE",
        },
      ];
    }
    case "NPM_GLOBAL": {
      const cwdRel2 = c.cwd.slice(`/work/${layout.root}`.length).replace(/^\//, "");
      const prefix =
        flagValue(c.command, "--prefix") ??
        c.env.NPM_CONFIG_PREFIX ??
        nearestNpmrcPrefix(cwdRel2, idx);
      if (prefix === undefined) failDerivation(c, "npm global case needs a --prefix flag, NPM_CONFIG_PREFIX in env, or an .npmrc prefix in the layout");
      return [
        { path: exp.targetPath, effect: "WILL_WRITE" },
        { path: `${prefix}/bin`, effect: "MAY_WRITE" },
      ];
    }
    case "PNPM_GLOBAL": {
      const binDir = pnpmGlobalBinDir(c.env, c.version);
      if (binDir === undefined) failDerivation(c, "pnpm global DETERMINATE case needs a supported version for the bin dir");
      return [
        { path: exp.targetPath, effect: "WILL_WRITE" },
        { path: binDir, effect: "MAY_WRITE" },
      ];
    }
    case "PIP_TARGET_DIR":
      return [{ path: exp.targetPath, effect: "WILL_WRITE" }];
    default:
      return [];
  }
}
// --- C001–C006: T002 examples (C001/C002/C006 with corrected ruleIds;
// --- C006 also with the spec-derived manifest UNKNOWN effect). --------
const COMMANDS = [
  cmd("C001", "pnpm-add-member", "L17", "/work/repo/packages/api", "pnpm add zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [M("/work/repo/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.add-member-manifest"],
  }, { version: "10.0.0", pilot: true }),
  cmd("C002", "npm-install-global", "L17", "/work/repo/packages/api", "npm install -g @google/gemini-cli", {
    verdict: DET, targetKind: "NPM_GLOBAL", targetPath: "/work/npm-global/lib/node_modules",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.global-prefix-env", "npm.global-target"],
  }, { version: "11.0.0", env: { NPM_CONFIG_PREFIX: "/work/npm-global" }, pilot: true }),
  cmd("C003", "compound-shell-unknown", "L17", "/work/repo", "cd packages/api && pnpm add zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["shell.compound-command"],
  }, { version: "10.0.0", pilot: true }),
  cmd("C004", "uv-tool-install", "L25", "/work/pyproj", "uv tool install ruff", {
    verdict: DET, targetKind: "UV_TOOL_ENV", targetPath: "/work/home/.local/share/uv/tools/ruff",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-install", "uv.tool-dir"],
  }, { version: "0.8.0", env: { HOME: "/work/home", UV_TOOL_DIR: "/work/home/.local/share/uv/tools" }, pilot: true }),
  cmd("C005", "uv-add-project", "L25", "/work/pyproj", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/pyproj/.venv",
    manifestEffects: [M("/work/pyproj/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", pilot: true }),
  cmd("C006", "pnpm-python-integration-unknown", "L37", "/work/py-pnpm", "pnpm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/py-pnpm/package.json", "UNKNOWN")],
    lockfileEffects: [],
    ruleIds: ["pnpm.python-integration"],
  }, { version: "10.0.0", pilot: true }),

  // --- npm supported (29 new; + C002 = 30) ------------------------------
  cmd("C007", "npm-install-standalone", "L01", "/work/pkg-a", "npm install lodash", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-a/node_modules",
    manifestEffects: [M("/work/pkg-a/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/pkg-a/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0", pilot: true }),
  cmd("C008", "npm-install-bare", "L01", "/work/pkg-a", "npm install", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-a/node_modules",
    manifestEffects: [M("/work/pkg-a/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-a/package-lock.json", "MAY_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0" }),
  cmd("C009", "npm-update-standalone", "L01", "/work/pkg-a", "npm update", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-a/node_modules",
    manifestEffects: [M("/work/pkg-a/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-a/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0" }),
  cmd("C010", "npm-ci-standalone", "L01", "/work/pkg-a", "npm ci", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-a/node_modules",
    manifestEffects: [M("/work/pkg-a/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-a/package-lock.json", "READ_ONLY")],
    ruleIds: ["npm.standalone-package", "npm.ci-rebuild"],
  }, { version: "11.0.0" }),
  cmd("C011", "npm-install-deep-cwd", "L02", "/work/pkg-b/src/deep/nested", "npm install eslint", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-b/node_modules",
    manifestEffects: [M("/work/pkg-b/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/pkg-b/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0", pilot: true }),
  cmd("C012", "npm-update-powershell", "L02", "/work/pkg-b", "npm update lodash", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-b/node_modules",
    manifestEffects: [M("/work/pkg-b/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-b/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0", dialect: "powershell-simple" }),
  cmd("C013", "npm-install-shrinkwrap", "L03", "/work/pkg-c", "npm install react", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-c/node_modules",
    manifestEffects: [M("/work/pkg-c/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/pkg-c/npm-shrinkwrap.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0" }),
  cmd("C014", "npm-ci-shrinkwrap", "L03", "/work/pkg-c", "npm ci", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-c/node_modules",
    manifestEffects: [M("/work/pkg-c/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-c/npm-shrinkwrap.json", "READ_ONLY")],
    ruleIds: ["npm.standalone-package", "npm.ci-rebuild"],
  }, { version: "11.0.0" }),
  cmd("C015", "npm-install-no-lockfile", "L04", "/work/pkg-d", "npm install vite", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-d/node_modules",
    manifestEffects: [M("/work/pkg-d/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/pkg-d/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0" }),
  cmd("C016", "npm-install-symlink-escaped-member-present", "L39", "/work/ws-sym/packages/api", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-sym/node_modules",
    manifestEffects: [M("/work/ws-sym/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-sym/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C017", "npm-global-npmrc-prefix", "L06", "/work/pkg-f", "npm install -g cowsay", {
    verdict: DET, targetKind: "NPM_GLOBAL", targetPath: "/work/npm-global-f/lib/node_modules",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.global-prefix-npmrc", "npm.global-target"],
  }, { version: "11.0.0" }),
  cmd("C018", "npm-global-prefix-flag", "L01", "/work/pkg-a", "npm install -g --prefix /work/npm-global2 typescript", {
    verdict: DET, targetKind: "NPM_GLOBAL", targetPath: "/work/npm-global2/lib/node_modules",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.global-prefix-flag", "npm.global-target"],
  }, { version: "11.0.0" }),
  cmd("C019", "npm-install-workspace-root-bare", "L09", "/work/ws-npm", "npm install", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm/node_modules",
    manifestEffects: [M("/work/ws-npm/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm/package-lock.json", "MAY_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C020", "npm-install-workspace-member", "L09", "/work/ws-npm/packages/api", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm/node_modules",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C021", "npm-install-workspace-subdir", "L09", "/work/ws-npm/packages/api/src", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm/node_modules",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0", pilot: true }),
  cmd("C022", "npm-update-workspace-member", "L09", "/work/ws-npm/packages/api", "npm update", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm/node_modules",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C023", "npm-ci-workspace-member", "L09", "/work/ws-npm/packages/api", "npm ci", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm/node_modules",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm/package-lock.json", "READ_ONLY")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted", "npm.ci-rebuild"],
  }, { version: "11.0.0" }),
  cmd("C024", "npm-workspace-by-name", "L10", "/work/ws-npm2", "npm install --workspace @ws/web", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm2/node_modules",
    manifestEffects: [M("/work/ws-npm2/apps/web/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm2/package-lock.json", "MAY_WRITE")],
    ruleIds: ["npm.explicit-workspace", "npm.install-tree-hoisted"],
  }, { version: "11.0.0", pilot: true }),
  cmd("C025", "npm-workspace-by-path", "L10", "/work/ws-npm2", "npm install --workspace packages/api lodash", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm2/node_modules",
    manifestEffects: [M("/work/ws-npm2/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm2/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.explicit-workspace", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C026", "npm-workspace-same-member-twice", "L10", "/work/ws-npm2", "npm install -w @ws/api -w packages/api", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm2/node_modules",
    manifestEffects: [M("/work/ws-npm2/packages/api/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm2/package-lock.json", "MAY_WRITE")],
    ruleIds: ["npm.explicit-workspace", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C027", "npm-update-workspace-by-name", "L10", "/work/ws-npm2", "npm update --workspace @ws/web", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm2/node_modules",
    manifestEffects: [M("/work/ws-npm2/apps/web/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm2/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.explicit-workspace", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C028", "npm-install-outside-workspace-globs", "L11", "/work/ws-npm3/tools/helper", "npm install chalk", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/ws-npm3/tools/helper/node_modules",
    manifestEffects: [M("/work/ws-npm3/tools/helper/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm3/tools/helper/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0" }),
  cmd("C029", "npm-install-nested-independent-package", "L08", "/work/pkg-h/packages/inner", "npm install debug", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-h/packages/inner/node_modules",
    manifestEffects: [M("/work/pkg-h/packages/inner/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/pkg-h/packages/inner/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package"],
  }, { version: "11.0.0" }),
  cmd("C030", "npm-install-conflicting-declarations", "L13", "/work/ws-mixed/packages/api", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-mixed/node_modules",
    manifestEffects: [M("/work/ws-mixed/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-mixed/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C031", "npm-install-prefix-member", "L15", "/work/ws-npm6", "npm install --prefix packages/api lodash", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm6/node_modules",
    manifestEffects: [M("/work/ws-npm6/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm6/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.prefix-flag-local", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C032", "npm-install-prefix-member-bare", "L15", "/work/ws-npm6", "npm install --prefix packages/web", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm6/node_modules",
    manifestEffects: [M("/work/ws-npm6/packages/web/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-npm6/package-lock.json", "MAY_WRITE")],
    ruleIds: ["npm.prefix-flag-local", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C033", "npm-install-inner-workspace-root", "L40", "/work/ws-compete/packages/sub", "npm install lodash", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-compete/packages/sub/node_modules",
    manifestEffects: [M("/work/ws-compete/packages/sub/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-compete/packages/sub/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C034", "npm-install-mixed-repo", "L38", "/work/mixed/packages/api", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/mixed/node_modules",
    manifestEffects: [M("/work/mixed/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/mixed/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),
  cmd("C035", "npm-install-workspace-no-lockfile", "L14", "/work/ws-npm5/packages/api", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm5/node_modules",
    manifestEffects: [M("/work/ws-npm5/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm5/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "11.0.0" }),

  // --- pnpm supported (24 new; + C001 = 25) ------------------------------
  cmd("C036", "pnpm-install-workspace-root", "L17", "/work/repo", "pnpm install", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [M("/work/repo/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-root-package", "pnpm.shared-lockfile"],
  }, { version: "10.0.0" }),
  cmd("C037", "pnpm-add-workspace-root", "L17", "/work/repo", "pnpm add -w eslint", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [M("/work/repo/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-root-package", "pnpm.shared-lockfile", "pnpm.add-root-manifest"],
  }, { version: "10.0.0", pilot: true }),
  cmd("C038", "pnpm-install-member", "L17", "/work/repo/packages/api", "pnpm install", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [
      M("/work/repo/packages/api/package.json", "READ_ONLY"),
      M("/work/repo/package.json", "READ_ONLY"),
    ],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile"],
  }, { version: "10.0.0" }),
  cmd("C039", "pnpm-update-member", "L17", "/work/repo/packages/api", "pnpm update", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [
      M("/work/repo/packages/api/package.json", "READ_ONLY"),
      M("/work/repo/package.json", "READ_ONLY"),
    ],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile"],
  }, { version: "10.0.0" }),
  cmd("C040", "pnpm-add-lockfile-only", "L17", "/work/repo/packages/api", "pnpm add zod --lockfile-only", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [M("/work/repo/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.add-member-manifest", "pnpm.lockfile-only"],
  }, { version: "10.0.0" }),
  cmd("C041", "pnpm-install-lockfile-only", "L17", "/work/repo/packages/api", "pnpm install --lockfile-only", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [
      M("/work/repo/packages/api/package.json", "READ_ONLY"),
      M("/work/repo/package.json", "READ_ONLY"),
    ],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.lockfile-only"],
  }, { version: "10.0.0" }),
  cmd("C042", "pnpm-add-ignore-workspace", "L17", "/work/repo/packages/api", "pnpm add zod --ignore-workspace", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/repo/packages/api/node_modules/.pnpm",
    manifestEffects: [M("/work/repo/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/repo/packages/api/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.ignore-workspace"],
  }, { version: "10.0.0" }),
  cmd("C043", "pnpm-install-ignore-workspace", "L17", "/work/repo/packages/api", "pnpm install --ignore-workspace", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/repo/packages/api/node_modules/.pnpm",
    manifestEffects: [M("/work/repo/packages/api/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/repo/packages/api/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.ignore-workspace"],
  }, { version: "10.0.0" }),
  cmd("C044", "pnpm-install-root-only-workspace", "L18", "/work/ws-pnpm2", "pnpm install", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-pnpm2/node_modules/.pnpm",
    manifestEffects: [M("/work/ws-pnpm2/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-pnpm2/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-root-package", "pnpm.shared-lockfile"],
  }, { version: "10.0.0", pilot: true }),
  cmd("C045", "pnpm-add-root-only-workspace", "L18", "/work/ws-pnpm2", "pnpm add lodash", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-pnpm2/node_modules/.pnpm",
    manifestEffects: [M("/work/ws-pnpm2/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-pnpm2/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-root-package", "pnpm.shared-lockfile", "pnpm.add-member-manifest"],
  }, { version: "10.0.0" }),
  cmd("C046", "pnpm-add-standalone", "L21", "/work/pkg-pnpm", "pnpm add zod", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-pnpm/node_modules/.pnpm",
    manifestEffects: [M("/work/pkg-pnpm/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/pkg-pnpm/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.standalone-package"],
  }, { version: "10.0.0", pilot: true }),
  cmd("C047", "pnpm-install-standalone", "L21", "/work/pkg-pnpm", "pnpm install", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-pnpm/node_modules/.pnpm",
    manifestEffects: [M("/work/pkg-pnpm/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-pnpm/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.standalone-package"],
  }, { version: "10.0.0" }),
  cmd("C048", "pnpm-update-standalone", "L21", "/work/pkg-pnpm", "pnpm update react", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/pkg-pnpm/node_modules/.pnpm",
    manifestEffects: [M("/work/pkg-pnpm/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/pkg-pnpm/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.standalone-package"],
  }, { version: "10.0.0" }),
  cmd("C049", "pnpm-add-no-lockfile-workspace", "L22", "/work/ws-pnpm5/packages/api", "pnpm add zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-pnpm5/node_modules/.pnpm",
    manifestEffects: [M("/work/ws-pnpm5/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-pnpm5/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.add-member-manifest"],
  }, { version: "10.0.0" }),
  cmd("C050", "pnpm-install-no-lockfile-workspace", "L22", "/work/ws-pnpm5", "pnpm install", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-pnpm5/node_modules/.pnpm",
    manifestEffects: [M("/work/ws-pnpm5/package.json", "READ_ONLY")],
    lockfileEffects: [M("/work/ws-pnpm5/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-root-package", "pnpm.shared-lockfile"],
  }, { version: "10.0.0" }),
  cmd("C051", "pnpm-global-pnpm-home", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/pnpm-home/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "10.0.0", env: { PNPM_HOME: "/work/pnpm-home" }, pilot: true }),
  cmd("C052", "pnpm-global-home-default", "L24", "/work/ws-pnpm7", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/home24/.local/share/pnpm/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "10.0.0", env: { HOME: "/work/home24" } }),
  cmd("C053", "pnpm-global-update-xdg", "L24", "/work/ws-pnpm7", "pnpm update -g", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/xdg24/pnpm/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "10.0.0", env: { XDG_DATA_HOME: "/work/xdg24" } }),
  cmd("C054", "pnpm-global-home-fallback", "L17", "/work/repo/packages/api", "pnpm add -g tldr", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/home/.local/share/pnpm/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "10.0.0", env: { HOME: "/work/home" } }),
  cmd("C055", "pnpm-add-conflicting-declarations", "L13", "/work/ws-mixed/apps/web", "pnpm add zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-mixed/node_modules/.pnpm",
    manifestEffects: [M("/work/ws-mixed/apps/web/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-mixed/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.add-member-manifest"],
  }, { version: "10.0.0" }),
  cmd("C056", "pnpm-add-mixed-repo", "L38", "/work/mixed/packages/api", "pnpm add zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/mixed/node_modules/.pnpm",
    manifestEffects: [M("/work/mixed/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/mixed/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.add-member-manifest"],
  }, { version: "10.0.0" }),
  cmd("C057", "pnpm-update-lockfile-only", "L17", "/work/repo/packages/api", "pnpm update --lockfile-only", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [
      M("/work/repo/packages/api/package.json", "READ_ONLY"),
      M("/work/repo/package.json", "READ_ONLY"),
    ],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.lockfile-only"],
  }, { version: "10.0.0" }),
  cmd("C058", "pnpm-global-standalone-pnpm-home", "L21", "/work/pkg-pnpm", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/pnpm-home21/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "10.0.0", env: { PNPM_HOME: "/work/pnpm-home21" } }),
  cmd("C059", "pnpm-install-second-member", "L17", "/work/repo/apps/web", "pnpm install", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/repo/node_modules/.pnpm",
    manifestEffects: [
      M("/work/repo/apps/web/package.json", "READ_ONLY"),
      M("/work/repo/package.json", "READ_ONLY"),
    ],
    lockfileEffects: [M("/work/repo/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile"],
  }, { version: "10.0.0" }),

  // --- uv supported (24 new; + C004 + C005 = 26) --------------------------
  cmd("C060", "uv-sync-project", "L25", "/work/pyproj", "uv sync", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/pyproj/.venv",
    manifestEffects: [M("/work/pyproj/pyproject.toml", "READ_ONLY")],
    lockfileEffects: [M("/work/pyproj/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-sync", "uv.project-environment"],
  }, { version: "0.8.0" }),
  cmd("C061", "uv-lock-project", "L25", "/work/pyproj", "uv lock", {
    verdict: DET, targetKind: "LOCKFILE", targetPath: "/work/pyproj/uv.lock",
    manifestEffects: [M("/work/pyproj/pyproject.toml", "READ_ONLY")],
    lockfileEffects: [M("/work/pyproj/uv.lock", "WILL_WRITE")],
    ruleIds: ["uv.project-lock"],
  }, { version: "0.8.0" }),
  cmd("C062", "uv-lock-check", "L25", "/work/pyproj", "uv lock --check", {
    verdict: DET, targetKind: "LOCKFILE", targetPath: "/work/pyproj/uv.lock",
    manifestEffects: [M("/work/pyproj/pyproject.toml", "READ_ONLY")],
    lockfileEffects: [M("/work/pyproj/uv.lock", "READ_ONLY")],
    ruleIds: ["uv.project-lock"],
  }, { version: "0.8.0" }),
  // P044-FIX-R1 (P2-R1-01, R04 amendment): `uv add --no-sync` writes
  // only the manifest + lockfile and never syncs the environment, so
  // the target is the project metadata (manifest), not the project
  // environment. The old PYTHON_PROJECT_ENV label mislabelled a
  // metadata-only operation as an environment install.
  cmd("C063", "uv-add-no-sync", "L25", "/work/pyproj", "uv add ruff --no-sync", {
    verdict: DET, targetKind: "PROJECT_METADATA", targetPath: "/work/pyproj/pyproject.toml",
    manifestEffects: [M("/work/pyproj/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add-no-sync"],
  }, { version: "0.8.0" }),
  cmd("C064", "uv-add-frozen", "L25", "/work/pyproj", "uv add ruff --frozen", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/pyproj/.venv",
    manifestEffects: [M("/work/pyproj/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj/uv.lock", "READ_ONLY")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0" }),
  cmd("C065", "uv-add-project-environment-override", "L26", "/work/pyproj2", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/custom-env",
    manifestEffects: [M("/work/pyproj2/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj2/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", env: { UV_PROJECT_ENVIRONMENT: "/work/custom-env" } }),
  cmd("C066", "uv-add-ignores-virtual-env", "L27", "/work/pyproj3", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/pyproj3/.venv",
    manifestEffects: [M("/work/pyproj3/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj3/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", env: { VIRTUAL_ENV: "/work/venvs/active" } }),
  cmd("C067", "uv-add-active-virtual-env", "L27", "/work/pyproj3", "uv add ruff --active", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/venvs/active",
    manifestEffects: [M("/work/pyproj3/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj3/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-active"],
  }, { version: "0.8.0", env: { VIRTUAL_ENV: "/work/venvs/active" }, pilot: true }),
  cmd("C068", "uv-pip-install-virtual-env", "L25", "/work/pyproj", "uv pip install ruff", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/pyproj/.venv",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-virtual-env"],
  }, { version: "0.8.0", env: { VIRTUAL_ENV: "/work/pyproj/.venv" }, pilot: true }),
  cmd("C069", "uv-pip-install-virtual-env-other", "L27", "/work/pyproj3", "uv pip install requests", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/venvs/active",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-virtual-env"],
  }, { version: "0.8.0", env: { VIRTUAL_ENV: "/work/venvs/active" } }),
  cmd("C070", "uv-pip-install-nearest-venv", "L25", "/work/pyproj", "uv pip install ruff", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/pyproj/.venv",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-nearest-venv"],
  }, { version: "0.8.0", pilot: true }),
  cmd("C071", "uv-pip-install-venv-only-dir", "L31", "/work/uvempty", "uv pip install ruff", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/uvempty/.venv",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-nearest-venv"],
  }, { version: "0.8.0" }),
  cmd("C072", "uv-pip-install-python-venv", "L29", "/work/pyproj4", "uv pip install --python venvs/py312/bin/python ruff", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/pyproj4/venvs/py312",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-python"],
  }, { version: "0.8.0" }),
  // P044-FIX-R1 (P2-R1-01, R04 amendment): a `--target` directory is
  // a plain install directory, not a virtual environment — the old
  // PYTHON_PIP_ENV label mislabelled it as one. The target is the
  // directory itself (PIP_TARGET_DIR) with a WILL_WRITE effect.
  cmd("C073", "uv-pip-install-target", "L25", "/work/pyproj", "uv pip install --target /work/target-dir ruff", {
    verdict: DET, targetKind: "PIP_TARGET_DIR", targetPath: "/work/target-dir",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-target"],
  }, { version: "0.8.0" }),
  cmd("C074", "uv-pip-install-conda-prefix", "L27", "/work/pyproj3", "uv pip install requests", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/conda-env",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-conda-prefix"],
  }, { version: "0.8.0", env: { CONDA_PREFIX: "/work/conda-env" } }),
  cmd("C075", "uv-pip-sync-requirements", "L25", "/work/pyproj", "uv pip sync requirements.txt", {
    verdict: DET, targetKind: "PYTHON_PIP_ENV", targetPath: "/work/pyproj/.venv",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-nearest-venv"],
  }, { version: "0.8.0" }),
  cmd("C076", "uv-tool-install-explicit-dirs", "L33", "/work/pyproj", "uv tool install black", {
    verdict: DET, targetKind: "UV_TOOL_ENV", targetPath: "/work/tools/black",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-install", "uv.tool-dir"],
  }, { version: "0.8.0", env: { UV_TOOL_DIR: "/work/tools", UV_TOOL_BIN_DIR: "/work/bin" } }),
  cmd("C077", "uv-tool-install-home-default", "L34", "/work/toolhome", "uv tool install mypy", {
    verdict: DET, targetKind: "UV_TOOL_ENV", targetPath: "/work/home34/.local/share/uv/tools/mypy",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-install", "uv.tool-dir"],
  }, { version: "0.8.0", env: { HOME: "/work/home34" } }),
  cmd("C078", "uv-tool-install-xdg", "L35", "/work/toolhome2", "uv tool install ruff", {
    verdict: DET, targetKind: "UV_TOOL_ENV", targetPath: "/work/xdg/uv/tools/ruff",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-install", "uv.tool-dir"],
  }, { version: "0.8.0", env: { XDG_DATA_HOME: "/work/xdg", HOME: "/work/home35" } }),
  cmd("C079", "uv-tool-upgrade", "L33", "/work/pyproj", "uv tool upgrade ruff", {
    verdict: DET, targetKind: "UV_TOOL_ENV", targetPath: "/work/tools/ruff",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-upgrade", "uv.tool-dir"],
  }, { version: "0.8.0", env: { UV_TOOL_DIR: "/work/tools", UV_TOOL_BIN_DIR: "/work/bin" } }),
  cmd("C080", "uv-tool-upgrade-all", "L34", "/work/toolhome", "uv tool upgrade --all", {
    verdict: DET, targetKind: "UV_TOOL_ENV", targetPath: "/work/home34/.local/share/uv/tools",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-upgrade", "uv.tool-dir"],
  }, { version: "0.8.0", env: { HOME: "/work/home34" } }),
  // P044-FIX-T012-R02 (P1-2): C081 corrected — uv workspaces share ONE
  // environment at the workspace root ("All members install into the
  // workspace root's `.venv`", uv docs, Workspaces). `uv add` from a
  // member targets `<workspace-root>/.venv`, not `<member>/.venv`;
  // manifest stays the member's pyproject.toml, lockfile stays the
  // workspace-root uv.lock. The earlier nearest-project reading was
  // wrong: it contradicted real uv, C082 (root sync), and the L28
  // layout, whose only `.venv` is at the root.
  cmd("C081", "uv-add-workspace-member", "L28", "/work/uvws/packages/api", "uv add requests", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/uvws/.venv",
    manifestEffects: [M("/work/uvws/packages/api/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/uvws/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0" }),
  cmd("C082", "uv-sync-workspace-package", "L28", "/work/uvws", "uv sync --package lib", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/uvws/.venv",
    manifestEffects: [M("/work/uvws/packages/lib/pyproject.toml", "READ_ONLY")],
    lockfileEffects: [M("/work/uvws/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-sync", "uv.project-environment"],
  }, { version: "0.8.0" }),
  // P044-FIX-T012-R02 (P1-2 regression): `uv sync` run from inside a
  // member directory syncs the same shared workspace-root `.venv` as
  // `uv add` (C081) and the root `--package` sync (C082) — add and
  // sync must never disagree about where the environment lives.
  cmd("C101", "uv-sync-workspace-member", "L28", "/work/uvws/packages/api", "uv sync", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/uvws/.venv",
    manifestEffects: [M("/work/uvws/packages/api/pyproject.toml", "READ_ONLY")],
    lockfileEffects: [M("/work/uvws/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-sync", "uv.project-environment"],
  }, { version: "0.8.0" }),

  // --- ambiguous / unsupported (18 new; + C003 + C006 = 20) ---------------
  cmd("C083", "npm-unknown-flag", "L01", "/work/pkg-a", "npm install --save-dev lodash", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["command.unknown-flag"],
  }, { version: "11.0.0", pilot: true }),
  cmd("C084", "uv-pip-system-unknown", "L30", "/work/pyproj5", "uv pip install --system ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-system"],
  }, { version: "0.8.0", pilot: true }),
  cmd("C085", "npm-global-missing-prefix", "L01", "/work/pkg-a", "npm install -g lodash", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.global-prefix-missing"],
  }, { version: "11.0.0", pilot: true }),
  cmd("C086", "npm-unsupported-workspace-glob", "L12", "/work/ws-npm4/packages/api", "npm install zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    // FIX-R3 (P2-R3-01, same rule as C124): the unsupported brace
    // glob leaves workspace membership — and therefore the tree —
    // UNKNOWN, but the member manifest write is determined: a plain
    // `npm install` in a proven package writes that package's
    // package.json whether hoisted or standalone. L12 proves the
    // member manifest exists.
    manifestEffects: [M("/work/ws-npm4/packages/api/package.json", "WILL_WRITE")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, { version: "11.0.0" }),
  cmd("C087", "npm-workspace-ambiguous-name", "L16", "/work/ws-npm7", "npm install --workspace shared lodash", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.workspace-unresolved"],
  }, { version: "11.0.0" }),
  cmd("C088", "pnpm-shared-lockfile-disabled", "L19", "/work/ws-pnpm3/packages/api", "pnpm add zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-pnpm3/packages/api/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-pnpm3/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["pnpm.shared-lockfile-disabled"],
  }, { version: "10.0.0" }),
  cmd("C089", "pnpm-not-a-workspace-member", "L20", "/work/ws-pnpm4/other/standalone", "pnpm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-pnpm4/other/standalone/package.json", "UNKNOWN")],
    lockfileEffects: [],
    ruleIds: ["pnpm.not-a-workspace-member"],
  }, { version: "10.0.0" }),
  cmd("C090", "npm-no-package", "L07", "/work/empty", "npm install lodash", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.local-package-missing"],
  }, { version: "11.0.0" }),
  cmd("C091", "npm-unparseable-package-json", "L05", "/work/pkg-e", "npm install lodash", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.local-package-missing"],
  }, { version: "11.0.0" }),
  cmd("C092", "npm-ci-no-lockfile", "L14", "/work/ws-npm5/packages/api", "npm ci", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.ci-lockfile-missing"],
  }, { version: "11.0.0" }),
  cmd("C093", "pnpm-symlink-marker", "L39", "/work/ws-sym/packages/link", "pnpm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-sym/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-sym/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["discovery.symlink-marker"],
  }, { version: "10.0.0" }),
  cmd("C094", "pnpm-symlink-escapes-workspace", "L39", "/work/ws-sym/packages/api", "pnpm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-sym/packages/api/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-sym/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["discovery.symlink-outside-workspace"],
  }, { version: "10.0.0" }),
  cmd("C095", "pnpm-competing-workspace-roots", "L40", "/work/ws-compete/packages/sub/libs/x", "pnpm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-compete/packages/sub/libs/x/package.json", "UNKNOWN")],
    lockfileEffects: [],
    ruleIds: ["discovery.competing-workspace-roots"],
  }, { version: "10.0.0" }),
  cmd("C096", "uv-add-unknown-package", "L28", "/work/uvws", "uv add requests --package nonexistent", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["discovery.uv-workspace-found"],
  }, { version: "0.8.0" }),
  cmd("C097", "uv-add-system-unknown", "L25", "/work/pyproj", "uv add --system ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.project-system"],
  }, { version: "0.8.0" }),
  cmd("C098", "uv-pip-python-version-unknown", "L25", "/work/pyproj", "uv pip install --python 3.12 ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-python"],
  }, { version: "0.8.0" }),
  cmd("C099", "uv-pip-prefix-unknown", "L25", "/work/pyproj", "uv pip install --prefix /work/prefix ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-prefix"],
  }, { version: "0.8.0" }),
  cmd("C100", "uv-pip-no-environment", "L30", "/work/pyproj5", "uv pip install ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.pip-no-environment"],
  }, { version: "0.8.0" }),

  // --- P044-T012 FIX-R01 additions (P1-1 pnpm layout keys; P2-3 L32/L36) ---
  // Goldens derived from the frozen spec, never from implementation
  // output: §6.2 (non-default install layout → UNKNOWN), §6.4
  // (unknown config key affecting install layout → UNKNOWN), §6.3
  // (uv workspace with no usable members list / tool install with no
  // derivable tool directories → UNKNOWN). Defaults verified against
  // the pnpm settings pages (pnpm.io/settings, pnpm.io/settings/
  // node-modules, read 2026-12-09): virtual-store-dir defaults to
  // node_modules/.pnpm, node-linker to isolated, modules-dir to
  // node_modules.
  cmd("C109", "pnpm-add-virtual-store-dir", "L41", "/work/ws-pnpm-vsd/packages/api", "pnpm add zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-pnpm-vsd/packages/api/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-pnpm-vsd/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["pnpm.non-default-install-layout"],
  }, { version: "10.0.0" }),
  cmd("C102", "pnpm-install-node-linker-hoisted", "L42", "/work/ws-pnpm-nl/packages/api", "pnpm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-pnpm-nl/packages/api/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-pnpm-nl/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["pnpm.non-default-install-layout"],
  }, { version: "10.0.0" }),
  cmd("C103", "pnpm-add-modules-dir", "L43", "/work/ws-pnpm-md/packages/api", "pnpm add zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-pnpm-md/packages/api/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-pnpm-md/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["pnpm.non-default-install-layout"],
  }, { version: "10.0.0" }),
  cmd("C104", "pnpm-add-default-layout-keys", "L44", "/work/ws-pnpm-def/packages/api", "pnpm add zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-pnpm-def/node_modules/.pnpm",
    manifestEffects: [M("/work/ws-pnpm-def/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-pnpm-def/pnpm-lock.yaml", "MAY_WRITE")],
    ruleIds: ["pnpm.workspace-member", "pnpm.shared-lockfile", "pnpm.add-member-manifest"],
  }, { version: "10.0.0" }),
  cmd("C105", "pnpm-add-unknown-workspace-key", "L45", "/work/ws-pnpm-unk/packages/api", "pnpm add zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-pnpm-unk/packages/api/package.json", "UNKNOWN")],
    lockfileEffects: [M("/work/ws-pnpm-unk/pnpm-lock.yaml", "UNKNOWN")],
    ruleIds: ["pnpm.unknown-workspace-key"],
  }, { version: "10.0.0" }),
  cmd("C106", "uv-add-members-less-workspace", "L32", "/work/uvws2", "uv add requests", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["discovery.uv-workspace-found"],
  }, { version: "0.8.0" }),
  cmd("C107", "uv-sync-members-less-workspace", "L32", "/work/uvws2", "uv sync", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["discovery.uv-workspace-found"],
  }, { version: "0.8.0" }),
  cmd("C108", "uv-tool-install-no-tool-dirs", "L36", "/work/toolhome3", "uv tool install ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.tool-dir"],
  }, { version: "0.8.0" }),

  // --- P044-FIX-R1 additions (GPT final review R1) ----------------------
  // C110–C113 (P1-R1-01): a relative UV_PROJECT_ENVIRONMENT resolves
  // against the workspace root (uv docs, Projects / Configuration:
  // "If a relative path is provided, it will be resolved relative
  // to the workspace root"). C110 is the GPT counterexample verbatim
  // (member cwd + .venvs/shared → workspace root). C113 is the
  // standalone fallback (no workspace root → project root).
  // C114–C115 (P1-R1-02): pnpm 11 global installs put executables in
  // PNPM_HOME/bin (pnpm 11.0 release notes); C051/C052 pin the pnpm
  // 10 rule (executables directly under PNPM_HOME). C116–C119 are
  // the fail-closed version cases: a missing version cannot tell
  // pnpm 11 from pnpm 10, and an unsupported version is unmodeled
  // (PROJECT_BOOK §6.4 / §10.3).
  cmd("C110", "uv-add-member-relative-env-workspace-root", "L28", "/work/uvws/packages/api", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/uvws/.venvs/shared",
    manifestEffects: [M("/work/uvws/packages/api/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/uvws/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", env: { UV_PROJECT_ENVIRONMENT: ".venvs/shared" } }),
  cmd("C111", "uv-add-root-relative-env-workspace-root", "L28", "/work/uvws", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/uvws/.venvs/shared",
    manifestEffects: [M("/work/uvws/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/uvws/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", env: { UV_PROJECT_ENVIRONMENT: ".venvs/shared" } }),
  cmd("C112", "uv-add-member-absolute-env", "L28", "/work/uvws/packages/api", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/shared-env",
    manifestEffects: [M("/work/uvws/packages/api/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/uvws/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", env: { UV_PROJECT_ENVIRONMENT: "/work/shared-env" } }),
  cmd("C113", "uv-add-standalone-relative-env-project-root", "L26", "/work/pyproj2", "uv add ruff", {
    verdict: DET, targetKind: "PYTHON_PROJECT_ENV", targetPath: "/work/pyproj2/envs/custom",
    manifestEffects: [M("/work/pyproj2/pyproject.toml", "WILL_WRITE")],
    lockfileEffects: [M("/work/pyproj2/uv.lock", "MAY_WRITE")],
    ruleIds: ["uv.project-add", "uv.project-environment"],
  }, { version: "0.8.0", env: { UV_PROJECT_ENVIRONMENT: "envs/custom" } }),
  cmd("C114", "pnpm-global-pnpm-home-v11", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/pnpm-home/global/v11",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "11.0.0", env: { PNPM_HOME: "/work/pnpm-home" } }),
  cmd("C115", "pnpm-global-home-default-v11", "L24", "/work/ws-pnpm7", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/home24/.local/share/pnpm/global/v11",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "11.0.0", env: { HOME: "/work/home24" } }),
  cmd("C116", "pnpm-global-missing-version", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["discovery.pnpm-version-missing", "pnpm.global-dirs-unknown"],
  }, { env: { PNPM_HOME: "/work/pnpm-home" } }),
  cmd("C117", "pnpm-global-unsupported-version", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["discovery.pnpm-version-unsupported", "pnpm.global-dirs-unknown"],
  }, { version: "99.99.99", env: { PNPM_HOME: "/work/pnpm-home" } }),
  cmd("C118", "npm-global-unsupported-version", "L17", "/work/repo/packages/api", "npm install -g @google/gemini-cli", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.version-unsupported"],
  }, { version: "99.99.99", env: { NPM_CONFIG_PREFIX: "/work/npm-global" } }),
  cmd("C119", "uv-add-unsupported-version", "L25", "/work/pyproj", "uv add ruff", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["uv.version-unsupported"],
  }, { version: "99.99.99" }),

  // --- FIX-R2 (GPT final review R2, 2026-12-10) -----------------------
  // C120–C121: pnpm 11+ global package store root (P1-R2-01) — the
  // XDG base, which C114/C115 do not cover. C122–C126: npm workspace
  // version gate (P1-R2-02) — Workspaces arrived in npm 7.0.0, so
  // npm 6 ignores the declaration (standalone), npm 7 hoists, and a
  // missing/unsupported version is UNKNOWN for workspace-dependent
  // commands.
  cmd("C120", "pnpm-global-xdg-v11", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/xdg/pnpm/global/v11",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "11.0.0", env: { XDG_DATA_HOME: "/work/xdg" } }),
  cmd("C121", "pnpm-global-xdg-v9", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/xdg/pnpm/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "9.0.0", env: { XDG_DATA_HOME: "/work/xdg" } }),
  cmd("C122", "npm-install-workspace-member-npm6", "L09", "/work/ws-npm/packages/api", "npm install zod", {
    verdict: DET, targetKind: "PROJECT_LOCAL", targetPath: "/work/ws-npm/packages/api/node_modules",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm/packages/api/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.standalone-package", "npm.workspace-ignored-npm6"],
  }, { version: "6.0.0" }),
  cmd("C123", "npm-install-workspace-member-npm7", "L09", "/work/ws-npm/packages/api", "npm install zod", {
    verdict: DET, targetKind: "WORKSPACE", targetPath: "/work/ws-npm/node_modules",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")],
    lockfileEffects: [M("/work/ws-npm/package-lock.json", "WILL_WRITE")],
    ruleIds: ["npm.workspace-member", "npm.install-tree-hoisted"],
  }, { version: "7.0.0" }),
  cmd("C124", "npm-install-workspace-member-missing-version", "L09", "/work/ws-npm/packages/api", "npm install zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    // FIX-R3 (GPT R3 P2-R3-01): the member manifest WILL_WRITE is
    // retained — the missing version gates tree hoisting, not the
    // manifest write. Lockfile stays unlisted: its location (member
    // vs workspace root) IS version-dependent.
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, {}),
  cmd("C125", "npm-workspace-flag-npm6", "L10", "/work/ws-npm2/packages/api", "npm install --workspace @ws/api", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["npm.workspace-version-too-old"],
  }, { version: "6.0.0" }),
  cmd("C126", "npm-install-workspace-member-unsupported-version", "L09", "/work/ws-npm/packages/api", "npm install zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    // FIX-R3 (P2-R3-01, same rule as C124): the manifest write is
    // version-independent — every npm version writes the addressed
    // package.json on install — so the unsupported version leaves
    // the tree UNKNOWN but the member manifest WILL_WRITE stands.
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, { version: "99.99.99" }),

  // --- FIX-R3 (GPT final review R3, 2026-12-10) -----------------------
  // C127: pnpm 10 global store root (P1-R3-01) — the dedicated pnpm 10
  // XDG case. C051–C054/C058 already covered pnpm 10 global installs
  // but their goldens carried the same FIX-R2 error (globalDir
  // itself); all six are retargeted to global/5 alongside C121.
  // C128: npm --prefix to a workspace member with a missing version
  // (P2-R3-01) — the second branch that dropped the determined member
  // manifest write; the --prefix member manifest WILL_WRITE is
  // retained, the tree target stays UNKNOWN.
  cmd("C127", "pnpm-global-xdg-v10", "L23", "/work/ws-pnpm6", "pnpm add -g cowsay", {
    verdict: DET, targetKind: "PNPM_GLOBAL", targetPath: "/work/xdg/pnpm/global/5",
    manifestEffects: [], lockfileEffects: [],
    ruleIds: ["pnpm.global-dirs"],
  }, { version: "10.0.0", env: { XDG_DATA_HOME: "/work/xdg" } }),
  cmd("C128", "npm-prefix-member-missing-version", "L09", "/work/ws-npm", "npm install zod --prefix packages/api", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "WILL_WRITE")], lockfileEffects: [],
    ruleIds: ["npm.prefix-member-unknown"],
  }, {}),

  // --- FIX-R4 (GPT final review R4, 2026-12-10) -----------------------
  // C129–C137: the retained member manifest effect is decided by the
  // COMMAND, not defaulted to WILL_WRITE (P1-R4-01). Only a
  // package-naming install writes the manifest; `npm ci`,
  // `npm update`, and a bare `npm install` only READ it, so their
  // UNKNOWN reports retain the member manifest READ_ONLY. The
  // manifest path itself stays DETERMINATE. Plain local (cwd in the
  // member, C129–C134) and --prefix (C135–C137) branches, each across
  // missing AND unsupported manager versions.
  cmd("C129", "npm-ci-workspace-member-missing-version", "L09", "/work/ws-npm/packages/api", "npm ci", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, {}),
  cmd("C130", "npm-update-workspace-member-missing-version", "L09", "/work/ws-npm/packages/api", "npm update zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, {}),
  cmd("C131", "npm-bare-install-workspace-member-missing-version", "L09", "/work/ws-npm/packages/api", "npm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, {}),
  cmd("C132", "npm-ci-workspace-member-unsupported-version", "L09", "/work/ws-npm/packages/api", "npm ci", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, { version: "99.99.99" }),
  cmd("C133", "npm-update-workspace-member-unsupported-version", "L09", "/work/ws-npm/packages/api", "npm update zod", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, { version: "99.99.99" }),
  cmd("C134", "npm-bare-install-workspace-member-unsupported-version", "L09", "/work/ws-npm/packages/api", "npm install", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.local-member-unknown"],
  }, { version: "99.99.99" }),
  cmd("C135", "npm-ci-prefix-member-missing-version", "L09", "/work/ws-npm", "npm ci --prefix packages/api", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.prefix-member-unknown"],
  }, {}),
  cmd("C136", "npm-update-prefix-member-missing-version", "L09", "/work/ws-npm", "npm update zod --prefix packages/api", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.prefix-member-unknown"],
  }, {}),
  cmd("C137", "npm-bare-install-prefix-member-missing-version", "L09", "/work/ws-npm", "npm install --prefix packages/api", {
    verdict: UNK, targetKind: "UNKNOWN",
    manifestEffects: [M("/work/ws-npm/packages/api/package.json", "READ_ONLY")], lockfileEffects: [],
    ruleIds: ["npm.prefix-member-unknown"],
  }, {}),
];

// ---------------------------------------------------------------------------
// Writer + corpus self-checks (counts only; values are the oracle's).
// ---------------------------------------------------------------------------

const LAYOUT_BY_ID = new Map(LAYOUTS.map((l) => [l.id, l]));

for (const c of COMMANDS) {
  const layout = LAYOUT_BY_ID.get(c.layoutId);
  if (layout === undefined) {
    throw new Error(`${c.fixtureId}: unknown layout ${c.layoutId}`);
  }
  // FIX-R1: the golden label also carries the derived `paths` and
  // `directoryEffects` (see the derivation helpers above). They are
  // computed here, at generation time, from the layout + command +
  // declared expected label — the written JSON is the oracle record
  // the verifier compares against.
  const idx = layoutIndex(layout);
  const expected = {
    ...c.expected,
    paths: derivePaths(c, layout, idx),
    directoryEffects: deriveDirectoryEffects(c, layout, idx),
  };
  writeJson(COMMANDS_DIR, `${c.fixtureId}-${c.slug}.json`, {
    schemaVersion: "installscope.fixture-command/v1",
    fixtureId: c.fixtureId,
    layoutId: c.layoutId,
    input: {
      schemaVersion: "installscope.input/v1",
      cwd: c.cwd,
      command: c.command,
      shellDialect: c.dialect,
      platform: "linux",
      ...(c.version !== undefined ? { managerVersion: c.version } : {}),
      environment: c.env,
    },
    expected,
  });
}

function fail(message) {
  console.error(`generate-corpus: ${message}`);
  process.exit(1);
}

if (LAYOUTS.length !== 45) fail(`expected 45 layouts, got ${LAYOUTS.length}`);
if (COMMANDS.length !== 137) fail(`expected 137 commands, got ${COMMANDS.length}`);
const supported = COMMANDS.filter((c) => c.expected.verdict === DET);
const ambiguous = COMMANDS.filter((c) => c.expected.verdict === UNK);
if (supported.length !== 93) fail(`expected 93 supported, got ${supported.length}`);
if (ambiguous.length !== 44) fail(`expected 44 ambiguous, got ${ambiguous.length}`);
const byManager = { npm: 0, pnpm: 0, uv: 0 };
for (const c of supported) {
  const manager = c.command.split(" ")[0];
  byManager[manager] = (byManager[manager] ?? 0) + 1;
}
if (byManager.npm !== 32 || byManager.pnpm !== 31 || byManager.uv !== 30) {
  fail(`expected supported split npm 32 / pnpm 31 / uv 30, got ${JSON.stringify(byManager)}`);
}
const pilot = COMMANDS.filter((c) => c.pilot);
const pilotSupported = pilot.filter((c) => c.expected.verdict === DET);
const pilotAmbiguous = pilot.filter((c) => c.expected.verdict === UNK);
if (pilot.length !== 20 || pilotSupported.length !== 15 || pilotAmbiguous.length !== 5) {
  fail(`expected pilot 15 supported + 5 ambiguous (20), got ${pilotSupported.length} + ${pilotAmbiguous.length}`);
}
const pilotLayouts = new Set(pilot.map((c) => c.layoutId));
if (pilotLayouts.size !== 12) {
  fail(`expected pilot to span 12 layouts, got ${pilotLayouts.size} (${[...pilotLayouts].sort().join(", ")})`);
}
const layoutIds = new Set(LAYOUTS.map((l) => l.id));
for (let i = 1; i <= 45; i++) {
  if (!layoutIds.has(`L${String(i).padStart(2, "0")}`)) fail(`missing layout L${String(i).padStart(2, "0")}`);
}
for (let i = 1; i <= 137; i++) {
  const id = `C${String(i).padStart(3, "0")}`;
  if (!COMMANDS.some((c) => c.fixtureId === id)) fail(`missing command ${id}`);
}

writeJson(HERE, "pilot.json", {
  description:
    "S0 pilot subset (PROJECT_BOOK §13.2; IMPLEMENTATION_PLAN §2.4/§5 P044-T011): 12 layouts / 20 commands — 15 supported (exact match required) + 5 ambiguous (UNKNOWN required). The verifier reports this subset separately and stops the gate on failure.",
  layouts: [...pilotLayouts].sort(),
  supported: pilotSupported.map((c) => c.fixtureId).sort(),
  ambiguous: pilotAmbiguous.map((c) => c.fixtureId).sort(),
});

console.log(
  `generate-corpus: wrote ${LAYOUTS.length} layouts + ${COMMANDS.length} commands ` +
    `(supported ${supported.length} = npm ${byManager.npm} / pnpm ${byManager.pnpm} / uv ${byManager.uv}; ` +
    `ambiguous ${ambiguous.length}; pilot ${pilotSupported.length}+${pilotAmbiguous.length} over ${pilotLayouts.size} layouts)`,
);
