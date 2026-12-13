/**
 * Save-controller regression groups run as separate bounded invocations so each stays clear of runner variance.
 * See `docs/browser-ci.md`, "Browser CI ownership and evidence".
 */
export const saveControllerGroups = Object.freeze(/** @type {const} */ (['reentry', 'practice', 'recovery', 'debug']));
