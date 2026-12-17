/** The contact model a contact group replays is the group's name after this prefix. */
export const CONTACT_GROUP_PREFIX = 'contact-';

/** The browser engines each group compares with its Node reference. */
export const FEASIBILITY_ENGINES = ['chromium', 'firefox', 'webkit'];

/** Out of CI pending the cause of its unexplained stall (#2670); its package script keeps it runnable. */
const QUARANTINED_GROUP = 'driving firefox';

/**
 * The stage's CI steps, each a group and the one browser engine it runs on; the Node reference runs in each. A step per
 * browser keeps one engine's slow launch or stall from spending another's bound, and its step time names the engine.
 * The contact replays also outgrow one bounded step, so each contact model gets a group. The models are written out
 * because the workflow names each step by hand: `test/browser-ci-manifest.mjs` ties those steps to this list, and
 * `vehicle-feasibility.mjs` checks that the contact groups name every contact model.
 */
export const defaultGroups = [
  'driving',
  ...['arcade', 'raycast', 'jointed'].map((model) => `${CONTACT_GROUP_PREFIX}${model}`),
  'f64',
  'moving-body',
]
  .flatMap((group) => FEASIBILITY_ENGINES.map((engine) => `${group} ${engine}`))
  .filter((step) => step !== QUARANTINED_GROUP);
