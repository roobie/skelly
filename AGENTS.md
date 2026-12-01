---
read_if:
  - you're an agent starting any task in this repository (always)
  - you add or upgrade a dependency, including the pinned Rapier f64 build
  - you rename, move or re-import TypeScript symbols
---

# Notes for coding agents

Keep this file short: only what every agent needs on every task. Topic detail goes in
the relevant doc (a subproject's TROUBLESHOOTING.md, LESSONS.md and so on), whose
`read_if` front matter says when to read it ("Further docs" below).

## Project stage: pre-pre-alpha, no backwards compatibility

At pre-pre-alpha, preserving old formats and behavior can obstruct simpler
changes, so we owe no backwards compatibility. Change formats, exports and
contracts freely when that makes the code simpler; don't add legacy paths, opt-in
flags, compat shims or migrations to keep old output or old data working, and
don't require byte-identical exports. What must still work: the gun and thing
authoring tools, in the `packages/skelly-assets` submodule, export models that deadvox
validates and loads. Those models reach deadvox only through an asset pin bump PR, which
proves that; see `docs/git-workflow.md`, "Shared asset pin bumps". Migration, especially
of save games, starts mattering at v1.0 beta (#1023).

Before writing or changing player-visible text, apply `packages/deadvox/INTERFACE.md`, "Text".

## Jsonnet

The repository-wide authoring and conversion rule is `docs/jsonnet.md`.

## Look fixtures

When work needs BR to eyeball or test something, ship a fixture start mod that sets up the whole check.
The tester's time goes to the check, not to setup or waiting; see
`docs/PROCESS.md`, "Reviews by eye and by play" for details.

## TypeScript symbolic edits

Rename, move or re-import TypeScript symbols through the TypeScript language service (an LSP client, or `tsc`'s language-service API), not by text edits. It resolves each reference by symbol, so it neither misses an aliased or destructured use nor touches a same-named symbol elsewhere, and one call replaces a long run of hand edits. Prose, Jsonnet, JSON, CSS and string keys stay text edits, and the result is still reviewed as a diff.

## No host-specific information in tracked files

Tracked files must work for any clone and for CI. Do not commit local paths, private
addresses or host-service ports, or measurements and limits from this machine. Use
repository-relative paths, public URLs, environment variables for host locations and
page paths for review links.

Third-party files stay as received, including their metadata. See
`tools/zero-drift-check.mjs`, `checkHost`.

## Zero drift: code shows what and how, docs say why and when

The pillar and its reasons are in `PILLARS.md`, "Zero drift"; read `PILLARS.md` for
the other engineering pillars. When you write a doc,
a comment or a PR:

- Cue code by path and symbol ("see `<path>`, `<symbol>`"). No line numbers, and
  no lists, tables or values copied from code. A cited path is relative to the repo
  root, the doc's subproject root (a package under `packages/`) when
  relevant, or the doc itself. Cross-subproject cues use a repo-root path.
- Prose section cues use only a backticked path, comma and double-quoted name:
  `PILLARS.md`, "Zero drift". Bare paths, backticked names and numbered references
  fail: agents copy nearby examples, so alternate spellings undermine the rule.
  Markdown links with resolving heading anchors remain allowed. Names resolve to
  headings or bold lead-in labels; names in other file types must occur verbatim.
  Cue checks cover every tracked text file, not only docs. Scanner boundaries and
  their reasons belong in `docs/zero-drift-check.md`.
- A "when" names its trigger: an issue. No "today", "currently" or
  "newly". When your PR resolves an issue, resolve every doc line that names it.
- The final reason goes in a tracked doc or ADR before the merge, not only in the PR,
  an issue or a commit message.
- Tracked docs state rules and reasons in plain words, without source attributions or
  timestamps. Keep the verbatim source quote and stamp in the commit message that adds
  or changes the rule, preserving provenance without turning the doc into a history log.
- Reviews, retros and superseded ADRs are not kept as files: git history holds them, so every
  tracked doc is a current record.
- Write a comment only for a special why.
- Every tracked doc starts with front matter whose `read_if` lists the reasons to read
  it. Add or update it whenever you add or change a doc.
- When you touch a doc, trim the whole part you touch of what, how and history, not
  only the lines you change. Keep the current rule instead of accumulated amendments.
  An amendment trail left in a touched section is a FIX because each section is a
  current record, not change history.
- Run one deep docs pass per slice at closure; Slice 3's trigger is the exit item on #293.
- A false doc is a defect: a review returns FIX for it.

## Public references

GitHub artifacts and commit messages must be readable with git and GitHub alone,
so they cite no IDs from any private tracker.

## Git workflow and worktrees

One topic branch per feature, in a worktree at `.claude/worktrees/<name>` from
`origin/main`, merged through a reviewed PR. Run the full install under "Installing check
dependencies" in a new worktree before its first push. Take in main by merging; never
rebase or force-push a published branch. The steps and their reasons are in
`docs/git-workflow.md`.

### Main checkout

Leave the main checkout's untracked files alone; never clear them to satisfy a tool.

## Dependency age

- Rapier f64 is pinned and upgraded only on maintainer demand under the same age rule; see `packages/deadvox/docs/decisions/0009-rapier-f64-build.md`, "Decision". Explicit demand avoids silently changing physics results and binary identity.
- Covers adding or upgrading any project dependency or tool: npm packages in
  `package.json` or lockfiles, Python packages, project-work CLIs, and GitHub
  Actions versions in workflows.
- Use only versions released more than one month before they are added, avoiding
  bleeding-edge releases. Check the registry or release date, and name the version
  and date in the PR or report. CI enforces this for npm lockfile entries, GitHub Actions
  refs and pinned Python requirements; see `docs/dependency-age.md`.
- If no version qualifies, stop and discuss with BR before installing.

## Installing check dependencies

Run `npm run setup` in each fresh worktree before its first push. The shared setup keeps
root lint from misreading missing dependencies as unresolved imports and installs the
pinned compiler required by `tools/jsonnet/compile.mjs`, `compileJsonnetSources`, and the
pinned skelly-assets release every reader of its built files needs; see
`tools/skelly-assets/setup.mjs`, `ensureSkellyAssets`.

The projects are npm workspaces (`package.json`, `workspaces`), so one lockfile keeps
shared packages, `three` above all, on one version and one instance. Some workspaces live
in the `packages/skelly-assets` submodule, so setup checks it out before installing. Add a dependency
with `npm install <pkg> --workspace <name>`. `tools/lit-check` stays a separate install
because its analyzer pins its own TypeScript. It lives at the repository root, where any
package can use it, because it checks more than one package's UI once the presentation
package leaves deadvox (#1532). The skelly-assets tools' root and packages are root workspaces
too, and the root install alone serves them; their own lockfile serves only the submodule's CI.
Node looks an import up from the importing file towards the root, so a second install in the
tools would shadow the root's copies for thing-core and put a second instance in the game; see
`test/single-install.test.mjs`.

Firefox and xvfb for deadvox's `test:browser:firefox`: see `.github/workflows/deadvox.yml`.

## Tests

Pre-pre-alpha, tests exist so we can change the game quickly and safely, not to freeze it.
More tests is not better QA; a test earns its place by catching a bug no other test catches.
So:

- Test behaviour and contracts that are costly to rediscover or that BR has ruled on:
  simulation rules, inventory and handling, save round-trip, and gun and thing authoring
  tool exports that deadvox validates and loads. A bug fix gets a test that fails before the fix.
- **Never assert data that can drift during development.** That means content counts and
  lists, ids beyond the test's own fixture, exact coordinates or seeded outputs, hashes,
  fingerprints, tuning numbers and UI wording. Assert the property instead (validate
  reports 0 issues; every tree stands on the surface), or leave it un-asserted and record
  it in `docs/deferred-assertions.md` with how to check it and when to pin it.
- **Test hygiene is must-fix.** A test that does any of the following is fixed or removed
  in the same round, never deferred as a nit:
  - pins drifting data;
  - writes state past its owner, or sets state a player can't;
  - runs git with inherited repository bindings (`GIT_DIR` and its kin). Git exports them
    to its hooks, so a fixture run inside a hook rewrites the pushing repository, and
    only a hook run shows it. See `packages/deadvox/tools/publish-playtest.mjs`,
    `gitEnvironment`, and the test around `test/sky-main-arrival.test.mjs`,
    `movedPackageHistory`;
  - waits on wall-clock time for simulated work;
  - can pass vacuously;
  - near-duplicates another test.
- **No flaky tests.** A test that fails and then passes on a rerun is a flake. Fix it. If
  it cannot be made un-flaky, disable it from CI, investigate the cause and file an issue
  for its root cause; never retry until green or raise its timeout.
- **Rerun a CI job only for evidenced GitHub trouble.** A same-SHA rerun never counts: the
  aggregate check fails on any earlier unsuccessful attempt (`tools/browser-ci-result.mjs`,
  `assertBrowserResult`). The one way to retry is an empty commit whose message carries
  `Rerun-Evidence` trailers, which the check verifies against the GitHub API; their syntax
  is `tools/browser-ci-rerun-evidence.mjs`, `rerunEvidenceSyntax`, and the runner errors
  they may quote are `tools/browser-ci-runner-errors.mjs`, `runnerErrorPatterns`. A test
  that times out or fails on a slow runner is a flake, not evidence; fix it as above.
  GitHub trouble says nothing about our code, so it is the only failure worth a retry, and
  by-feel claims would reopen rerun-to-green. The evidence lives in the commit message
  because it is short-lived: a tracked doc would only add bloat.
- Mutation proof is for tricky invariants only (ordering, reach, persistence, concurrency):
  show one mutant its test catches. Plain mappings and data-driven rows don't need one.
- Browser stages stay few: a handful of smoke flows plus the stages that must check
  pixels. A UI feature extends a flow rather than adding a stage, and any stage it does
  add gets its CI step in the same PR (a root contract test enforces this).
- Reviews return FIX only for a real defect or a test-hygiene problem. Style nits are
  listed, but never start a round.
- Each test protects one specific behaviour or constraint, and its name says which. Don't
  add a near-duplicate case for comfort.
- Prefer targeted cases and covering arrays (every pair or triple of parameter values)
  over full cartesian products and long seed loops.
- **Slow tests run only on demand.** Tests that build whole worlds or city plans, walk
  scenarios, or sweep seeds and variants stay out of the default run, the pre-push hook and
  per-PR CI. They run under Deadvox's sweep flag in the manually triggered workflow
  `.github/workflows/slow-tests.yml`, without wall-clock budgets. At pre-pre-alpha they
  cost too much to pay on every change, and a seed that blocks a route is a bug to file
  from the manual run, not a gate on every PR. See `packages/deadvox/vite.config.ts`,
  `SLOW_TEST_FILES`; and `packages/deadvox/test/sweeps.ts`, `sweepGroup`.
- **Cases pass in any order.** A case that passes only after another hides until the order
  changes, so the same manual workflow also runs the unit suites shuffled, and a failure
  replays from the seed it logs; see `.github/workflows/slow-tests.yml`, `shuffled`.
  Per-PR CI keeps the written order, so the default run stays deterministic.
- Measure before adding or cutting: coverage classes show which cases exercise the same
  code; mutation testing (inject small bugs, see which tests catch them) shows which
  tests actually detect anything. A removal states what the test protected and which
  remaining test still catches it, or, for drifting data, names its row in
  `docs/deferred-assertions.md`.
- Keep the default run fast and deterministic. A slow test gets split or gated as above,
  never a flat generous timeout.

## Further docs

Every tracked doc's `read_if` front matter says why to read it. Use
`python3 tools/read_if.py` to list them or add terms to filter; the script also reports
missing front matter.

When you grade options by tech debt, use the definition in `GLOSSARY.md`, "Tech debt".

## Before pushing: tiered checks

Size each local run to the change. CI runs everything, in parallel and unbilled, on every
push to a PR, so don't repeat it locally.

- **While coding:** only the test files that cover what you touched, plus typecheck.
- **Before each push** (minutes, not tens of minutes):
  - the touched subproject's typecheck and unit suite;
  - `validate` if content or schema changed;
  - Lit if UI changed;
  - only the browser stage(s) that exercise the behaviour you changed, once each.
  - Build only if build config changed; Deadvox's `test:sweeps` only if the change is in a
    gated test's path.
  - The pre-push hook runs root `npm run ci:checks` and `npm run test:site`; CI runs
    `content:check` before those shared checks. Content drift is caught at CI so the hook
    avoids the content compile time. The root `prepare` script configures Git to use
    `.githooks`; if the hook is missing, run
    `git config core.hooksPath .githooks`.
- **CI** runs the full matrix except the gated slow tests, including Deadvox's whole
  `test:ui-browser`. Open a draft PR
  at a feature's first push, so every later push is checked. Cite the CI run instead of
  re-running stages locally, and fix a red job in the next push.
- **Mutation proof:** only where "Tests" calls for it (tricky invariants): one mutant,
  against that rule's own test file. Don't re-prove untouched rules.
- **Reviews:** don't re-run what CI covers. Run only the probes a specific claim needs,
  in one reused review worktree, installing only where a lockfile changed.

Fix failures before pushing; `--no-verify` is for emergencies only, never to bypass a
real failure. Merging still needs green CI.
