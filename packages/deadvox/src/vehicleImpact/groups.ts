import type { RapierApi } from '../core/rapier.ts';

/** What the vehicle world needs of the Rapier seam: bodies and shapes, the hold of a restraint, and which pairs meet. */
export type ImpactApi = Pick<
  RapierApi,
  'RigidBodyDesc' | 'ColliderDesc' | 'JointData' | 'RigidBodyType' | 'ActiveCollisionTypes' | 'CoefficientCombineRule'
>;
export type ImpactWorld = InstanceType<RapierApi['World']>;
export type ImpactBody = ReturnType<ImpactWorld['createRigidBody']>;
export type ImpactCollider = ReturnType<ImpactWorld['createCollider']>;
export type ImpactManifold = Parameters<Parameters<ImpactWorld['contactPair']>[2]>[0];

const interaction = (membership: number, filter: number): number => (membership << 16) | filter;

/** A participant's proxy belongs to this group alone, so a query can leave participants out by its filter. */
const PARTICIPANT_GROUP = 0x00_04;
/** A build's running gear belongs to this group alone, for the same reason. */
const GEAR_GROUP = 0x00_08;
/**
 * Terrain and hulls have groups of their own because Rapier enables a pair when either collider's active types allow it:
 * the terrain's default types would otherwise let running gear, which is limited to dynamic pairs, meet the ground it
 * rolls on, and the gear's filter would admit anything that is in every group.
 */
const TERRAIN_GROUP = 0x00_01;
const HULL_GROUP = 0x00_02;

export const PARTICIPANT_GROUPS = interaction(PARTICIPANT_GROUP, 0xff_ff);
/** Running gear meets participants and nothing else. */
export const GEAR_GROUPS = interaction(GEAR_GROUP, PARTICIPANT_GROUP);
export const TERRAIN_GROUPS = interaction(TERRAIN_GROUP, 0xff_ff);
export const HULL_GROUPS = interaction(HULL_GROUP, 0xff_ff);

/**
 * What a suspension query meets: terrain, hulls and other builds' bodies, never a participant and never running gear. A
 * participant under a wheel is met by the wheel's collider in the solve, which gives both sides their impulse, instead
 * of becoming ground the suspension stands on without a reaction.
 */
export const SUSPENSION_QUERY_GROUPS = interaction(0xff_ff, 0xff_ff & ~(PARTICIPANT_GROUP | GEAR_GROUP));
