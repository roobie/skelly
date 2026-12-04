/**
 * The stage's CI steps, each a group and the engines it runs on. Driving gets a step for each browser because its
 * trajectories and contact replays on four engines outgrow one bounded step; the Node reference runs in each.
 */
export const defaultGroups = ['driving chromium', 'driving firefox', 'driving webkit', 'f64', 'moving-body'];
