// The one owner of every page load the game starts and of the browser's leave ask those loads pass. Why: see
// `packages/deadvox/DESIGN.md`, "Saves". Lint fails a direct load anywhere else in game code; see
// `tools/lint/game-page-load.grit`.
//
// Browsers fire `beforeunload` inside the `location` call that starts a load, so the pass lasts only for that call.
// A load that is stopped, fails or throws therefore leaves the ask armed, and a browser that fired the event later
// would ask rather than pass.

let passing = false;
/** The address a game-made hash change leads to, until the reload for that change. */
let gameHashChange: string | undefined;

const pass = (load: () => void): void => {
  passing = true;
  try {
    load();
  } finally {
    passing = false;
  }
};

const withoutHash = (url: URL): string => {
  const bare = new URL(url);
  bare.hash = '';
  return bare.href;
};

/** Reloads the page for a button or recovery the game offers. */
export const reloadPage = (): void => pass(() => location.reload());

/**
 * Opens `href` for a button the game offers. The current address loads nothing, since assigning it fires no
 * `hashchange`. A hash-only change loads through `reloadForHashChange`.
 */
export const openPage = (href: string): void => {
  const target = new URL(href, location.href);
  if (target.href === location.href) {
    return;
  }
  if (target.hash !== '' && withoutHash(target) === withoutHash(new URL(location.href))) {
    gameHashChange = target.href;
    location.assign(target.href);
    return;
  }
  pass(() => location.assign(target.href));
};

/** Replaces the page with `href`, leaving no history entry, for a load the game starts. */
export const replacePage = (href: string): void => pass(() => location.replace(href));

/**
 * Reloads after the hash changed, because the game reads its hash only at startup. It passes the leave ask only
 * when the game itself changed the hash through `openPage`; a hash the player edits or follows still asks.
 */
export const reloadForHashChange = (): void => {
  const gameMade = gameHashChange === location.href;
  gameHashChange = undefined;
  if (gameMade) {
    pass(() => location.reload());
  } else {
    location.reload();
  }
};

/** Asks the browser to confirm leaving whenever `shouldAsk` holds, except during a load the game starts. */
export const askBeforePageLeave = (shouldAsk: () => boolean): void => {
  globalThis.addEventListener('beforeunload', (event) => {
    if (!passing && shouldAsk()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
};
