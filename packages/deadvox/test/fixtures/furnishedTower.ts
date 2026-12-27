// The guard tower as a game stands it: its blocks, its furniture through the placement path and a player with physics.
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { PlacementColumns } from '@skelly/engine/internal/core/placementColumns.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import type { BlockBox } from '@skelly/engine/internal/core/structure.ts';
import { cellsOf, compileTemplate, placedBlockAt, type Turn } from '@skelly/engine/internal/core/templates.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import {
  createTerrainEvaluator,
  makeScale,
  type TerrainPlan,
  type Vec3,
  World,
  worldSolid,
} from '@skelly/engine/world';
import { stackActorFigureFiles } from '../baseContentFiles.ts';
import { startupContent } from '../baseRegistry.ts';

export const { registry } = startupContent();
export const tower = compileTemplate(registry, registry.templates.get('military_guard_tower')!);
export const scale = { ...makeScale(0.5), minCy: 0, maxCy: 0 };
export const isLeg = (block: number | undefined) => registry.blocks[block ?? 0]?.siegeLeg !== undefined;

/** The tower's own blocks in a turn, by the cell they stand in. */
export const towerCells = (turn: Turn): { cell: Vec3; block: number }[] =>
  [...cellsOf(tower.size)].flatMap((cell) => {
    const block = placedBlockAt({ template: tower, origin: [0, 0, 0], turn }, cell) ?? 0;
    return registry.blocks[block]?.solid ? [{ cell, block }] : [];
  });

export interface FurnishedTower {
  readonly turn?: Turn;
  readonly spawn: Vec3;
  /** A block every leg is built of in the place of its own. */
  readonly legs?: string;
}

export const furnishedTower = ({ turn = 0, spawn, legs }: FurnishedTower) => {
  const world = new World();
  const ground = registry.blockIds.get('concrete')!;
  const structures: BlockBox[] = towerCells(turn).map(({ cell, block }) => ({
    min: cell,
    max: [cell[0] + 1, cell[1] + 1, cell[2] + 1],
    block: legs && isLeg(block) ? registry.blockIds.get(legs)! : block,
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
  const placed = new PlacementColumns([{ template: tower, origin: [0, 0, 0], turn }], []);
  const source: ColumnSource = {
    furnitureIn: (cx, cz) => placed.furnitureIn({ seed: 7, registry }, [cx, cz], []),
    lootPointsIn: () => [],
    supplySourcesIn: (area) => placed.supplySourcesIn(area),
    actorsIn: () => [],
  };
  let intent = IDLE;
  let yaw = 0;
  let stanceKey: 'crouch' | 'prone' | undefined;
  let solid = (_x: number, _y: number, _z: number): boolean => false;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    start: 43_200,
    spawn,
    terrainDestruction: { terrain: canonical, source },
    isSolid: (x, y, z) => solid(x, y, z),
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => intent,
      consumeStanceToggle: () => {
        const pressed = stanceKey;
        stanceKey = undefined;
        return pressed;
      },
      yaw: () => yaw,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  solid = worldSolid(world, registry, session.inventory.entities);
  for (let cx = -1; cx <= 1; cx++) {
    for (let cz = -1; cz <= 1; cz++) {
      canonical.ensureColumn(cx, cz);
      session.onColumn(cx, cz, source);
    }
  }
  const step = (seconds: number): void => {
    for (let frame = 0; frame < Math.round(seconds * 20); frame++) {
      session.frame(0.05);
    }
  };
  return {
    session,
    world,
    canonical,
    step,
    /** Holds these keys until told otherwise. */
    drive: (next: Partial<typeof IDLE>, facing = yaw) => {
      intent = { ...IDLE, ...next };
      yaw = facing;
    },
    /** Presses a stance key once. */
    press: (key: 'crouch' | 'prone') => {
      stanceKey = key;
    },
    /** A blow that breaks whatever cell it lands on. */
    strike: (cell: Vec3) => session.strikeTerrainCell(cell, { strength: 1000, kind: 'blunt' }, 'force'),
    /** Runs until nothing more is waiting to fall. */
    settle: () => {
      for (let seconds = 0; seconds < 120; seconds++) {
        step(1);
        if (!world.support.cascading) {
          return;
        }
      }
      throw new Error('The cascade did not end');
    },
  };
};
