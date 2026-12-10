---
read_if:
  - you're changing the site launcher, the debug launcher or the benchmarks page
  - you're changing how the site builds game links
  - you're changing the playtest tester brief or its publication
  - you're changing the launcher's visual assets
---

The launcher pages use lit-html because it simplifies rendering and interactions.

The site has three pages, so a player meets only what a player chooses. The player launcher (`index.html`) offers the product's starts, start time, view distance, world seed and the curated player mods, and links to the tools. The debug launcher (`debug.html`) keeps every site, raw values, the developer tools and every shipped opt-in pack, for developing and reviewing the game. The benchmarks page (`benchmarks.html`) runs and reports the benchmarks. Every link the game reads stays buildable from one of them.

All three build game links with one module, `deadvoxLink.js`, so a start, the hash and the share URL are written one way wherever they come from. It imports nothing, because the site check runs it in Node without installing the page's dependencies. Page wiring and the shared link row live in `launcherUi.js`.

The debug launcher derives a pack's name and group from its id, so a new pack shows without a list edit. Any pack can join any start. A pack whose own files hold one start row can also be the start, one at a time, because a link carries one start; see `../packages/deadvox/docs/content.md`, "Bundled mods".

Keep direct destinations separate from project controls so playtests remain easy to find without making the umbrella launcher round-specific. Frozen invitations are published separately from rolling Pages; the old round landing must explain that moving origins does not carry saves. See `../packages/deadvox/docs/playtest-run.md`, "Frozen round publication".

The launcher pages keep their own styles in `launcher.css`, because round invitations copy `styles.css` when they are published. The invitation reuses shared bilingual consent copy rather than duplicating it. Its HTML owns social metadata because crawlers may not run the Lit UI; publishing resolves those URLs to the round's address. See `../packages/deadvox/tools/publish-playtest.mjs`, `publishPlaytest`. The page shares the launcher's backdrop for visual continuity, while round-specific preview artwork identifies the playtest when shared. Transparent logos sit over the backdrop; cards retain separate backgrounds so imagery does not compete with text.
