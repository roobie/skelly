/** The contact model a contact group replays is the group's name after this prefix. */
export const CONTACT_GROUP_PREFIX = 'contact-';

/**
 * The stage's CI steps, each a group and the engines it runs on. The contact replays outgrow one bounded step, so each
 * contact model gets a group and each browser a step of it; the Node reference runs in each. The driving trajectories
 * are cheap, so one step compares them in every engine. The models are written out because the workflow names each step
 * by hand: `test/browser-ci-manifest.mjs` ties those steps to this list, and `vehicle-feasibility.mjs` checks that the
 * contact groups name every contact model.
 */
export const defaultGroups = [
  'driving',
  ...['arcade', 'raycast', 'jointed'].flatMap((model) =>
    ['chromium', 'firefox', 'webkit'].map((engine) => `${CONTACT_GROUP_PREFIX}${model} ${engine}`),
  ),
  'f64',
  'moving-body',
];
