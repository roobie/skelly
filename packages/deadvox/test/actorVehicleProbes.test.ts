import { type ActorDef, requireDayCycle } from '@skelly/engine/content';
import { boxSource, type ConvexPiece, convexPiece } from '@skelly/engine/internal/core/convexQuery.ts';
import { simRate } from '@skelly/engine/internal/core/time.ts';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { bashStrikeFixture } from './fixtures/bodyStrike.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { solidsOver } from './vehicleHullSupport.ts';

// An actor chases the player along +x over a floor at height 0. The cells a vehicle fills and the pieces it is solid
// with are given apart, so a case can tell which one a look ahead asked.

const registry = baseRegistry();
const SCALE = makeScale(0.5);
const figure = registry.actors.get('shambler')!;
const CHASER: ActorDef = {
  ...figure,
  chaseMotion: {
    ...figure.chaseMotion!,
    swayDegrees: 0,
    speedMultiplier: { min: 1, max: 1 },
    stumbleChancePerSimSecond: simRate(0),
  },
  agent: { ...figure.agent!, sight: 25, nightSight: 25, sightCone: 60, lightSightScale: 1 },
  speed: { ...figure.speed, chaseMetresPerSimSecond: simRate(1.4) },
  jumpMetresPerSimSecond: simRate(4.7),
};

const floor: SolidAt = (_x, y) => y < 0;

const piece = (min: Vec3, max: Vec3): ConvexPiece => convexPiece(boxSource({ min, max }));

interface Scene {
  /** The cells a vehicle fills, over the floor. */
  filled?: SolidAt;
  pieces?: readonly ConvexPiece[];
  /** Terrain standing on the floor. */
  ledge?: SolidAt;
  type?: ActorDef;
  seconds?: number;
}

const chase = ({ filled = () => false, pieces = [], ledge = () => false, type = CHASER, seconds = 6 }: Scene) => {
  const ground: SolidAt = (x, y, z) => floor(x, y, z) || ledge(x, y, z);
  const bash = bashStrikeFixture(registry, { impulse: 5, damageKind: 'blunt' });
  const player: PlayerSense = {
    pos: [12, 0, 0.5],
    facing: [-1, 0, 0],
    movement: 'sprinting',
    lit: false,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
  };
  let bashes = 0;
  const system = new ActorSystem({
    meleeClasses: bash.meleeClasses,
    damageKinds: bash.damageKinds,
    player: () => player,
    isSolid: (x, y, z) => ground(x, y, z) || filled(x, y, z),
    bodySolid: ground,
    isOpaque: () => false,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: SCALE.blockSize,
    physics: { ...physicsFor(SCALE), vehicles: solidsOver(pieces) },
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    hurtPlayer: () => undefined,
    bashableAhead: () => true,
    bashObstacle: () => {
      bashes += 1;
      return { outcome: 'resisted', shoved: false };
    },
  });
  const actor = system.store.get(system.add(bash.bashing(type), [0, 0, 0.5], [1, 0, 0]))!;
  let [rising, contact] = [0, false];
  for (let frame = 0; frame < seconds * 60; frame++) {
    system.tick(1 / 60);
    rising = Math.max(rising, actor.body.vel[1]);
    // Only once it is near the pieces: an actor still getting under way can read as held before it meets anything.
    contact ||= actor.body.pos[0] > 2.3 && actor.obstacleContact === true;
  }
  return { actor, rising, contact, bashes };
};

describe('what an actor finds ahead of it beside a vehicle', () => {
  const jumper: ActorDef = { ...CHASER, canJumpObstacles: true };

  it('does not jump at cells a vehicle fills where no piece of it is', () => {
    const { actor, rising } = chase({ type: jumper, filled: (x, y) => x === 3 && y >= 0 && y < 2 });
    expect(actor.body.pos[0]).toBeGreaterThan(4);
    expect(rising).toBe(0);
  });

  it('jumps at a piece too high to step over', () => {
    const { rising } = chase({ type: jumper, pieces: [piece([3, 0, -4], [4, 1.6, 5])] });
    expect(rising).toBeGreaterThan(0);
  });

  it('does not jump at a ledge under a piece that hangs where the jump would take it', () => {
    const ledge: SolidAt = (x, y) => x >= 3 && y >= 0 && y < 2;
    expect(chase({ type: jumper, ledge }).rising, 'with nothing over the ledge').toBeGreaterThan(0);
    expect(chase({ type: jumper, ledge, pieces: [piece([3, 4, -40], [5, 9, 41])] }).rising).toBe(0);
  });

  it('knows it is held by a piece that stands within cells it already stands clear in', () => {
    const { actor, contact } = chase({
      pieces: [piece([3.5, 0, -40], [3.6, 6, 41])],
      filled: (x, y) => x === 3 && y >= 2 && y < 4,
    });
    expect(actor.body.pos[0]).toBeLessThan(3.5);
    expect(contact).toBe(true);
  });

  it('does not strike a vehicle it can walk around, though the cells beside it are filled', () => {
    const { contact, bashes } = chase({
      pieces: [piece([3, 0, 0], [3.5, 4, 1])],
      filled: (x, y, z) => x === 3 && y >= 0 && y < 4 && z >= -6 && z <= 6,
      seconds: 3,
    });
    expect(contact).toBe(true);
    expect(bashes).toBe(0);
  });
});
