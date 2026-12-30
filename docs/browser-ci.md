---
read_if:
  - you change Deadvox browser CI partition, aggregate requirements, or browser launch source
  - you change a browser stage's startup wait, input-consumption barrier, page-owned readiness signals, or where its production bundle is built
  - you change what content a browser stage page builds or the intake it calls
  - you investigate a render-progress wait, reinstate a quarantined browser case, or rename its environment gate
  - you change save-controller group boundaries or browser coverage of death checkpoints, reentry or Continue
  - you change a pixel stage's viewport, screenshot crop, or brightness measurement
  - you add a case to a pixel group, or split or move a pixel group
  - you change how the Deadvox unit suite or its gated slow suite is split across CI jobs or the bound on a shard
  - a browser or Deadvox workflow step shows a time-limit warning or is killed at its bound, or you change when that warning fires
  - you change what a browser stage writes when it fails, or how it tears down
  - you change how the main first-mesh reference sets up the base revision, or its shard's bound
  - you change how browser shards install, or what `npm run setup` runs
  - a CI job downloads a pinned release, or a setup download fails in CI
  - a root install step nears its bound, or you change how CI keeps the Jsonnet twin store
  - you write or change a local tool that opens a browser to look at the game
---

# Browser CI ownership and evidence

The Deadvox unit suite is sharded because one step over the whole suite outgrew its flat bound with no failing test (#1140), and a bound must follow the work it covers. Each shard's step bound is about twice the slowest shard's measured time, which includes per-shard costs (global setup, imports) that more shards do not shrink. Shards run `vitest run` directly, not `npm test`, so they read the tracked content outputs rather than recompile them; see `docs/jsonnet.md`, "Compile cache", and `.github/workflows/deadvox.yml`, `unit`. When files grow or the slowest shard's measured time passes half the bound, add shards rather than raise the bound: the split sorts file names by hash, which balances file counts, not run times (#1991).

The sharded unit job is the only path that runs the whole Deadvox unit suite. The old single-job layout, kept as a manual control, is retired: it could only fail at the cap with no failing test, and sharding it would have changed what it measured, so it was a second path to the same check. The Pages build does not rerun the unit suite either; the same sources reach `main` through the sharded job, and a second, unbounded copy added a path and no coverage. A new whole-suite run needs a bound sized to its measured work (`docs/PROCESS.md`, "Bound every run"), or it joins the shards.

Install steps, the browser shards' setup among them, keep a 3-minute bound that a cold install fits inside. That fit relies on the root install's postinstall reusing stored Jsonnet twins; see "Jsonnet twin store". The failures behind it (#1108) were a registry request that stalled for npm's default five-minute fetch timeout, longer than the bound. The root `.npmrc` and the one beside the lit-check lockfile cap each request and retry so a stalled one is retried inside the bound; raise neither the bound nor the retries to hide a slow registry. Both files carry the same values because npm reads the config of the directory it installs into.

GitHub Actions owns browser scheduling, isolation and timeouts. Keeping orchestration in `.github/workflows/deadvox-browser.yml` avoids a second runner that could change what the measurements mean.

A browser step's bound follows the same rule as a unit shard's: about twice its measured time, split when the work grows rather than raised. A step near its bound fails on runner variance alone, and a green rerun cannot clear that failure (`tools/browser-ci-result.mjs`, `assertBrowserResult`), so it blocks the head (#1546). The gauntlet save flow is its own stage for this reason, so its reinstatement restores a step of its own; it shares its server with the other save-controller cases. See `packages/deadvox/test/browser/gauntlet-save-regressions.mjs` and `packages/deadvox/test/browser/save-controller-fixture.mjs`, `saveControllerServer`. The combined save-controller step had little headroom and timed out before its last case reported (#2632). The log could not distinguish a slow suite from a stalled final case. Separate group bounds keep earlier groups from consuming the last group’s time, at the cost of extra browser launches. See `packages/deadvox/test/browser/save-controller-groups.mjs`, `saveControllerGroups` and `packages/deadvox/test/browser/save-controller-regressions.mjs`. The vehicle feasibility groups have separate steps because each relaunches the probe browsers, so their costs add up as runners slow down; see `packages/deadvox/test/browser/vehicle-feasibility-groups.mjs`, `defaultGroups`. Each group also has a step per browser engine, so one engine's slow run cannot hide inside another's share of a common bound. A group whose engines once shared a one-minute step keeps that total: each engine's step carries a third of it as a `timeout` wrapper, because `timeout-minutes` takes only whole minutes. The wrapper's SIGTERM alone is not a bound, because Playwright answers it only by closing its browsers gracefully, which a wedged browser can hold up. So the stage exits on SIGTERM, and Playwright's exit handler kills each browser's detached process group; see `packages/deadvox/test/browser/vehicle-feasibility-browser.mjs`, `exitOnTimeout`. A stage too busy to take the signal is killed after the wrapper's short grace (`-k`), and the step ends then. Its browsers can then outlive it in the job's container. They cannot hold the step open, because their output goes to pipes of the dead stage, but nothing then kills them. A wrapper no tighter than its step's `timeout-minutes` leaves the bound to Actions and needs neither. Each browser phase is logged as it starts and ends. When a step dies with a browser phase that never logged its end, that phase is evidence of where the time went. A stall in Node setup or server shutdown leaves no unfinished browser phase, so the lines cannot always name the stall. See `packages/deadvox/test/browser/vehicle-feasibility-browser.mjs`, `withEngine`. The contact replays split by contact model because their cost grows with every scenario added for every model, and a step per model keeps each under its bound without trimming what is compared. The downed-actor search has its own step on the saved-body fixture because adding it to the saved-body flow pushed that step past its bound on a slow runner (#2575); its own step pays a second boot but searches the living subject nearest the start, not one across the room. See `packages/deadvox/test/browser/saved-body-flow.mjs`, `downedActorFlow`.

Browser stage pages use the product's base content intake rather than every mod on disk: scenario mods add validation work without exercising the probe, and unstamped development content pays that cost on every page. See `packages/deadvox/test/browser/case-visual-pool.mjs` and `packages/deadvox/src/product/content.ts`, `productContent`.

Package scripts for production-bundle diagnostics build first; the diagnostic refuses to start without a bundle rather than time out against a missing one. See `packages/deadvox/test/browser/save-storage.mjs`, `previewServer`.

Input assertions must observe a game step completed after the input task. An independent animation callback can advance before play consumes the changed menu state, leaving simulation pause stale even though the card already changed. A sample taken before a separate input task can also be satisfied before dispatch. See `packages/deadvox/test/browser/ui-browser-contract.mjs`, `nextFrame`.

A navigation timeout alone cannot identify the stalled side, and the browser's `net::ERR_ABORTED` during teardown is not its cause. The save-storage request timeline therefore prints both server and browser observations only on failure, before cleanup can obscure them, so passing runs stay quiet. See `packages/deadvox/test/browser/requestTimeline.mjs`, `createRequestTimeline`.

The OPFS Continue production-reload step is quarantined from CI under #1721, not fixed by a retry or a larger timeout. A CPU-constrained reproduction received a prompt server 304 response while Chromium's renderer waited for GPU commands during document teardown; a passing trace also spent most of the reload in frame detachment. This rules out an unanswered server request for that reproduction, but does not establish why the GPU work stalls or prove that every CI hit has the same cause. Neither cache revalidation nor OPFS handle retention is established as the cause. Keep the production-rendered diagnostic runnable through `packages/deadvox/package.json`, "test:browser:chromium:opfs-continue"; do not replace it with render-free coverage, which would remove the observed teardown path. The quarantine costs production-bundle OPFS reload and Continue proof; the other save cases do not replace it. Reinstatement needs a bounded cause and before/after/restored-before evidence. See `test/browser-ci-manifest.mjs`, `quarantinedScripts`.

A screenshot clip reduces the captured image, not the WebGL frame drawn by software rendering. Brightness-only witnesses can reduce that work without changing the scene region by scaling the viewport and crop together; normalize against the image's actual pixels, not a fixed capture size, and derive any sampled sub-region from the scale, because rows past the image average as empty pixels into both sides of a comparison and hide a difference. Every lighting mode captures at the reduced scale: a screenshot waits on several frames, so a full-size capture sat near the browser driver's default screenshot timeout and failed on runner variance alone with no page error. World readiness does not certify a later fixture placement, because camera following runs in the live frame: wait for that frame before capturing the placed scene. See `packages/deadvox/test/browser/stairs.mjs`, `lightingScale`, `pixelCrop`, `skyCompareRows`, `luminance` and `lightingCellarProofs`.

A timeout while waiting for new rendered frames does not distinguish incomplete render work from delayed observation. Preserve callback progress and elapsed time at the failure boundary, before teardown removes the evidence, and log the same observation on success for comparison. See `packages/deadvox/test/browser/stairs.mjs`, `postFrameProgress`.

Camo pointer lock and route completion must also remain observable independently of the next rendered frame: software rendering can delay a poll after the work is complete. Phase entry logs identify a wait even if the enclosing stage deadline terminates the process. See `packages/deadvox/test/browser/stairs.mjs`, `timePhase`, and `packages/presentation/src/ui/skyRoutePanel.ts`, `createSkyRoutePanel`.

## Failure-only stage evidence

A stage's evidence of a failure must outlive its teardown. The browser's log is kept in memory and written at exit only when the stage failed, so a close that hangs until the step's limit kills the stage loses it. The UI contract therefore bounds each teardown step on its own, far inside its step's limit: a step that throws or outlasts its bound is reported and the next still runs, and the stage's own error stays the one reported. A passing UI contract whose close hangs fails at once with the step named, rather than at the step's limit with nothing named. It writes its evidence before teardown starts, each piece on its own and none able to throw, so one fault cannot hide the rest or replace the failure. Evidence, including the browser log any stage flushes at a failed exit or a failed launch, goes straight to stderr's file descriptor rather than through the stream: a broken pipe fails a stream write later, as an error event that would end the process before the failure is reported. That descriptor can be a pipe that refuses a write while it is full, which cut a failure's evidence off mid-line, so a refused write is waited out up to a bound. Other stages still tear down without a bound. See `packages/deadvox/test/browser/teardown.mjs`, `boundedTeardown`, and `packages/deadvox/test/browser/stage-evidence.mjs`, `collectEvidence`.

A page's HMR client keeps the port Vite was configured with as its fallback socket address, so a stage server never takes port 0: it chooses a free port before Vite starts. Another process can still bind that port first; `strictPort` makes that race fail the stage loudly rather than serve on a port the client does not know. See `packages/deadvox/test/browser/stageServer.mjs`, `withChosenPort`.

Stages edit no files, yet a page keeps that socket: losing it makes Vite's client reload the page. Turning the server's socket off (`server.ws: false`) does not stop the client from connecting, and its failure is a console error that stages refuse.

The stage server keeps its info-level log, which shows a restart, a reload it pushed or a dependency re-optimisation, and writes it only for a failure, so passing runs print no more than the stage's own level allows. See `packages/deadvox/test/browser/stageServer.mjs`, `flushStageServerLog`.

A page whose scripts never ran looks the same in a timeout as one that a reload, a dropped HMR socket or a cancelled load ended. The UI contract's page transport log tells them apart for each of its pages: each navigation's reason, socket attempts, answered handshakes and closes, and failed or cancelled loads, written only on failure. Cancelled loads that arrive together are one counted entry, because a reload cancels hundreds at once and they would push out what led to it. A socket counts as open only once the protocol reports its handshake answered, because the browser driver reports a socket as soon as its handshake is sent. A page the stage opens waits for its watch before its first navigation, which a watch still starting would miss; a popup is watched as soon as it is announced, at best. Chromium reports no failed load for a document it is leaving, so loads lost to a navigation show only as that navigation. See `packages/deadvox/test/browser/pageTransportLog.mjs`, `createPageTransportLog`.

## Local looks

A tool that opens a browser for a person to look, or draws a sheet for them, draws on the host's GPU when it has one and falls back to SwiftShader, because the person is waiting on it. It prints the renderer it got, since a clean picture from one does not speak for the other. CI stages keep SwiftShader, so they draw the same pixels on every runner. See `packages/deadvox/tools/lookBrowser.mjs`, `launchLookBrowser`.

## Slow suite shards

The gated slow suite (`AGENTS.md`, "Tests") is split with the same Vitest file shards as the unit suite, because one job over it outgrew its time limit as world tests moved behind the gate (#2435), and a slow run is split rather than given a larger limit. Its cases carry no per-test timer, so the job limit is a shard's only bound, and the unit shards' rule sizes it: keep the slowest shard's measured time near half the limit and add shards rather than raise the limit. Because the hash split balances file counts, not run times, heavy files can share a shard; and no shard count can shorten a shard below its slowest file, so a file that nears half the limit on its own is split instead (#2453). Shards do not fail fast, so a red shard leaves the others' results standing. See `.github/workflows/slow-tests.yml`, `deadvox`.

## Setup install

Browser shards install with the root `npm run setup`, the install a developer runs, rather than hand-picked pieces of it. A fault that only setup introduces then fails a browser stage in CI instead of only on developer machines: setup's own install inside the skelly-assets tools once gave the game a second valibot and failed every browser stage locally while CI, installing without it, stayed green (#1892). Every shard runs it rather than one, so the workflow keeps one install path and no shard-specific copy of the setup pieces that could drift from it; setup's extra pieces add less to a shard's install than its runner variance does. The npm environment switches on the step skip audit and fund requests and prefer the cache; they change no installed file. The Deadvox workflow's path filter covers every input setup reads, so a change to setup triggers the browser shards. See `package.json`, "setup", and `test/deadvox-browser-ci.test.mjs`.

## Pinned download cache

Every setup download comes from GitHub releases, and over a month of CI every download failure traced back to them, most from one outage that failed most of the failed jobs at once. Retrying a download rides out a bad response, not an outage, so an ordinary run must never contact releases: each job that runs a setup restores the setup's cache first, through one local action, and setup skips a download whose file is already present and verified. A pin bump must miss the cache, so each key hashes the pin. A binary's key also hashes its setup script, because an entry saved before setup installed another file under the same pin restores a directory setup rejects and is never replaced. The archives' key also hashes the mod manifests that choose which archives are fetched, and falls back to the pin's entries, so bundling another released pack fetches only that archive. A cached file is only checked, not trusted, so a bad entry costs a download from releases rather than a loud failure; that is acceptable because it is rare and an outage then fails the job as it would without a cache. Only the default branch's caches reach other branches, so main's runs keep them filled: the unfiltered lint workflow for go-jsonnet and the archives, and the actionlint and Deadvox browser runs for the workflow linters. A job that sets up a second checkout, as the main first-mesh reference and the asset pin evidence set up their base trees, first copies in the directories that checkout's own action caches, so that setup contacts no release for a pin both checkouts share; it checks the copies against its own pins like any restored file and downloads a pin the branch changed. See `.github/actions/pinned-downloads/action.yml`, `test/workflow-lint-dependencies.test.mjs` and `tools/pinned-download-cache.mjs`, `seedPinnedDownloads`.

## Jsonnet twin store

The root install's postinstall compiles the skelly-assets Jsonnet twins. Compiled cold, that took most of the install step's 3-minute bound on every unit shard and ran past it on some (#2543), with nothing wrong in the install. So the action that restores the submodule's go-jsonnet also restores the twins' store, and the postinstall compiles only the units the store lacks. The store is content-addressed, so a stale entry costs a compile, never a wrong twin. Its key is the submodule commit the tree pins, which holds the twins' sources, so a tree on a pin that already has a store restores it. Any other tree falls back to the latest store written by the same store code and compiles only the units that store lacks. With no such store, as after a change to that code or an eviction, the install compiles cold once and saves the store for later runs. The key is not the sources digest the submodule's own CI uses (`packages/skelly-assets/tools/sources.mjs`, `jsonnetSourcesDigest`), because taking it imports packages that only the install brings, and the store must be restored before the install. The fallback prefix hashes the store's own code, because a store written under another layout may not be one the refresh can read. Every root install already restores the submodule's go-jsonnet (`test/workflow-lint-dependencies.test.mjs`), so every one also gets the store. See `.github/actions/pinned-downloads/action.yml` and `packages/skelly-assets/tools/sources.mjs`, `installJsonnetSources`.

## Main first-mesh reference shard

The main first-mesh reference runs in its own shard rather than as a step in front of branch-scene stages, because it fetches the pull request's base revision, checks it out apart and runs that revision's own setup before booting it: that git, network and install work would extend a shared shard's stage time, and a failure there would skip every later stage's evidence in that shard. Camo AO assertions in particular must not depend on the comparison. The base's setup is that revision's contract for a fresh tree, so the step runs no install of its own and its bound covers that setup as well as the boot. See `packages/deadvox/test/browser/main-first-mesh.mjs` and `packages/deadvox/test/browser/sky-main-arrival.mjs`, `measureMainFirstMesh`; why the base runs whole is in `packages/deadvox/docs/stairs.md`, "Explicit storeys, stairs and root cellars".

Because the reference leaves that shard time to spare, self-contained branch stages run there after it, even when it fails, so neither's evidence depends on the other. The vehicle locker loot stage is one, and so are the downed-actor search and the self-contained pixel groups. See `packages/deadvox/test/browser/vehicle-locker-flow.mjs`.

## Shard balance

A push waits for its longest job, so each pull-request job stays within ten minutes. Once a stage does no needless work, browser steps are dealt into shards by measured step time, with room left for setup and runner variance. A shard near the limit is split rather than given a larger bound. Each shard adds its own setup, so shards are no smaller than the limit needs.

`test/browser-ci-manifest.mjs`, `browserManifest`, checks that executed browser cases match the reusable workflow and enabled package scripts. Explicit quarantines keep a removed case's reinstatement obligation visible.

Managed-browser containment bounds launch failures without claiming a root cause; the launch cause stays unproven. See `packages/deadvox/TROUBLESHOOTING.md`.

Chromium save navigation is quarantined under #706 because it exceeded the workflow bound
without enough evidence to identify the slow operation. A successful bfcache restore does not
prove the subsequent lifecycle save completed, and a final log entry does not locate the cause
of cumulative stage delay. The quarantine removes CI proof of Chromium's real bfcache
handoff and post-Back lifecycle commit; Unit lifecycle checks cannot replace that proof. Keep the explicit local diagnostic available through
`packages/deadvox/package.json`, "test:browser:chromium:navigation". Reinstatement requires the
issue's bounded diagnosis and before/after/restored-before evidence, not a retry or larger
timeout. See `packages/deadvox/test/browser/save-storage.mjs`, `navigationOnly`, and
`test/browser-ci-manifest.mjs`, `quarantinedScripts`.

The stage clears the `pageshow` marker before Back, because the destination page writes the same session-storage key and would otherwise satisfy the wait while the old document is still loading. It then asserts that Back restored the cached page and, if not, fails with the navigation entry's `notRestoredReasons`. Reinstatement starts from that eviction reason: a Back that Chromium declines to restore is a bfcache eviction, not a slow save.

The eviction's cause is unproven. Chromium reports it as `masked` with an `about:blank` child, which matches the hidden debug review-map iframe that start-up creates. The eviction did not return when the frame was put back, so the frame is not established as the cause and eviction depends on something that varies between runs. Do not lift the quarantine on the frame alone: it needs before, after and restored-before runs in which the restored-before runs evict again. See `packages/presentation/src/presentation/play.ts`, `createReviewMapFrame`.

Full-auto fire is quarantined under #1781 because its ordinary run nearly fills its CI step
budget, so runner variance alone fails it. The quarantine removes CI proof of held-trigger cadence, case ejection and cold-start audio under the
live loop; the firearm unit suites do not replace the audio and input routing. Keep it runnable
through `packages/deadvox/package.json`, "test:browser:chromium:full-auto". Reinstatement needs
the stage to fit its budget with margin by locating the slow phases, not a larger timeout.

The gauntlet save flow is quarantined under #2112 because the page reloaded after a death
intermittently never reaches readiness. The quarantine removes CI proof that an ordinary body
can walk the default start from the roof to the objective and win, that the win checkpoint is
written and restored as the same finished run, and that a running run and its clue survive
Continue. It also removes the live debug kit overlay and attribute field proof. The
save-controller stage covers the loading mask and frozen simulation on a smaller site
and reopens an acknowledged successor death. The reading lifecycle stage checks that
reload offers Continue for a saved living successor after reentry. Neither covers the
gauntlet's immediate reload at death, when a marker can fence an older living checkpoint
before the death write commits. The save-storage stage proves a generic reload and Continue. The route
certificates run only in the manual slow workflow, and the unit checks of goal and checkpoint
rules do not cross a page reload. Keep it runnable through `packages/deadvox/package.json`,
"test:browser:chromium:gauntlet-save". Reinstatement needs the cause of that stall from #2112
and a fix, with evidence that the fix removes that cause, not a retry or a larger timeout.
Reinstatement restores the workflow step and lifts the quarantine in
`test/browser-ci-manifest.mjs`, `quarantinedScripts`.
The stall in the save-controller flow that #2112 also records is a separate failure, and that
stage stays enabled.

Asynchronous save checks must poll the resolved result, not the truthiness of the promise:
a false first observation must not certify quiescence. Separate browser capture and storage
durations from host phase timings, because renderer dispatch delay can precede the work
being measured. Keep these observations bounded and retain document identity across Back
so destination activity cannot be mistaken for restored-world work. See
`packages/deadvox/test/browser/save-storage.mjs`, `pollNavigation`, `navigationPhase` and
`instrumentNavigationSave`.

A stage timeout on a save step records the `#save-status` transitions and a Web Lock
snapshot on both sides of the stalling step, because a bare timeout cannot tell a stalled
discovery or write from a missing launcher. #749 (the gauntlet win checkpoint never reaches
saved) reports this only when the quarantined gauntlet save script runs. #670 (the second weathering page never
enables `#go`) remains open as its owner. See `packages/deadvox/test/browser/save-lock-diagnostics.mjs`,
`saveLockSnapshot`.

The required aggregate fails closed on unsuccessful or unobservable attempts in the same run: a later green rerun must not hide an earlier failure. See `tools/browser-ci-result.mjs`, `assertBrowserResult` and `checkBrowserWorkflow`, and `.github/workflows/deadvox.yml`.

Diagnostic artifacts keep source, run, attempt and layout evidence distinct, so siblings and reruns cannot overwrite one another. Native-input, render-free, pixel and operator-review checks answer different questions and remain separate. Software rendering must not consume the primary-action logic contract's time bound, nor that of the downed-actor search, which reads no pixel and so boots render-free; see `packages/deadvox/test/browser/saved-body-flow.mjs`, `downedActorFlow`. Saved-body traversal, reload and eviction likewise need their own pixel bound rather than consume a held-item group's headroom; separate browser lifetimes also prevent the held scene from continuing to draw during the saved-body proof. See `packages/deadvox/test/browser/primary-action-pixel.mjs`, `checks`, and "Pixel group sizing" below.

The scope-zoom and fixed-sight pixel contracts are quarantined under #1812 because their CI steps time out intermittently on changes that do not touch them. Keep them runnable through `packages/deadvox/package.json`, "test:browser:optic-pixel"; reinstatement restores their workflow steps and lifts the quarantine in `test/browser-ci-manifest.mjs`, `quarantinedScripts`.

The fixture mod selection flow is quarantined under #2677 because its page intermittently stops loading with no navigation or server fault to explain it, on changes that do not touch start-up. The quarantine removes CI proof of the whole path in a browser: chosen, pasted and fetched mods, reordered and some switched off, keep that order and state through a reload and reach the running engine. No other check uses the page's reorder control or carries a mixed, reordered selection through a reload. Some parts stay covered. The unit checks admit the same fixture and build a world with its content; see `packages/deadvox/test/browserMods.test.ts`. The UI contract still picks one file, finds it selected after a reload and starts as far as the launcher, in a tab of its own, so a recurring stall can still surface there. Keep the flow runnable through `packages/deadvox/package.json`, "test:browser:chromium:mod-selection". Reinstatement needs the stall's cause from #2677 and a fix that removes it, then drops the environment gate in `packages/deadvox/test/browser/ui-browser-contract.mjs` and lifts the quarantine in `test/browser-ci-manifest.mjs`, `quarantinedScripts`.

Firefox's vehicle driving comparison is quarantined under #2670 because it once stalled for about 40 s in a step that its usual few seconds leave far from the bound, with no cause found. The quarantine removes CI proof that Firefox replays the driving trajectories bit for bit like Node; Chromium and WebKit still prove them, and Firefox still runs the contact, f64 and moving-body comparisons, so a recurring Firefox stall can still surface there. It is not moved into the manual slow workflow: that workflow runs unit sweeps without a browser install, and its rare manual runs would collect far fewer phase lines than the remaining Firefox steps do on every pull request. Keep it runnable through `packages/deadvox/package.json`, "test:browser:feasibility:driving-firefox". Reinstatement needs the stall's cause from #2670, then restores its group in `packages/deadvox/test/browser/vehicle-feasibility-groups.mjs`, `defaultGroups`, with its workflow step, and lifts the quarantine in `test/browser-ci-manifest.mjs`, `quarantinedScripts`.

Optic pixel readbacks can dominate even when startup and ordinary frame observations remain comparable (#1471). Keep variable-power endpoints separate from the fixed-sight presentation transitions, so cumulative GPU work does not consume one step's teardown headroom. Both groups retain their real tube-pixel witnesses; fixed-sight transitions stay in one session to detect stale masks. See `packages/deadvox/test/browser/primary-action-pixel.mjs`, `opticZoomCheck`, and `packages/deadvox/test/browser/optic-disc-scene.mjs`, `scopeDiscPixels`.

## Pixel group sizing

Size a pixel group by its time on the slowest runner measured, not on a fast one or locally. Software-rendered phases slow down by a large factor on GitHub's slower runners while a fast runner shows the same group comfortably inside its bound, so a group sized from a fast run passes there and then times out on whichever pull request lands on a slow runner, with no error to show for it. A group past three quarters of its bound on a slow runner (see "Step time warning") has no headroom left, and neither has one measured at two thirds of its bound locally.

Assign a new case to the group with the most slack, and split groups when none has room rather than raising a timeout. Each group boots its own world: that costs a boot per group, but keeps one group's phases from consuming another's bound. A phase split off into a new group takes the state it needs from that group's own fixture, not from a phase left behind in another group. A step's bound covers the whole group, not the phase being logged when it fires: read all its phase timings before hunting a stall in the last phase.

## Step time warning

A browser step, or a step of the Deadvox workflow's own jobs, that uses more than three quarters of its bound gets a warning annotation on the run, and every bounded step logs its share. A step sized at about twice its measured time sits near half its bound, so passing three quarters means its work has grown well past that sizing, and a slower runner can then fail it at the bound with no error. The warning flags the creep on the pull request that causes it, without failing it. The limits are read from the workflow file and the times from the run's own job record, so the bound has one source. A `timeout` wrapper is a bound too; where it is tighter than the step's `timeout-minutes`, or the step has none, it ends the step, its `-k` grace included, so the share is taken against it. Each job reports its own steps, because reading them takes the install that the job already has. See `tools/browser-ci-step-time.mjs`, `WARNING_SHARE` and `stepLimits`.

## Rerun evidence

A new run cannot hide a failure either. Retrying unchanged code is only for GitHub trouble, so the aggregate keys on the head commit's tree: when a completed, unsuccessful deadvox run of any earlier commit has the same tree (an amend, a revert, an empty commit, a reopen), the head's final trailer block must carry `Rerun-Evidence`, and the aggregate verifies it through the GitHub API. See `tools/browser-ci-rerun-evidence.mjs`, `checkRerunEvidence` and `rerunEvidenceSyntax`. The gate covers only this workflow; other workflows are not gated. Any change to the tree counts as a real change, an accepted limit. The evidence is in the commit message because it is short-lived, and a tracked doc would only add bloat.

- A run counts only if a non-aggregate job failed or timed out, or was cancelled for a reason other than a newer push or a person cancelling it. Every such job must be covered by some trailer, and a trailer may cover one job or several.
- An incident covers a job only when its Actions component and its time window match the job, and GitHub, not our own step, caused the failure: the job failed only in a step that runs GitHub's or a third party's code or a pure browser download, was cancelled without running out of time, or carries a runner-lost annotation. A job that failed in a test, a build or an install step that runs our code, or that exceeded its time limit, is a flake, however slow the runner.
- A job quote must lie in a failure annotation of that job, because a lost runner often leaves no log, and must match a pattern naming GitHub's runner or service. The patterns, the setup steps, the ignored cancellations, the timeout text and the aggregate job's name are data in `tools/browser-ci-runner-errors.mjs`. Runs are looked up for the last 30 days.
