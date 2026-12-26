import { requireDayCycle } from '@skelly/engine/content';
import { bashBlock } from '@skelly/engine/internal/core/blockDamage.ts';
import { LegSearches } from '@skelly/engine/internal/core/siegeLegs.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { type Actor, dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

// A horde takes a tower's legs away from prey it has noticed up on it (`packages/deadvox/DESIGN.md`, "Hordes at a
// tower's legs").
const registry = baseRegistry();
const SHAMBLER = registry.actors.get('shambler')!;
const LEG = registry.blocks[registry.blockIds.get('steel_leg')!]!;
const LEG_MATERIAL = registry.blockMaterials.get(LEG.material)!;
const SCALE = makeScale(0.5);
const BACKGROUND_SIM_SECONDS = 0.5;
/** Short enough to see it wear off, and far longer than any run that must find it still standing. */
const REFUSAL_SIM_SECONDS = simSeconds(120);

/** The tower's legs, 4 m apart, on ground whose top cells are at y = 0; its deck would be at `DECK`. */
const LEGS: readonly Vec3[] = [
  [0, 1, 0],
  [0, 1, 7],
  [7, 1, 0],
  [7, 1, 7],
];
const DECK = 9;
/** Prey on the deck at the side the hordes come from. */
const ON_DECK: Vec3 = [3.5, DECK + 1, 0.5];
const NOWHERE: Vec3 = [1000, 1, 1000];
const NORTH: Vec3 = [1, 1, -12];
const SOUTH: Vec3 = [1, 1, 19];
const AT_TOWER: Vec3 = [3.5, 1, 3.5];

interface Group {
  readonly from: Vec3;
  readonly count: number;
}

/** Legs standing on flat ground, and hordes released at them with a player the test places and sounds. */
const siege = (
  groups: readonly Group[],
  {
    player = ON_DECK,
    noiseAt,
    ledge = false,
    built = true,
  }: { player?: Vec3; noiseAt?: Vec3; ledge?: boolean; built?: boolean } = {},
) => {
  const type: typeof SHAMBLER = {
    ...SHAMBLER,
    agent: { ...SHAMBLER.agent!, hordeSiegeRefusalSimSeconds: REFUSAL_SIM_SECONDS },
  };
  const state = { player, noiseAt };
  const damage = new Map<string, number>();
  const fallen = new Set<string>();
  const column = (x: number, z: number) => LEGS.find((leg) => leg[0] === x && leg[2] === z);
  // The world reports its changes, as the game's does; `build` puts up legs that were not there.
  const watchers: ((cx: number, cy: number, cz: number, cell?: Readonly<Vec3>) => void)[] = [];
  const report = ([x, y, z]: Vec3) => {
    for (const changed of watchers) {
      changed(x >> 5, y >> 5, z >> 5, [x, y, z]);
    }
  };
  let standing = built;
  let searches = 0;
  const isLeg = ([x, y, z]: Vec3) =>
    standing && column(x, z) !== undefined && y >= 1 && y < DECK && !(y === 1 && fallen.has(`${x},${z}`));
  // A ledge half a metre high, north of the legs.
  const solid: SolidAt = (x, y, z) => y <= 0 || isLeg([x, y, z]) || (ledge && y === 1 && z < -1);
  let noiseId = 0;
  let now = 0;
  let hurts = 0;
  /** The legs struck, in the order each was first struck. */
  const struck: string[] = [];
  const sense = (): PlayerSense => ({
    pos: state.player,
    facing: [0, 0, 1],
    movement: 'still',
    lit: false,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
    noises: state.noiseAt ? [{ id: noiseId, pos: state.noiseAt, radiusMetres: 200, expiresAt: now + 1 }] : [],
  });
  const createSystem = () =>
    new ActorSystem({
      player: sense,
      isSolid: solid,
      isOpaque: solid,
      isSoundBlocking: (_x, y) => y <= 0,
      dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
      blockSize: SCALE.blockSize,
      physics: physicsFor(SCALE),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      activeActorRadiusMetres: 10_000,
      hurtPlayer: () => {
        hurts += 1;
      },
      legTerrain: {
        // Asked once by every search around a place, before it reads any cell.
        mayHoldLeg: () => {
          searches += 1;
          return true;
        },
        kind: (cell) => {
          if (isLeg(cell)) {
            return 'leg';
          }
          return cell[1] <= 0 ? 'footing' : 'other';
        },
        damage: (cell) => damage.get(cell.join(',')) ?? 0,
      },
      watchChunks: (changed) => {
        watchers.push(changed);
        return () => undefined;
      },
      strikeLeg: (cell, blow, together) => {
        const key = cell.join(',');
        const cellState = { material: LEG_MATERIAL, damage: damage.get(key) ?? 0 };
        const hit = bashBlock(cellState, blow, together, LEG.siegeLeg!.durability);
        if (!struck.includes(key)) {
          struck.push(key);
        }
        if (hit.outcome === 'broken') {
          fallen.add(`${cell[0]},${cell[2]}`);
          report([cell[0], cell[1], cell[2]]);
        } else {
          damage.set(key, hit.damage);
        }
        return { outcome: hit.outcome, shoved: false };
      },
    });
  let system = createSystem();
  groups.forEach(({ from, count }, index) => {
    system.releaseHorde(`h${index}`, type, { center: from, count, target: AT_TOWER });
  });
  let frame = 0;
  const hordes = () => system.snapshotState().hordes;
  const run = (seconds: number, until: () => boolean = () => false) => {
    const end = frame + Math.round(seconds * 60);
    while (frame < end && !until()) {
      system.tick(1 / 60);
      frame += 1;
      now = frame / 60;
      if (frame % Math.round(BACKGROUND_SIM_SECONDS * 60) === 0) {
        noiseId += 1;
        system.tickBackground(BACKGROUND_SIM_SECONDS, now);
      }
    }
  };
  return {
    state,
    run,
    hordes,
    struck,
    fallen,
    hurts: () => hurts,
    searches: () => searches,
    build: () => {
      standing = true;
      for (const leg of LEGS) {
        report(leg);
      }
    },
    members: () => [...system.store.entries()].map(([, actor]) => actor as Actor),
    besieging: () => hordes().filter((horde) => horde.siege).length,
    refusals: () => hordes().filter((horde) => horde.refused).length,
    damaged: () => [...damage.entries()].filter(([, amount]) => amount > 0).map(([cell]) => cell),
    /** Saves and loads the actors into a fresh system, over the same legs. */
    reload: () => {
      const snapshot = system.snapshotState();
      system = createSystem();
      system.restoreState(snapshot, (id) => (id === type.id ? type : registry.actors.get(id)));
    },
  };
};

