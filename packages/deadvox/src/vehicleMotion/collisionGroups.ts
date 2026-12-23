/**
 * What collides with what in the solver: the moving car meets terrain, builds and fixtures, and its suspension casts
 * see only terrain and builds, so what people later touch can stand on the wheels without the springs standing on it,
 * and a car is stopped by furniture and doors rather than climbing them.
 */

const TERRAIN = 0b001;
const BUILD = 0b010;
const CAR = 0b100;
const FIXTURE = 0b1000;
const ALL = 0xff_ff;

/** Rapier's interaction groups: the groups a collider is in, and the groups it meets. */
const groups = (memberships: number, meets: number): number => memberships * 0x1_00_00 + meets;

/** Ground and structures, which meet anything. */
export const TERRAIN_GROUPS = groups(TERRAIN, ALL);
/** A build at rest, which meets anything. */
export const BUILD_GROUPS = groups(BUILD, ALL);
/** Furniture, doors and windows, which meet anything. */
export const FIXTURE_GROUPS = groups(FIXTURE, ALL);
/** The moving car's envelopes, which meet ground, builds and fixtures alone. */
export const CAR_GROUPS = groups(CAR, TERRAIN | BUILD | FIXTURE);
/** A suspension cast, which finds ground and builds alone. */
export const SUSPENSION_GROUPS = groups(ALL, TERRAIN | BUILD);
