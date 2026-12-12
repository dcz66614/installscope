# Third-Party Notices

InstallScope is MIT-licensed (see `LICENSE`). This file lists every
third-party package in the frozen dependency tree, with the exact
version locked in `package-lock.json` (lockfileVersion 3) and its license.

How this list was produced (P044-T013, freeze): every entry is taken
from `package-lock.json` (`packages.<path>.license` / `.version`).
Licenses were cross-checked against the installed
`node_modules/<pkg>/package.json` files: 94 packages are installed on
this platform and all 94 match the lockfile exactly (0 mismatches).
The remaining 51 entries are optional platform-specific binaries
(esbuild / rollup per-platform packages and `fsevents`) that npm does
not install on linux-x64; for those the lockfile license is the
source, as the lockfile was silent nowhere (every entry carries a
license). No registry lookup was needed.

All licenses below are permissive and MIT-compatible. No copyleft
(GPL/LGPL/AGPL), proprietary, or unknown license is present.
`caniuse-lite` is CC-BY-4.0 (data, not code).

## Direct dependencies

| Package | Version | License |
|---|---|---|
| minimatch | 9.0.9 | ISC |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| smol-toml | 1.9.1 | BSD-3-Clause |
| yaml | 2.9.1 | ISC |
| @playwright/test | 1.65.2 | Apache-2.0 |
| @types/node | 24.19.4 | MIT |
| @types/react | 19.3.3 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @vitejs/plugin-react | 5.2.0 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| vite | 7.3.8 | MIT |
| vitest | 5.1.2 | MIT |

## Transitive dependencies (full lockfile, 145 packages including the direct ones above)

