import type { HandlingQueue, HandSide } from '@skelly/engine/inventory';
import { CABLE_PLUG, CABLE_UNPLUG, REMOTE_PAIR } from '@skelly/engine/session';
import { type BlockEntities, rotatedSize, rotationOf, type Vec3 } from '@skelly/engine/world';

/** Presentation estimates: the share of the job the hand takes to get there, and how fast it comes back. */
const ARRIVAL_SHARE = 0.4;
const RETRACT_REAL_SECONDS = 0.2;

const REACHING = new Set([CABLE_PLUG, CABLE_UNPLUG, REMOTE_PAIR]);

/** The hand a cable or pairing job works with, the world point in metres it works at, and how far along the job is. */
export interface CableReach {
  readonly hand: HandSide;
  readonly point: Readonly<Vec3>;
  readonly progress: number;
}

/** A hand on its way to a point: `amount` is 0 at its hold and 1 at the point, or as near as the arm goes. */
export interface ReachPose {
  readonly hand: HandSide;
  readonly point: Readonly<Vec3>;
  readonly amount: number;
}

/** Reads the running job, which names its hand, piece and socket. */
export const cableReach = (
  job: HandlingQueue['jobs'][number] | undefined,
  entities: BlockEntities,
  blockSize: number,
): CableReach | undefined => {
  if (job?.kind !== 'action' || !REACHING.has(job.jobType) || job.duration <= 0) {
    return undefined;
  }
  const { hand, entityUid, socket } = job.params;
  const entity = entities.byUid(Number(entityUid));
  if (!entity || (hand !== 'left' && hand !== 'right')) {
    return undefined;
  }
  // A pairing works at the box itself, which has no one socket for it.
  const size = rotatedSize(entities.defOf(entity).size, rotationOf(entity));
  const point =
    typeof socket === 'number'
      ? entities.socketPoint(entity, socket)
      : (entity.pos.map((value, axis) => value + size[axis]! / 2) as Vec3);
  return (
    point && {
      hand,
      point: point.map((value) => value * blockSize) as Vec3,
      progress: Math.min(1, job.elapsed / job.duration),
    }
  );
};

/**
 * The hand's place on its way out and back. It follows the job while there is one; a job let go of early leaves no
 * event, so its absence is what takes the hand back, in real time.
 */
export const createReachMotion = () => {
  let pose: ReachPose | undefined;
  return (reach: CableReach | undefined, dt: number): ReachPose | undefined => {
    if (reach) {
      pose = { hand: reach.hand, point: reach.point, amount: Math.min(1, reach.progress / ARRIVAL_SHARE) };
    } else if (pose) {
      const amount = pose.amount - Math.max(0, dt) / RETRACT_REAL_SECONDS;
      pose = amount > 0 ? { ...pose, amount } : undefined;
    }
    return pose;
  };
};
