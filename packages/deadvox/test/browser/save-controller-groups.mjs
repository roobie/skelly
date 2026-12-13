/**
 * Share the group names so the CI manifest can check local and hosted commands without starting a browser.
 * See `docs/browser-ci.md`, "Browser CI ownership and evidence".
 */
export const saveControllerGroups = Object.freeze(/** @type {const} */ (['reentry', 'practice', 'recovery', 'debug']));
