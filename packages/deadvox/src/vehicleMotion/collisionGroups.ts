/**
 * What collides with what in the solver: the moving car meets terrain, builds and fixtures, and its suspension casts
 * see only terrain and builds, so what people later touch can stand on the wheels without the springs standing on it,
 * and a car is stopped by furniture and doors rather than climbing them.
 */

const TERRAIN = 0b001;
const BUILD = 0b010;
const CAR = 0b100;
const FIXTURE = 0b1000;
const WALL = 0b1_0000;
const ALL = 0xff_ff;

/** Rapier's interaction groups: the groups a collider is in, and the groups it meets. */
const groups = (memberships: number, meets: number): number => memberships * 0x1_00_00 + meets;

/** The groups a collider of `interaction` groups is in, which say what it is. */
export const membershipsOf = (interaction: number): number => Math.floor(interaction / 0x1_00_00);
/** `interaction` groups that meet nothing, in the groups they were in. */
export const meetingNothing = (interaction: number): number => groups(membershipsOf(interaction), 0);
/** Whether `interaction` groups meet nothing. */
export const meetsNothing = (interaction: number): boolean => interaction === meetingNothing(interaction);
/** `interaction` groups that meet anything, in the groups they were in. */
export const meetingAnything = (interaction: number): number => groups(membershipsOf(interaction), ALL);

/** Ground and structures, which meet anything. */
export const TERRAIN_GROUPS = groups(TERRAIN, ALL);
/** A build at rest, which meets anything. */
export const BUILD_GROUPS = groups(BUILD, ALL);
/** Furniture, doors and windows, which meet anything. */
export const FIXTURE_GROUPS = groups(FIXTURE, ALL);
/** What stands for the things the car is being eased out of, which meets anything. */
export const WALL_GROUPS = groups(WALL, ALL);
/** The moving car's envelopes, which meet ground, builds, fixtures and walls alone. */
export const CAR_GROUPS = groups(CAR, TERRAIN | BUILD | FIXTURE | WALL);
/** A suspension cast, which finds ground and builds alone. */
export const SUSPENSION_GROUPS = groups(ALL, TERRAIN | BUILD);
