// P044-T011: InstallScope end-to-end tests (Playwright, offline, local page only).
//
// The app is a static viewer served by `vite preview` on 127.0.0.1:4173
// (see playwright.config.ts). No network is expected: every request
// must stay on that origin (or be a data: URL); the offline guard below
// fails the test on any other request.
//
// Flows covered:
//   1. DETERMINATE default preset + preset switching (target path follows).
//   2. UNKNOWN preset (compound shell command) — no determinate target.
//   3. JSON import of a CLI-produced DETERMINATE report (uv add).
//   4. JSON import of a CLI-produced UNKNOWN report (compound shell).
//   5. JSON import rejection of an invalid file.
//   6. HTML report export (CLI `report --format html`): verdict + target
//      present, no <script>, no external resource.
//   7. Typing a custom command into the input bar (R03, T012 review
//      P3-4): the typed command is offered as a preset match, applying
//      it switches command + layout and the rendered target updates.
//      (The UI is a static viewer — it cannot analyze an arbitrary
//      command in the browser — so the target updates via the
//      preset-match apply flow, which is the input→rendering wiring
//      this test covers.)
//
// The CLI-produced reports in (3)/(4)/(6) are generated once in beforeAll
// by materializing the frozen golden layouts L25 (uv project) into a temp
// dir and running the real CLI binary against it — so the imported JSON
// is exactly what `installscope analyze --format json` emits, not a
// hand-written fixture.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";

const SOURCE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURES = join(SOURCE_ROOT, "tests", "fixtures");
const CLI = join(SOURCE_ROOT, "bin", "installscope.js");

const E2E_TMP = mkdtempSync(join(tmpdir(), "installscope-e2e-"));
const UV_REPORT = join(E2E_TMP, "uv-add-report.json");
const UNKNOWN_REPORT = join(E2E_TMP, "compound-unknown-report.json");
const UV_HTML = join(E2E_TMP, "uv-add-report.html");
const INVALID_JSON = join(E2E_TMP, "invalid.json");

let uvTargetPath = "";

function runCli(args: string[]): void {
  execFileSync(process.execPath, [CLI, ...args], {
    cwd: SOURCE_ROOT,
    encoding: "utf8",
    stdio: "pipe",
  });
}

// Minimal layout materializer (same conventions as scripts/verify-fixtures.mjs:
// null = directory, "SYMLINK:<target>" = symlink, keys starting "../" escape
// the layout root but stay inside the temp tree).
function materializeLayout(layoutId: string, destRoot: string, rootDir: string): string {
  const layout = JSON.parse(
    readFileSync(join(FIXTURES, "layouts", `${layoutId}.json`), "utf8"),
  ) as { layoutId: string; files: Record<string, string | null> };
  const layoutRoot = join(destRoot, rootDir);
  for (const [rel, content] of Object.entries(layout.files)) {
    if (typeof content === "string" && content.startsWith("SYMLINK:")) continue;
    const target = join(layoutRoot, ...rel.split("/"));
    if (content === null) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, content.split("/work/").join(`${destRoot}/`), "utf8");
    }
  }
  for (const [rel, content] of Object.entries(layout.files)) {
    if (typeof content !== "string" || !content.startsWith("SYMLINK:")) continue;
    const linkPath = join(layoutRoot, ...rel.split("/"));
    const rawTarget = content.slice("SYMLINK:".length);
    const target = rawTarget.startsWith("/work/")
      ? join(destRoot, rawTarget.replace("/work/", ""))
      : join(layoutRoot, ...rawTarget.split("/"));
    mkdirSync(join(linkPath, ".."), { recursive: true });
    if (!existsSync(linkPath)) symlinkSync(target, linkPath, "dir");
  }
  return layoutRoot;
}

test.beforeAll(() => {
  const work = join(E2E_TMP, "work");
  const pyProj = materializeLayout("L25-uv-project", work, "py-proj");
  runCli([
    "analyze",
    "--cwd",
    pyProj,
    "--command",
    "uv add ruff",
    "--format",
    "json",
    "--out",
    UV_REPORT,
  ]);
  runCli([
    "analyze",
    "--cwd",
    pyProj,
    "--command",
    "cd packages/api && pnpm add zod",
    "--format",
    "json",
    "--out",
    UNKNOWN_REPORT,
  ]);
  runCli(["report", "--input", UV_REPORT, "--format", "html", "--out", UV_HTML]);
  writeFileSync(INVALID_JSON, "{ this is not a report }\n", "utf8");
  const uvReport = JSON.parse(readFileSync(UV_REPORT, "utf8")) as {
    verdict: string;
    targetPath: string;
  };
  expect(uvReport.verdict).toBe("DETERMINATE");
  uvTargetPath = uvReport.targetPath;
});

