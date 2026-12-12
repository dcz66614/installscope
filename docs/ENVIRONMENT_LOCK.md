# P044 InstallScope — Environment Lock (T001)

Measured on the build VM on **2026-12-09** (GMT). This file records the
environment the skeleton was built and verified in. If any value below
changes, re-run `npm ci`, `npm run typecheck` and `npm run build` before
trusting later results.

## Operating system / hardware

| Fact | Measured value |
|---|---|
| OS | Ubuntu 24.04.5 LTS (Noble Numbat), kernel 7.0.0-56-generic |
| CPU | AMD EPYC 9D25 126-Core Processor, 4 vCPU (1 socket, 4 cores, 1 thread/core) |
| RAM | 7,997 MiB total; ~334 MiB available at measurement time (VM under memory pressure — see note) |
| Swap | 1.0 GiB (426 MiB used at measurement time) |
| Disk | /home/hatch: 150 GiB total, 99 GiB used, **51 GiB free** (67% used) |
| Platform / arch | `linux x64` (`node -p "process.platform + ' ' + process.arch"`) |

**Memory note:** at measurement time only ~135 MiB was free and ~334 MiB
available, with swap in use. Builds still pass, but if `vite build` or
`vitest` later fails with an out-of-memory error, check `free -m` first —
it is an environment condition, not a code defect.

## Toolchain

| Tool | Version | Source |
|---|---|---|
| Node.js | v24.22.1 | `node --version` |
| npm | 10.9.4 | `npm --version` |
| git | 2.43.0 | `git --version` |
| Python | 3.12.3 | `python3 --version` (present; the product does not need Python at runtime) |
| pnpm | 10.16.1 (global install, **not on PATH**) | `npm ls -g`; `which pnpm` finds nothing. Present only as a global npm package — never spawned by the product (plan §8.3 ban) |
| uv | not installed | `which uv` finds nothing — correct; uv is only a parsed command target, never executed |

## Browsers (Playwright, record only — no browsers installed by T001)

| Fact | Measured value |
|---|---|
| System Chrome / Firefox | none in `/usr/bin` |
| Playwright browser cache | `~/.cache/ms-playwright/` already contains `chromium-1228`, `chromium-1248`, `chromium-1254`, `chromium-1255`, matching `chromium_headless_shell-*` builds and `ffmpeg-1011`/`ffmpeg-1013` |
| Playwright CLI | `npx --no-install playwright --version` reports **1.65.2** |
| Action taken | **none** — no `npx playwright install` was run; T011 verifies the cached build matches `@playwright/test` 1.65.2 before relying on it |

## Locked dependency versions

Locked in `package-lock.json` (SHA-256 in the T001 handoff). Major lines
follow IMPLEMENTATION_PLAN §7; exact versions were chosen by T001 from the
live registry on 2026-12-09:

| Dependency | Locked version | License (checked before adding) | Role |
|---|---|---|---|
| typescript | 5.9.3 | Apache-2.0 | dev — plan §7 requires 5.x (latest 7.0.2 deliberately NOT used) |
| vite | 7.3.8 | MIT | dev — plan §7 requires 7.x (latest 8.4.2 deliberately NOT used) |
| react | 19.3.1 | MIT | prod UI |
| react-dom | 19.3.1 | MIT | prod UI |
| vitest | 5.1.2 | MIT | dev — peer vite `^6.4.0 \|\| ^7.0.0 \|\| ^8.0.0`, compatible with Vite 7 |
| @playwright/test | 1.65.2 | Apache-2.0 | dev — matches cached browser builds |
| @vitejs/plugin-react | 5.2.0 | MIT | dev — v6 requires Vite 8, so 5.2.0 is the newest compatible with Vite 7 |
| @types/react | 19.3.3 | MIT | dev |
| @types/react-dom | 19.3.0 | MIT | dev |
| @types/node | 24.x | MIT | dev — matches Node 24 |
| yaml | 2.9.1 | ISC | prod — YAML parsing (`pnpm-workspace.yaml`) |
| smol-toml | 1.9.1 | BSD-3-Clause | prod — TOML parsing (`pyproject.toml`) |
| minimatch | 9.0.9 | ISC | prod — workspace glob matching; 9.x kept deliberately because minimatch 10+ changed license to BlueOak-1.0.0 |

All licenses above are MIT-compatible permissive licenses. No dependency
requires payment, an account, or network access at runtime. The product
itself must never access the network (plan §8.3); npm registry access was
used only at build time to install these declared dependencies.

## Verification performed by T001

- `npm install` (from `package.json`, generated `package-lock.json`) — exit 0
- `npm ci` in a clean copy of `source/` (no `node_modules`) — exit 0
- `npm run build` (`tsc --noEmit && vite build`) — exit 0
- `npm run typecheck` (`tsc --noEmit`) — exit 0
- `npm test` (`vitest run`, 1 skeleton smoke test) — exit 0

`npm run verify:fixtures` / `npm run verify:release` are intentionally
unimplemented stubs (owned by T011 / T013) and exit 1 with a clear message.
