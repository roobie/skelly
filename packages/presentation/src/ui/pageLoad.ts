// The one owner of every page load the game starts and of the browser's leave ask those loads pass. Why: see
// `packages/deadvox/DESIGN.md`, "Saves". Lint fails a direct load anywhere else in game code; see
// `tools/lint/game-page-load.grit`.

let gameStartedLoad = false;

const start = (load: () => void): void => {
  gameStartedLoad = true;
  load();
};

/** Reloads the page for a button or recovery the game offers. */
export const reloadPage = (): void => start(() => location.reload());

/**
 * Opens `href` for a button the game offers. A hash-only change reloads through `reloadForHashChange`. The current
 * address reloads, because assigning it fires no `hashchange`: nothing would load, and the pass would outlive the
 * press.
 */
export const openPage = (href: string): void =>
  start(() => (new URL(href, location.href).href === location.href ? location.reload() : location.assign(href)));

/** Replaces the page with `href`, leaving no history entry, for a load the game starts. */
export const replacePage = (href: string): void => start(() => location.replace(href));

/**
 * Reloads after the hash changed, because the game reads its hash only at startup. It passes the leave ask only
 * when the game itself changed the hash through `openPage`; a hash the player edits or follows still asks.
 */
export const reloadForHashChange = (): void => location.reload();

/** Asks the browser to confirm leaving whenever `shouldAsk` holds, except during a load the game started. */
export const askBeforePageLeave = (shouldAsk: () => boolean): void => {
  globalThis.addEventListener('beforeunload', (event) => {
    if (!gameStartedLoad && shouldAsk()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
};