// Offline guard: no request may leave the local preview origin.
let offOriginRequests: string[] = [];
test.beforeEach(async ({ page }) => {
  offOriginRequests = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith("http://127.0.0.1:4173") && !url.startsWith("data:")) {
      offOriginRequests.push(url);
    }
  });
  await page.goto("/");
});
test.afterEach(() => {
  expect(offOriginRequests, "no request left the local origin").toEqual([]);
});

test("DETERMINATE default preset renders the workspace target", async ({ page }) => {
  await expect(page.locator(".verdict")).toContainText("DETERMINATE");
  await expect(page.getByTestId("landing-target-path")).toHaveText(
    "/work/repo/node_modules/.pnpm",
  );
  await expect(page.locator("#input-command")).toHaveValue("pnpm add zod");
});

test("preset switching changes the rendered target", async ({ page }) => {
  await page
    .getByRole("button", { name: "uv project dependency — uv add ruff" })
    .click();
  await expect(page.locator(".verdict")).toContainText("DETERMINATE");
  await expect(page.getByTestId("landing-target-path")).toHaveText("/work/pyproj/.venv");

  await page
    .getByRole("button", { name: "npm global install — npm install -g" })
    .click();
  await expect(page.getByTestId("landing-target-path")).toHaveText(
    "/home/user/.npm-global/lib/node_modules",
  );

  await page
    .getByRole("button", { name: "uv tool install — isolated user tool" })
    .click();
  await expect(page.getByTestId("landing-target-path")).toHaveText(
    "/home/user/.local/share/uv/tools/ruff",
  );
});

test("UNKNOWN preset renders no determinate target", async ({ page }) => {
  await page
    .getByRole("button", { name: "Compound shell command — UNKNOWN" })
    .click();
  await expect(page.locator(".verdict")).toContainText("UNKNOWN");
  await expect(page.locator(".verdict")).toContainText("no determinate install target");
  await expect(page.getByTestId("landing-target-unresolved")).toBeVisible();
  await expect(page.getByTestId("landing-target-path")).toHaveCount(0);
});

test("JSON import renders a CLI-produced DETERMINATE report", async ({ page }) => {
  await page.setInputFiles('input[aria-label="Choose a JSON report file"]', UV_REPORT);
  await expect(page.getByText("Loaded: uv-add-report.json")).toBeVisible();
  await expect(page.getByText("Imported report: uv-add-report.json")).toBeVisible();
  await expect(page.locator(".verdict")).toContainText("DETERMINATE");
  await expect(page.getByTestId("landing-target-path")).toHaveText(uvTargetPath);
});

test("JSON import renders a CLI-produced UNKNOWN report", async ({ page }) => {
  await page.setInputFiles(
    'input[aria-label="Choose a JSON report file"]',
    UNKNOWN_REPORT,
  );
  await expect(page.getByText("Loaded: compound-unknown-report.json")).toBeVisible();
  await expect(page.locator(".verdict")).toContainText("UNKNOWN");
  await expect(page.getByTestId("landing-target-unresolved")).toBeVisible();
  await expect(page.getByTestId("landing-target-path")).toHaveCount(0);
});

test("JSON import rejects an invalid file", async ({ page }) => {
  await page.setInputFiles('input[aria-label="Choose a JSON report file"]', INVALID_JSON);
  await expect(page.getByRole("alert")).toContainText("Import failed");
  // The default DETERMINATE preset stays rendered after a rejected import.
  await expect(page.locator(".verdict")).toContainText("DETERMINATE");
});

test("typing a custom command into the input bar updates the rendered target", async ({
  page,
}) => {
  // Default preset is pnpm add zod → /work/repo/node_modules/.pnpm.
  await expect(page.getByTestId("landing-target-path")).toHaveText(
    "/work/repo/node_modules/.pnpm",
  );
  // Type a different command by hand (not a preset-button click). The
  // diagram's Command step follows the typed text immediately.
  await page.locator("#input-command").fill("uv add ruff");
  await expect(page.locator(".diagram-step").first()).toContainText("uv add ruff");
  // The typed command matches another preset, so the UI offers to apply
  // it; applying switches command + layout and the rendered target.
  await expect(
    page.getByText("This command matches the preset"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Apply preset (switch command + layout)" })
    .click();
  await expect(page.locator(".verdict")).toContainText("DETERMINATE");
  await expect(page.getByTestId("landing-target-path")).toHaveText(
    "/work/pyproj/.venv",
  );
  await expect(page.locator("#input-command")).toHaveValue("uv add ruff");
});

test("HTML report export contains verdict and target, no script", () => {
  const html = readFileSync(UV_HTML, "utf8");
  expect(html).toContain("<!DOCTYPE html>");
  expect(html).toContain("DETERMINATE");
  expect(html).toContain(uvTargetPath);
  expect(html.toLowerCase()).not.toContain("<script");
  expect(html.toLowerCase()).not.toContain("<link");
  expect(html).not.toContain("http://");
  expect(html).not.toContain("https://");
  expect(html).not.toContain("src=");
});
