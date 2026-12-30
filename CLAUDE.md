# eml-lint

Linter for email messages. One engine (`src/lint.ts`) with three outputs: the command line tool, the Node.js module, and the web page in `web/`.

## Rules of the project

- A finding always cites an RFC paragraph. There are no findings without one.
- Never write an RFC quote, section or paragraph number from memory. Read `https://www.rfc-editor.org/rfc/rfcXXXX.txt` (cached in `.rfc-cache/` by the citation build), put the quote in `rules/catalog.txt`, and run `npm run citations`. The build finds the section and paragraph.
- MUST and grammar are errors, obsolete syntax included. SHOULD is a warning.
- One cause gives one finding. Problems that repeat in a message are reported once with `reportRepeated`.
- The package has no runtime dependencies, and everything except `src/index.ts` and `src/cli.ts` has to run in a browser (`tsconfig.core.json` checks it).
- The web page makes no network requests. Its security policy enforces that, for the worker too, which is why the worker is started from a blob. Keep it that way.

## Layout

- `rules/catalog.txt`: every rule with its quote. `src/rfc/catalog.ts` is generated from it.
- `src/reader/`: the lossless parser. All text is a "binary string", one character per byte, so an index is a byte offset.
- `src/grammar/`: dates, addresses, parameters, encoded-words, tag lists
- `src/rules/`: the checks, one file per group. `src/dkim/`: DKIM and ARC verification.
- `web/`: built by `scripts/build-web.js` into `site/`, deployed to GitHub Pages on every push to `main`

## Tests

- `npm test`: unit and command line tests. A new rule needs a case in `test/rules/`: a message that breaks only this rule, and a near miss that is clean. A test fails if a rule has none.
- `npm run test:e2e`: the web page, with Playwright. `ALL_BROWSERS=1` adds Firefox and WebKit.
- `npm run test:corpus`: 12,761 messages, about 10 seconds, needs Node.js 22.15. When counts change, check that the change is meant, then run it with `-- --update` and commit `test/corpus-baseline.json`.
- `npm run fuzz`: damaged messages

## Executables

`npm run build-dist` builds the executables with `@yao-pkg/pkg` into `ee-dist/`, from the CommonJS build because pkg cannot load ES modules. `.github/workflows/binaries.yml` builds, signs and tests them for a release and uploads them to its draft. Apart from `check-binary.sh`, the scripts in `.github/release/` are the same files in EmailEngine, mailauth, pubface, eml-lint and pending-dns, so change them together. The bundler and its dependencies are locked in `.github/release/pkg/`, which `npm run update` does not move: raise the version there together with `@yao-pkg/pkg` in `package.json`, run `npm install --package-lock-only` in that directory and review the lockfile diff. The jobs of `binaries.yml` check the files they take from each other against the digests the producing job set as its output (`digests.sh`). `npm run test:pkg` builds and runs them without signatures. `winconf.cjs` sets the icon and the version of the Windows file.

## Releases

release-please keeps a pull request with the next version and the changelog. Merging it publishes to npm through trusted publishing, builds the executables, and publishes the release, a draft until then, last. Do not change versions or `CHANGELOG.md` by hand.
