---
read_if:
  - you start a feature branch, push, take in main, or clean up after a merge
  - you wonder why skelly never rebases or force-pushes a published branch
  - you bump the shared asset release pin and submodule
  - a pin bump changed a mob's body, and you need to know whether it was re-rolled
  - you need a pin bump's validate results or simulation digests at its base and head
  - you add or change a GitHub workflow, or actionlint fails one
---

# Git workflow

Skelly uses plain git with one topic branch per feature, merged into `main` through a
reviewed PR. The steps from spec to merge, and who may merge, are in `PROCESS.md`.

Skelly is a public repository, so anyone who clones it, and CI, must be able to follow its
workflow with stock git and GitHub alone. The workflow is therefore written out here in
full and depends on no private tooling. Many agents work in parallel: separate branches
and worktrees keep them from blocking each other, and review and CI on every push catch
defects before they reach `main`.

## Start a feature

1. `git fetch origin`, then `git worktree add .claude/worktrees/<name> -b <branch> origin/main`.
   Worktrees live inside the repo (the directory is in `.gitignore`), so every agent's
   checkouts sit in one known place.
2. Run the installs under "Installing check dependencies" in `AGENTS.md` before the first
   push. The pre-push hook runs checks across every subproject, and a fresh worktree has
   no `node_modules`, so without them even the push that publishes the branch fails.
3. `git push -u origin <branch>`, and open a draft PR. CI then checks every later
   push, so no agent has to repeat the full matrix locally.

## While working

- **Commit in coherent chunks** whose messages say what changed and why, so a review or a
  bisect can follow one change at a time and the commit keeps the reason behind it.
- **Push as you go.** Pushed work is visible to the team and checked by CI, and branching
  from `origin/main` keeps one feature from blocking another.
- **Take in main by merging:** `git fetch origin && git merge origin/main`. Never rebase
  or force-push a published branch. Reviews, CI runs and BR's looks are tied to exact head
  SHAs, and rewriting history would invalidate them and lose what others built on.
- **Don't bypass the pre-push hook** with `--no-verify` to get past a real failure. The
  hook runs CI's shared root checks, while CI also checks generated content. A bypass only
  moves a shared-check failure to CI; content drift is caught there to keep the hook fast.

## Workflow lint

A broken expression or inline shell bug in a workflow shows up only when that workflow
runs, often after merge. actionlint, with shellcheck for `run:` scripts, catches both
statically in well under a second, so the pre-push hook runs it on every push and CI runs
it whenever a workflow or the linter pin changes. Both tools are pinned and verified by
SHA-256 like the other setup downloads, so every clone and CI judge workflows the same
way. See `tools/actionlint/runtime.json` and `tools/actionlint/setup.mjs`.

## Shared asset pin bumps

Skelly follows the latest published skelly-assets release. One linear release
line exposes consumer gaps at each pin bump instead of accumulating them. The rule
is a general direction, not a condition on every PR: a PR need not run on the newest
release, so a bump lands as its own PR when the work it would disturb allows. Keep the
release pin and `packages/skelly-assets` gitlink together in one commit with the
content changes the release needs: source and released bytes must come from the
same revision. See `tools/skelly-assets/setup.mjs`, `pinRelease` and
`assertGitlinkMatchesRelease`.

Selected assets and pack declarations must agree without an unexplained simulation
change. So every pin bump PR's checks run Deadvox's `validate` and `digest:simulation` at
the base and at the proposed head, each tree set up whole from its own checkout. The base
is the main the bump would merge into, so results at the base tell what the bump changes
from what main already had. The job's step summary shows both validate statuses, both
digests and any digest difference, with a validate difference capped to fit the summary;
the run's `pin-evidence` artifact holds the full validate outputs and digests. The job
fails when the head's validate fails or either digest cannot be computed; a validate
failure at the base is main's and is only reported. Report any digest difference to the
maintainer before merging. The head's generated content is held by root CI's
`content:check`, which every PR runs. See `.github/workflows/asset-pin.yml`,
"pin-evidence".

A seed does not fix a mob's look: a change to skelly-assets' draw order or to a
builder such as its voxelizer changes the body under the same seed, and the owner's
look approvals would not survive it unseen. So every pin bump PR's checks report each
bundled mob whose baked files changed, and whether its genome changed (re-rolled) or
only the build did (same genome, other body), so the reviewer sees every changed
look before merging. A mob is reported as unknown when either release records no
genome. See `.github/workflows/asset-pin.yml` and
`tools/skelly-assets/reroll-report.mjs`, `mobChanges`.

Admit only rows named by content consumers, before assigning presentation; retain
missing named references as validation errors. Declare, hash and ship only the
released files those admitted rows need. Unused release files may stay installed
without declarations; undeclared files outside the pinned release still fail the
orphan check. Skelly-assets always carries models skelly does not use, so declaring,
hashing and shipping the entire release would make config, build and deploy work
grow with the library instead of the game's content. Content imports its consumer
documents rather than maintaining a second list of model IDs. See
`tools/jsonnet/lib/used-models.libsonnet`, `references`,
`tools/jsonnet/lib/built-pack.libsonnet`, `consumed`, and
`packages/deadvox/tools/readBundledPacks.ts`, `readAvailablePacks`.

Consumed rows must still match the pinned exports; see `test/model-export-sync.mjs`,
`readCutOver` and `assertCutOver`. The asset owns its emissive material selection,
so the glow tag and material names change together in one released model row,
not in a consumer mapping. See
`packages/mods/skelly.light-sources/models-light-sources.jsonnet`.

## Merge and clean up

- **PRs merge with a merge commit,** so each feature's commits and their review trail stay
  intact in history.
- **After the merge:** remove the worktree (`git worktree remove`), stop any dev server
  it ran, and delete the branch locally and on the remote. A merged branch's worktree and
  server keep holding disk and a port, and a leftover branch or worktree reads as live work
  to the next agent.
