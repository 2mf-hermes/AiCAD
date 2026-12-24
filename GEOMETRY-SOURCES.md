# Geometry library source and replacement — AiCAD 0.4.4

AiCAD uses `replicad-opencascadejs` 1.2.1, a single-threaded WebAssembly build of Open CASCADE Technology (OCCT), under GNU LGPL 2.1 with the OCCT exception where applicable. AiCAD's own source remains MIT. See `THIRD-PARTY-NOTICES.txt` for the complete licenses and copyrights, including OCCT, FreeType, RapidJSON, runtime code and the bundled font.

The library is distributed without changes by AiCAD. It is not represented as a locally rebuilt C++ binary. Upstream configuration generation and the shipped WASM have been checked against the locked npm package. Exact binary reproduction depends on upstream tooling and caches; it is not required to replace the library.

## Obtain and verify the sources

At <https://github.com/2mf-hermes/AiCAD/releases/tag/v0.4.4>, download:

- The AiCAD source archive for tag `v0.4.4` (or clone that tag). This is the application source required to rebuild the combined executable.
- `AiCAD-Geometry-Sources-0.4.4.zip`: full upstream source archives for replicad, opencascade.js, OCCT, RapidJSON and FreeType, plus the build and license documents. Their upstream build files and wrappers are preserved.
- `SHA256SUMS.txt` and `THIRD-PARTY-NOTICES.txt`.

Compare SHA-256 values with `SHA256SUMS.txt`. The source kit's `CONTENTS.json` lists hashes for every included file. `geometry-sources.json` records all source commits, archive checksums, the original WASM checksum, and the upstream single-threaded build image digest. Source archives preserve upstream tests and documentation when part of the corresponding source; they contain no AiCAD internal acceptance records.

```powershell
Get-FileHash .\AiCAD-Geometry-Sources-0.4.4.zip -Algorithm SHA256
Expand-Archive .\AiCAD-Geometry-Sources-0.4.4.zip .\geometry-sources
```

## Rebuild or modify the library

For Linux AMD64, the pinned upstream image is:

```text
ghcr.io/taucad/opencascade.js@sha256:dea5b58a92f8a44a5ffbdf6c1a04349217f6b939a9876a0a5f46822bd308d36b
```

It contains the single-threaded OCCT build and the binding toolchain. Extract `replicad.tar.gz` and use its `packages/replicad-opencascadejs` directory. Install `ytt` (Carvel), use `npm run generateConfig` there, then run the pinned image against the generated configuration from a Linux shell:

```sh
cd packages/replicad-opencascadejs
npm run generateConfig
cd build-config
docker run --rm -v "$PWD:/src" -u "$(id -u):$(id -g)" \
  ghcr.io/taucad/opencascade.js@sha256:dea5b58a92f8a44a5ffbdf6c1a04349217f6b939a9876a0a5f46822bd308d36b \
  link custom_build_single.yml
```

The output is `replicad_single.js`, `replicad_single.wasm` and `replicad_single.d.ts`. This route rebuilds the bindings against the image's compiled OCCT. To modify OCCT or other C++ library sources themselves, extract `opencascadejs.tar.gz`. Its `DEPS.json` pins the supplied OCCT, RapidJSON and FreeType commits, and its `Dockerfile`, `scripts/clone-deps.sh`, `scripts/build-wasm.sh`, `MAINTAINER.md`, lockfiles and build targets provide the full upstream build procedure. Extract the supplied dependency archives for reference and apply your changes to the matching dependency checkouts before the upstream compile stage. Keep the upstream notices and mark any changed sources.

A full image build uses the `final-single` target, from the extracted opencascade.js root:

```sh
docker build --target final-single -t aicad-occt-modified .
```

The Dockerfile pins Emscripten 6.0.5 and its base image digest. It downloads operating system tools and locked compiler/binding dependencies; this full build requires network access, disk and memory for C++ compilation. For a changed dependency fork, update `DEPS.json` to your fork's commit, or edit the dependency preparation stage to copy your changed source before compilation. Use `aicad-occt-modified` in the binding command instead of the pinned upstream image. Docker is needed for this upstream build route, not to run AiCAD. The supplied sources and scripts are the preferred form for making changes; the pinned image is a convenience, not a substitute for source.

## Replace the library in AiCAD

On Windows, use Node.js 22 or later, Go 1.23.5 or later, and PowerShell. Extract or check out AiCAD `v0.4.4` into a separate build directory. Run `npm ci` first, then copy your compatible rebuilt library into its installed package:

```powershell
npm ci
Copy-Item .\modified\replicad_single.js node_modules\replicad-opencascadejs\dist\replicad_single.js
Copy-Item .\modified\replicad_single.wasm node_modules\replicad-opencascadejs\dist\replicad_single.wasm
Copy-Item .\modified\replicad_single.d.ts node_modules\replicad-opencascadejs\dist\replicad_single.d.ts
npm run typecheck
powershell -ExecutionPolicy Bypass -File build.ps1 -Version 0.4.4
```

Do not run `npm ci` again after replacement: it restores the locked package. `build.ps1` rebuilds the web bundle and embeds the replacement WASM into `dist-exe/AiCad.exe`, preserving the manifest and icon. Vite resolves the new WASM asset name; there is no runtime signature or fixed asset-hash restriction. Changes to the binding API may require matching changes to the TypeScript client. Keep a backup of the original executable and test the replacement on copies of projects with an isolated profile. Replacing the WASM does not require modifying user settings or stored project files.

You may modify the LGPL library for your own use and reverse engineer this application to debug those modifications. AiCAD imposes no additional restriction on those rights. The source-kit packager verifies the original release's WASM hash; if you redistribute a modified build, update its source manifest and provide the corresponding changed source and notices.

## Maintainer delivery

Run `node scripts/licenses.mjs` after installing the lockfile, then `node scripts/source-kit.mjs`. An optional first argument supplies a directory containing the five archives with the names from `geometry-sources.json`; cached files are still checked. Both commands stop on missing or mismatched inputs.

The release script requires a clean, committed tree, a matching version and a tag pointing at that commit. It attaches the source kit and notices beside the executable. `-PrepareOnly` builds and checks the files without pushing or creating a release. Verify all files before publication; a private local source kit is not public delivery. Retain the corresponding materials for each released binary, including earlier versions.