const FIVE: readonly Group[] = [{ from: NORTH, count: 5 }];
const TWO: readonly Group[] = [{ from: NORTH, count: 2 }];

it('besieges a tower once it sees its prey up on it', () => {
  const tower = siege(FIVE);
  tower.run(30, () => tower.damaged().length > 0);
  expect(tower.besieging()).toBe(1);
  expect(tower.damaged()).toHaveLength(1);
});

it('besieges a tower once it hears its prey near from up on it', () => {
  const tower = siege(FIVE, { player: NOWHERE, noiseAt: [3.5, DECK + 1.5, 3.5] });
  tower.run(30, () => tower.damaged().length > 0);
  expect(tower.besieging()).toBe(1);
  expect(tower.damaged()).toHaveLength(1);
});

it.each([
  ['sees its prey on the ground among the legs', { player: [3.5, 1, 3.5] as Vec3 }],
  [
    'hears its prey from the foot of the legs, as blows on them sound',
    { player: NOWHERE, noiseAt: [0.5, 1.5, 0.5] as Vec3 },
  ],
  ['is merely sent to the tower', { player: NOWHERE }],
])('starts no siege when a horde %s', (_, options) => {
  const tower = siege(FIVE, options);
  tower.run(40);
  expect(tower.besieging()).toBe(0);
  expect(tower.struck).toEqual([]);
});

it('searches a place once for all who notice their prey there, until terrain near it changes', () => {
  const tower = siege(FIVE, { built: false });
  // All five have the player in sight, in one cell.
  tower.run(5);
  expect(tower.searches()).toBe(1);
  tower.build();
  tower.run(30, () => tower.besieging() === 1);
  expect(tower.besieging()).toBe(1);
  expect(tower.searches()).toBe(2);
});

