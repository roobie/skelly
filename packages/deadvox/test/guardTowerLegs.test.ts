// The real guard tower under a horde: what stands on its legs, what its slot lets through and what a horde goes for.
// Why it is built so: `packages/deadvox/docs/holdout.md`, "Large sites".
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import type { BlockBox } from '@skelly/engine/internal/core/structure.ts';
import { createSupport } from '@skelly/engine/internal/core/structureSupport.ts';
import {
  cellsOf,
  compileTemplate,
  placedBlockAt,
  placedCell,
  placedPieces,
  type Turn,
} from '@skelly/engine/internal/core/templates.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { createTerrainEvaluator, makeScale, stepBody, type TerrainPlan, type Vec3, World } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { createPlayerBody, physicsFor } from './playerFixture.ts';

const { registry } = startupContent();
const tower = compileTemplate(registry, registry.templates.get('military_guard_tower')!);
const scale = { ...makeScale(0.5), minCy: 0, maxCy: 0 };
const blockAt = (cell: Vec3, turn: Turn = 0) => placedBlockAt({ template: tower, origin: [0, 0, 0], turn }, cell);
const solidAt = (cell: Vec3, turn: Turn = 0) => registry.blocks[blockAt(cell, turn) ?? 0]?.solid === true;
/** The template's solid cells, as authored. */
const solidCells = [...cellsOf(tower.size)].filter((cell) => solidAt(cell));
const isLeg = (block: number | undefined) => registry.blocks[block ?? 0]?.siegeLeg === true;
/** The lowest cell of each leg, as authored: a blow that breaks a leg takes one cell of it. */
const feet = solidCells.filter((cell) => isLeg(blockAt(cell)) && !isLeg(blockAt([cell[0], cell[1] - 1, cell[2]])));
const [hatch] = placedPieces({ template: tower, origin: [0, 0, 0], turn: 0 }).filter(
  (piece) => registry.furniture.get(piece.furniture)?.door?.hatch,
);
/** The course of the cab's floor, which the hatch lies in. */
const [, deck] = hatch!.pos;

it.each([0, 1, 2, 3] as const)('drops the whole cab with its last leg, in turn %i', (turn) => {
  const placement = { template: tower, origin: [0, 0, 0] as Vec3, turn };
  const turned = (cell: Vec3) => placedCell({ size: tower.size, origin: placement.origin, turn }, cell);
  const cab = solidCells.filter((cell) => cell[1] >= deck).map(turned);
  const held = (fallen: readonly Vec3[]) => {
    const gone = new Set(fallen.map((cell) => turned(cell).join(',')));
    const support = createSupport(registry, {
      blockSize: scale.blockSize,
      minY: -2,
      maxY: tower.size[1] + 1,
      block: (x, y, z) => {
        if (y < 0) {
          return blockAt([0, 0, 0])!;
        }
        return gone.has(`${x},${y},${z}`) ? 0 : (placedBlockAt(placement, [x, y, z]) ?? 0);
      },
      natural: (_x, y) => y < 0,
    });
    return cab.filter((cell) => support.holds(cell)).length;
  };
  expect(feet).toHaveLength(4);
  expect(held([])).toBe(cab.length);
  expect(held(feet.slice(1))).toBeGreaterThan(0);
  expect(held(feet)).toBe(0);
});

it('keeps the player from falling through the slot beside the hatch', () => {
  const inHatch = ([x, , z]: Vec3) =>
    x >= hatch!.pos[0] &&
    x < hatch!.pos[0] + hatch!.size[0] &&
    z >= hatch!.pos[2] &&
    z < hatch!.pos[2] + hatch!.size[2];
  const slot = [...cellsOf(tower.size)].filter((cell) => cell[1] === deck && !solidAt(cell) && !inHatch(cell));
  expect(slot.length).toBeGreaterThan(0);
  const dropped = (x: number, z: number) => {
    const body = createPlayerBody(scale, x, deck + 1.5, z);
    for (let frame = 0; frame < 120; frame++) {
      stepBody(body, 1 / 60, (cx, cy, cz) => solidAt([cx, cy, cz]), physicsFor(scale));
    }
    return body.pos[1];
  };
  const middle = (axis: 0 | 2) => slot.reduce((sum, cell) => sum + cell[axis] + 0.5, 0) / slot.length;
  expect(dropped(middle(0), middle(2))).toBeGreaterThanOrEqual(deck + 1);
  // The hatch's own opening, its lid left out of this solid, is wide enough to fall through.
  expect(dropped(hatch!.pos[0] + hatch!.size[0] / 2, hatch!.pos[2] + hatch!.size[2] / 2)).toBeLessThan(deck);
});

const blockId = (id: string) => registry.blockIds.get(id)!;

/** The tower on flat ground in a session, its legs built of `legs`, with the player in the cab and a wave sent at it. */
const sentAt = (legs: string) => {
  const world = new World();
  const ground = blockId('concrete');
  const structures: BlockBox[] = solidCells.map((cell) => ({
    min: cell,
    max: [cell[0] + 1, cell[1] + 1, cell[2] + 1],
    block: isLeg(blockAt(cell)) ? blockId(legs) : blockAt(cell)!,
  }));
  const terrain: TerrainPlan = {
    seed: 7,
    scale,
    blocks: { grass: ground, dirt: ground, rock: ground, sand: ground, water: ground },
    shape: {
      minHeightMetres: 0,
      maxHeightMetres: 0,
      beachBelowMetres: 0,
      dirtDepthMetres: 1,
      featureSizeMetres: 1,
      octaves: 1,
    },
    site: {
      kind: 'weathering-pad',
      data: {
        blockSize: scale.blockSize,
        padTop: 0,
        heightPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        materialPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        concrete: ground,
        structures: [],
      },
    },
    structures,
  };
  const canonical = new CanonicalTerrain(world, createTerrainEvaluator(terrain));
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    start: 43_200,
    spawn: [3.5, deck + 1, 1.5],
    terrainDestruction: { terrain: canonical, source },
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    ready: () => false,
    actorReady: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  for (let cx = -1; cx <= 1; cx++) {
    for (let cz = -1; cz <= 1; cz++) {
      canonical.ensureColumn(cx, cz);
    }
  }
  session.actors.releaseHorde('wave', registry.actors.get('shambler')!, {
    center: [3.5, 1, -12],
    count: 5,
    target: [3.5, 1, 3.5],
  });
  const hurt = () => feet.filter((cell) => (world.blockDamage.get(cell)?.damage ?? 0) > 0);
  for (let frame = 1; frame <= 60 * 30 && hurt().length === 0; frame++) {
    session.actors.tick(1 / 60, frame / 60);
    if (frame % 30 === 0) {
      session.actors.tickBackground(0.5, frame / 60);
    }
  }
  return { hurt: hurt(), besieging: session.actors.snapshotState().hordes.some(({ siege }) => siege) };
};

it('brings a horde to the legs of the tower its prey is up in', () => {
  const { hurt, besieging } = sentAt('steel_leg');
  expect(besieging).toBe(true);
  expect(hurt).toHaveLength(1);
});

it('leaves a tower on plain joists alone', () => {
  const { hurt, besieging } = sentAt('steel_joist');
  expect(besieging).toBe(false);
  expect(hurt).toEqual([]);
});
