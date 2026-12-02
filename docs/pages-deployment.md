---
read_if:
  - you are changing GitHub Pages builds or deploy configuration
  - you are changing analytics or the analytics badge in published pages
  - you are changing the game's web app manifest, its scope or its icons
---

# GitHub Pages deployment

Analytics is enabled only by publication tooling for Pages and frozen playtests, so development, preview and test builds do not depend on an external script. See `tools/pages-analytics/index.ts`, `pagesAnalyticsPlugin`, `.github/workflows/pages.yml`, and `packages/deadvox/tools/publish-playtest.mjs`, `publishPlaytest`.

The badge discloses the analytics, so every page that loads the script should show it where that costs nothing. Document-style pages carry it in a footer. Full-viewport pages, the game and the map, get the script only, because a badge would cover controls or take screen. The classification and its checks are in `test/pages-analytics.test.mjs`, `BADGE_PAGES`. The badge art is white and pale teal, so its footer is always dark.

## Installable game

The game installs as an app so that a person can check whether an installed window leaves the game keys a browser tab keeps, Ctrl+W above all. Installing only enables that check; the result is settled by a person's look, not by the manifest. See `packages/deadvox/public/manifest.webmanifest`, "standalone", and `packages/deadvox/tools/check-install-metadata.mjs`.

- **No `id`.** An `id` resolves against the origin, so a fixed one would merge the frozen playtests with the live game. Without it each copy is identified by its own `start_url`.
- **Scope is the game's folder.** `start_url` and `scope` are relative, so the same file works at an origin root (preview) and under a subfolder (Pages, frozen playtests). The site launcher is a developer entry point and stays outside the scope.
- **No service worker.** Chrome's install criteria don't need one, and offline play is a separate feature.
- **The SVG favicon is the icon.** Chrome's own check decides whether PNG icons are needed, so none are built until it refuses the SVG.