it('finds a leg in the outermost cell that a place in the searched cell can reach, on every side', () => {
  const legs: Vec3[] = [
    [31, 1, 23],
    [15, 1, 23],
    [23, 1, 31],
    [23, 1, 15],
  ];
  const searches = new LegSearches(
    {
      kind: ([x, y, z]) => {
        if (y === 1 && legs.some((leg) => leg[0] === x && leg[2] === z)) {
          return 'leg';
        }
        return y <= 0 ? 'footing' : 'other';
      },
      damage: () => 0,
    },
    { blockSize: 0.5, keeps: false },
  );
  // Four places in one cell, each against the side that faces its leg.
  const places: Vec3[] = [
    [23.9, DECK, 23.5],
    [23.1, DECK, 23.5],
    [23.5, DECK, 23.9],
    [23.5, DECK, 23.1],
  ];
  expect(places.map((place) => searches.near(place, 4))).toEqual(legs.map((leg) => [leg]));
});

it('lets two hordes of two, from opposite sides, hurt one leg together', () => {
  const tower = siege([
    { from: NORTH, count: 2 },
    { from: SOUTH, count: 2 },
  ]);
  tower.run(60, () => tower.damaged().length > 0);
  expect(tower.damaged()).toHaveLength(1);
});

it('leaves a leg unharmed by two shamblers, who give the tower up for a while', () => {
  const tower = siege(TWO);
  tower.run(30, () => tower.struck.length > 0);
  expect(tower.struck).toHaveLength(1);
  tower.run(90, () => tower.refusals() === 1);
  expect(tower.refusals()).toBe(1);
  expect(tower.damaged()).toEqual([]);
  // The prey is still in sight up there, and the refusal holds until it has worn off.
  tower.run(REFUSAL_SIM_SECONDS / 2);
  expect(tower.besieging()).toBe(0);
  tower.run(REFUSAL_SIM_SECONDS, () => tower.besieging() === 1);
  expect(tower.besieging()).toBe(1);
});

it('goes on to the next leg once one has fallen, though it is the farthest from the player', () => {
  const tower = siege(FIVE, { player: [6.5, DECK + 1, 0.5] });
  tower.run(400, () => tower.struck.length > 1);
  expect([...tower.fallen]).toEqual(['0,0']);
  expect(tower.struck).toEqual(['0,1,0', '0,1,7']);
});

it('has a member strike the player it can reach rather than its leg', () => {
  // High enough over the legs' foot to be up on the tower, and within a grab from the ledge the member comes along.
  const tower = siege([{ from: [1, 2, -12], count: 1 }], { player: [0.5, 4.5, -2], ledge: true });
  tower.run(40);
  expect(tower.besieging()).toBe(1);
  expect(tower.hurts()).toBeGreaterThan(0);
  expect(tower.struck).toEqual([]);
});

it.each([
  [
    'seen on the ground',
    (tower: ReturnType<typeof siege>) => {
      tower.state.player = [3.5, 1, 3.5];
    },
  ],
  [
    'heard near from the ground away from the tower',
    (tower: ReturnType<typeof siege>) => {
      tower.state.player = NOWHERE;
      tower.state.noiseAt = [3.5, 1, -30];
    },
  ],
])('ends a siege once its prey is %s', (_, move) => {
  const tower = siege(FIVE);
  tower.run(30, () => tower.damaged().length > 0);
  expect(tower.besieging()).toBe(1);
  move(tower);
  tower.run(15, () => tower.besieging() === 0);
  expect(tower.besieging()).toBe(0);
});

it('carries a siege across a save and load', () => {
  const tower = siege(FIVE, { player: ON_DECK });
  tower.run(30, () => tower.damaged().length > 0);
  // Out of sight and silent from here on, so only what was saved can keep the horde at the leg.
  tower.state.player = NOWHERE;
  const [saved] = tower.hordes();
  tower.reload();
  expect(tower.hordes()[0]!.siege).toEqual(saved!.siege);
  tower.run(400, () => tower.fallen.size > 0);
  expect([...tower.fallen]).toEqual(['0,0']);
});

it('carries a refusal across a save and load', () => {
  const tower = siege(TWO);
  tower.run(120, () => tower.refusals() === 1);
  expect(tower.refusals()).toBe(1);
  tower.run(REFUSAL_SIM_SECONDS / 2);
  const left = () => tower.hordes()[0]!.refused!.remainingSimSeconds;
  const saved = left();
  expect(saved).toBeLessThan(REFUSAL_SIM_SECONDS * 0.6);
  tower.reload();
  expect(left()).toBe(saved);
  // Both sides of its end: still refused just before the time left has passed, gone for again just after.
  tower.run(saved - 2);
  expect(tower.refusals()).toBe(1);
  expect(tower.besieging()).toBe(0);
  tower.run(4, () => tower.besieging() === 1);
  expect(tower.refusals()).toBe(0);
  expect(tower.besieging()).toBe(1);
});