| Package | Version | License |
|---|---|---|
| @babel/code-frame | 7.29.17 | MIT |
| @babel/compat-data | 7.29.17 | MIT |
| @babel/core | 7.29.17 | MIT |
| @babel/generator | 7.29.17 | MIT |
| @babel/helper-compilation-targets | 7.29.17 | MIT |
| @babel/helper-globals | 7.29.17 | MIT |
| @babel/helper-module-imports | 7.29.17 | MIT |
| @babel/helper-module-transforms | 7.29.17 | MIT |
| @babel/helper-plugin-utils | 7.29.17 | MIT |
| @babel/helper-string-parser | 7.29.17 | MIT |
| @babel/helper-validator-identifier | 7.29.17 | MIT |
| @babel/helper-validator-option | 7.29.17 | MIT |
| @babel/helpers | 7.29.17 | MIT |
| @babel/parser | 7.29.18 | MIT |
| @babel/plugin-transform-react-jsx-self | 7.29.7 | MIT |
| @babel/plugin-transform-react-jsx-source | 7.29.7 | MIT |
| @babel/template | 7.29.17 | MIT |
| @babel/traverse | 7.29.18 | MIT |
| @babel/types | 7.29.18 | MIT |
| @esbuild/aix-ppc64 | 0.28.2 | MIT |
| @esbuild/android-arm | 0.28.2 | MIT |
| @esbuild/android-arm64 | 0.28.2 | MIT |
| @esbuild/android-x64 | 0.28.2 | MIT |
| @esbuild/darwin-arm64 | 0.28.2 | MIT |
| @esbuild/darwin-x64 | 0.28.2 | MIT |
| @esbuild/freebsd-arm64 | 0.28.2 | MIT |
| @esbuild/freebsd-x64 | 0.28.2 | MIT |
| @esbuild/linux-arm | 0.28.2 | MIT |
| @esbuild/linux-arm64 | 0.28.2 | MIT |
| @esbuild/linux-ia32 | 0.28.2 | MIT |
| @esbuild/linux-loong64 | 0.28.2 | MIT |
| @esbuild/linux-mips64el | 0.28.2 | MIT |
| @esbuild/linux-ppc64 | 0.28.2 | MIT |
| @esbuild/linux-riscv64 | 0.28.2 | MIT |
| @esbuild/linux-s390x | 0.28.2 | MIT |
| @esbuild/linux-x64 | 0.28.2 | MIT |
| @esbuild/netbsd-arm64 | 0.28.2 | MIT |
| @esbuild/netbsd-x64 | 0.28.2 | MIT |
| @esbuild/openbsd-arm64 | 0.28.2 | MIT |
| @esbuild/openbsd-x64 | 0.28.2 | MIT |
| @esbuild/openharmony-arm64 | 0.28.2 | MIT |
| @esbuild/sunos-x64 | 0.28.2 | MIT |
| @esbuild/win32-arm64 | 0.28.2 | MIT |
| @esbuild/win32-ia32 | 0.28.2 | MIT |
| @esbuild/win32-x64 | 0.28.2 | MIT |
| @jridgewell/gen-mapping | 0.3.13 | MIT |
| @jridgewell/remapping | 2.3.5 | MIT |
| @jridgewell/resolve-uri | 3.1.3 | MIT |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT |
| @jridgewell/trace-mapping | 0.3.31 | MIT |
| @playwright/test | 1.65.2 | Apache-2.0 |
| @rolldown/pluginutils | 1.0.0-rc.3 | MIT |
| @rollup/rollup-android-arm-eabi | 4.70.2 | MIT |
| @rollup/rollup-android-arm64 | 4.70.2 | MIT |
| @rollup/rollup-android-x64 | 4.70.2 | MIT |
| @rollup/rollup-darwin-arm64 | 4.70.2 | MIT |
| @rollup/rollup-darwin-x64 | 4.70.2 | MIT |
| @rollup/rollup-freebsd-arm64 | 4.70.2 | MIT |
| @rollup/rollup-freebsd-x64 | 4.70.2 | MIT |
| @rollup/rollup-linux-arm-gnueabihf | 4.70.2 | MIT |
| @rollup/rollup-linux-arm-musleabihf | 4.70.2 | MIT |
| @rollup/rollup-linux-arm64-gnu | 4.70.2 | MIT |
| @rollup/rollup-linux-arm64-musl | 4.70.2 | MIT |
| @rollup/rollup-linux-loong64-gnu | 4.70.2 | MIT |
| @rollup/rollup-linux-loong64-musl | 4.70.2 | MIT |
| @rollup/rollup-linux-ppc64-gnu | 4.70.2 | MIT |
| @rollup/rollup-linux-ppc64-musl | 4.70.2 | MIT |
| @rollup/rollup-linux-riscv64-gnu | 4.70.2 | MIT |
| @rollup/rollup-linux-riscv64-musl | 4.70.2 | MIT |
| @rollup/rollup-linux-s390x-gnu | 4.70.2 | MIT |
| @rollup/rollup-linux-x64-gnu | 4.70.2 | MIT |
| @rollup/rollup-linux-x64-musl | 4.70.2 | MIT |
| @rollup/rollup-openbsd-x64 | 4.70.2 | MIT |
| @rollup/rollup-openharmony-arm64 | 4.70.2 | MIT |
| @rollup/rollup-win32-arm64-msvc | 4.70.2 | MIT |
| @rollup/rollup-win32-ia32-msvc | 4.70.2 | MIT |
| @rollup/rollup-win32-x64-gnu | 4.70.2 | MIT |
| @rollup/rollup-win32-x64-msvc | 4.70.2 | MIT |
| @types/babel__core | 7.20.5 | MIT |
| @types/babel__generator | 7.27.0 | MIT |
| @types/babel__template | 7.4.4 | MIT |
| @types/babel__traverse | 7.28.0 | MIT |
| @types/chai | 5.2.3 | MIT |
| @types/deep-eql | 4.0.2 | MIT |
| @types/estree | 1.0.11 | MIT |
| @types/node | 24.19.4 | MIT |
| @types/react | 19.3.3 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @vitejs/plugin-react | 5.2.0 | MIT |
| @vitest/mocker | 5.1.2 | MIT |
| @vitest/spy | 5.1.2 | MIT |
| assertion-error | 2.0.1 | MIT |
| balanced-match | 1.0.2 | MIT |
| baseline-browser-mapping | 2.11.43 | Apache-2.0 |
| brace-expansion | 2.1.8 | MIT |
| browserslist | 4.29.6 | MIT |
| caniuse-lite | 1.0.30001832 | CC-BY-4.0 |
| chai | 6.3.0 | MIT |
| convert-source-map | 2.0.0 | MIT |
| csstype | 3.2.4 | MIT |
| debug | 4.4.3 | MIT |
| electron-to-chromium | 1.5.505 | ISC |
| es-module-lexer | 2.3.2 | MIT |
| esbuild | 0.28.2 | MIT |
| escalade | 3.2.0 | MIT |
| estree-walker | 3.0.3 | MIT |
| expect-type | 1.4.0 | Apache-2.0 |
| fdir | 6.5.0 | MIT |
| fsevents | 2.3.3 | MIT |
| gensync | 1.0.0-beta.2 | MIT |
| js-tokens | 4.0.0 | MIT |
| jsesc | 3.1.0 | MIT |
| json5 | 2.2.3 | MIT |
| lru-cache | 5.1.1 | ISC |
| magic-string | 1.4.5 | MIT |
| minimatch | 9.0.9 | ISC |
| ms | 2.1.3 | MIT |
| nanoid | 3.3.20 | MIT |
| node-releases | 2.0.68 | MIT |
| obug | 3.0.0 | MIT |
| picocolors | 1.1.1 | ISC |
| picomatch | 4.0.7 | MIT |
| playwright | 1.65.2 | Apache-2.0 |
| playwright-core | 1.65.2 | Apache-2.0 |
| postcss | 8.5.34 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| react-refresh | 0.18.0 | MIT |
| rollup | 4.70.2 | MIT |
| scheduler | 0.28.0 | MIT |
| semver | 6.3.2 | ISC |
| smol-toml | 1.9.1 | BSD-3-Clause |
| source-map-js | 1.3.0 | BSD-3-Clause |
| std-env | 4.3.0 | MIT |
| tinybench | 6.2.5 | MIT |
| tinyexec | 1.5.1 | MIT |
| tinyglobby | 0.2.17 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| undici-types | 7.24.6 | MIT |
| update-browserslist-db | 1.4.0 | MIT |
| vite | 7.3.8 | MIT |
| vitest | 5.1.2 | MIT |
| why-is-node-running | 3.2.1 | MIT |
| yallist | 3.1.1 | ISC |
| yaml | 2.9.1 | ISC |

License totals across the 145 packages: MIT 129, Apache-2.0 6,
ISC 7, BSD-3-Clause 2, CC-BY-4.0 1 (caniuse-lite data).
