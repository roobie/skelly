import type { SightLine, SightLook, Viewpoint } from '@skelly/engine/internal/core/actorSystem.ts';
import { worldOpaque, worldSolid } from '@skelly/engine/internal/core/collision.ts';
import type { Body } from '@skelly/engine/internal/core/physics.ts';
import type { WorldBox } from '@skelly/engine/internal/core/powerInstruments.ts';
import { Rng } from '@skelly/engine/internal/core/random.ts';
import { lineStop, type RayAt, rayBox } from '@skelly/engine/internal/core/raycast.ts';
import { Turrets } from '@skelly/engine/internal/core/turret.ts';
import { BlockEntities, makeScale, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { barrierRegistry, standPiece } from './turretBarriers.ts';
import { turretSpec } from './turretFixture.ts';

const registry = barrierRegistry();

/** The point `blocks` past `to` on the line from `from`. */
const lineStep = (from: Vec3, to: Vec3, blocks: number): Vec3 => {
  const length = Math.hypot(...to.map((value, axis) => value - from[axis]!));
  return to.map((value, axis) => value + ((value - from[axis]!) / length) * blocks) as Vec3;
};

interface Yard {
  readonly eyeHeight?: number;
  readonly type?: string;
  /** How far down +z it stands. */
  readonly at?: number;
  readonly isLoaded?: (x: number, z: number) => boolean;
  /** Stands in for the world's own answer to what stops a view. */
  readonly sightCells?: RayAt;
}

const pointOf = (from: Vec3, { direction, distance }: SightLine): Vec3 =>
  from.map((value, axis) => value + direction[axis]! * distance) as Vec3;

/** An actor down +z from a viewpoint, 4 blocks unless a case says otherwise, with what `barrier` puts between them. */
const yard = (
  barrier: (world: World, entities: BlockEntities) => void,
  { eyeHeight = 3, type = 'shambler', at = 4.5, isLoaded, sightCells }: Yard = {},
) => {
  const world = new World();
  const entities = new BlockEntities(registry);
  for (let x = -4; x < 5; x++) {
    for (let z = -2; z < 12; z++) {
      world.setBlock(x, 0, z, registry.blockIds.get('stone')!);
    }
  }
  barrier(world, entities);
  const system = new ActorSystem({
    isSolid: worldSolid(world, registry, entities),
    isOpaque: worldOpaque(world, registry, entities),
    isLoaded,
    ...(sightCells ? { sightCells } : {}),
    player: () => ({
      pos: [-30, 1, -30],
      facing: [1, 0, 0],
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: 1,
    }),
    dayPhase: () => dayStateAtHour(12),
    blockSize: 0.5,
    physics: physicsFor(makeScale(0.5)),
    tuning: TEST_SENSE_TUNING,
    hurtPlayer: () => undefined,
    actorFigureFiles: stackActorFigureFiles(registry),
  });
  const add = (z: number) => system.add(registry.actors.get(type)!, [0.5, 1, z], [0, 0, -1]);
  const id = add(at);
  /** Another of the same actor whose chest is at a point; lower down a line could pass between its limbs. */
  const addAround = ([x, y, z]: Vec3) =>
    system.add(registry.actors.get(type)!, [x, y - system.store.get(id)!.body.height * 0.7, z], [0, 0, -1]);
  const origin: Vec3 = [0.5, eyeHeight, 0.5];
  const health = (of = id) => ({ ...system.store.get(of)!.regions });
  /** The regions of an actor that hold less than they did in `before`. */
  const lost = (before: Partial<Record<string, number>>, of = id) =>
    Object.entries(health(of)).flatMap(([region, left]) => (left < before[region]! ? [region] : []));
  /** A beam along a line, as far as a turret sends it: to what was seen, or its whole range at nothing seen. */
  const along = (line: SightLine | undefined, damage: number = turretSpec.beam.damage) => {
    const delta = [0.5, 3, 4.5].map((value, axis) => value - origin[axis]!) as Vec3;
    const length = Math.hypot(...delta);
    return {
      damageKind: turretSpec.beam.kind,
      origin,
      direction: line?.direction ?? (delta.map((value) => value / length) as Vec3),
      damage,
      rangeMetres: line ? line.distance * 0.5 : turretSpec.rangeMetres,
    };
  };
  /** Looks, then fires at what was seen, both past the cells of `own`; then a bullet along the same line. */
  const shoot = (own?: SightLook['own']) => {
    const seen = system.sightLine(origin, id, { own });
    const line = along(seen);
    const before = health();
    system.fireBeam({ ...line, own });
    const beam = lost(before);
    const bullet = system.firePellets({ ...line, directions: [line.direction], impulse: 0 }).hits;
    return { seen, beam, bullet };
  };
  return { world, entities, system, id, add, addAround, origin, health, lost, along, shoot };
};

/** A wall across the way from `low` up to `top`. */
const wall =
  (id: string, top: number, low = 1) =>
  (world: World) => {
    for (let x = -4; x < 5; x++) {
      for (let y = low; y < top; y++) {
        world.setBlock(x, y, 2, registry.blockIds.get(id)!);
      }
    }
  };

describe('what a beam sees and hits', () => {
  it.each([
    ['chain-link', wall('chain_link', 9)],
    ['a window pane', standPiece('fixture_window', [-2, 1, 2])],
    ['a see-through panel', standPiece('fixture_panel', [-2, 1, 2])],
  ])('sees through %s and hits what it saw', (_, barrier) => {
    const { seen, beam } = yard(barrier).shoot();
    expect(seen).toBeDefined();
    expect(beam).toEqual(['torso']);
  });

  it('keeps bullets stopped by a see-through panel a beam passes', () => {
    expect(yard(standPiece('fixture_panel', [-2, 1, 2])).shoot().bullet).toBe(0);
  });

  it.each([
    ['a wall', wall('stone', 9)],
    ['a shut door', standPiece('fixture_door', [0, 1, 2])],
  ])('neither sees nor hits through %s', (_, barrier) => {
    expect(yard(barrier).shoot()).toEqual({ seen: undefined, beam: [], bullet: 0 });
  });

  it('sees again as soon as what hid the actor is gone', () => {
    const { world, system, id, origin } = yard(wall('stone', 9));
    const memory = new WeakMap();
    expect(system.sightLine(origin, id, { memory })).toBeUndefined();
    wall('air', 9)(world);
    expect(system.sightLine(origin, id, { memory })).toBeDefined();
  });

  it('takes the head when a low wall hides the torso', () => {
    const open = yard(() => undefined, { eyeHeight: 4.5 }).shoot().seen!;
    const { seen, beam } = yard(wall('stone', 4), { eyeHeight: 4.5 }).shoot();
    expect(seen!.direction[1]).toBeGreaterThan(open.direction[1]);
    expect(beam).toEqual(['head']);
  });

  // The slot under this wall hides every line to the middle of an upright figure of a shambler's size.
  it.each([
    ['crawls because it is made to', 'crawler', false],
    ['has lost its legs', 'shambler', true],
    ['is a leaper, which goes low', 'leaper', false],
  ])('sees under a wall the actor that %s', (_, type, legless) => {
    const { system, id, shoot } = yard(wall('stone', 9, 2), { eyeHeight: 1.8, type });
    if (legless) {
      system.injureLegs(id, 1000);
    }
    const { seen, beam } = shoot();
    expect(seen).toBeDefined();
    expect(beam).not.toEqual([]);
  });

  it('does not see an actor that damage has put down', () => {
    const { system, id, origin, along } = yard(() => undefined);
    system.fireBeam(along(system.sightLine(origin, id), 1000));
    expect(system.store.get(id)!.incapacitated).toBe(true);
    expect(system.sightLine(origin, id)).toBeUndefined();
  });

  it('hurts the enemy that stands in the line to the one looked at, and not that one', () => {
    const { system, id, add, origin, health, lost, along } = yard(() => undefined);
    const inLine = add(2.5);
    const [behind, front] = [health(id), health(inLine)];
    system.fireBeam(along(system.sightLine(origin, id)));
    expect(lost(front, inLine)).toEqual(['torso']);
    expect(lost(behind, id)).toEqual([]);
  });

  it('keeps hurting a body it has carved holes in for as long as it sees it', () => {
    // Off to one side and above, where the holes soon open past the middle of a box the line still crosses.
    const { system, id, origin, health, lost, along } = yard(() => undefined, {
      type: 'amalgam',
      at: 8,
      eyeHeight: 7,
    });
    origin[0] = -14;
    let hurtWhenCarved = 0;
    for (let shot = 0; shot < 12; shot++) {
      const seen = system.sightLine(origin, id);
      if (!seen) {
        break;
      }
      const carved = system.store.get(id)!.carved.length > 0;
      const before = health();
      expect(system.fireBeam(along(seen, 330)), `shot ${shot}`).toBeDefined();
      // The shot that finishes it leaves no regions to read.
      if (!system.store.get(id)) {
        break;
      }
      expect(lost(before), `shot ${shot}`).not.toEqual([]);
      hurtWhenCarved += carved ? 1 : 0;
    }
    expect(hurtWhenCarved).toBeGreaterThan(0);
  });

  it('walks to fire the very line it walked to look', () => {
    const walked: Vec3[] = [];
    // Every cell reports the ray that crosses it and stops none.
    const sightCells: RayAt = () => (_from, direction) => {
      walked.push([...direction]);
    };
    const { system, id, origin, along } = yard(() => undefined, { sightCells });
    // Several viewpoints, so that some give a direction that normalising a second time would alter.
    for (let step = 0; step < 8; step++) {
      origin[0] = 0.1 + step * 0.13;
      const seen = system.sightLine(origin, id)!;
      walked.length = 0;
      system.fireBeam(along(seen, 0));
      expect(walked.length).toBeGreaterThan(0);
      for (const direction of walked) {
        expect(direction).toEqual(seen.direction);
      }
    }
  });

  it('still gives a line to an actor pressed into the viewpoint, and hits it', () => {
    const { system, id, origin, shoot } = yard(() => undefined);
    // Just behind the surface the open view meets, so inside the body.
    const surface = pointOf(origin, system.sightLine(origin, id)!);
    const into = lineStep(origin, surface, 0.05);
    origin.splice(0, 3, ...into);
    const { seen, beam } = shoot();
    // A point met on the viewpoint itself would give the head no direction to turn to.
    expect(seen!.distance).toBeGreaterThan(0);
    expect(beam).toEqual(['torso']);
  });

  it('neither sees nor hits an actor on ground that is not ready', () => {
    const { system, id, add, origin, health, lost, along } = yard(() => undefined, {
      isLoaded: (_x, z) => z < 2 || z > 3,
    });
    const unready = add(2.5);
    const [ready, frozen] = [health(id), health(unready)];
    expect(system.sightLine(origin, unready)).toBeUndefined();
    system.fireBeam(along(system.sightLine(origin, id)));
    expect(lost(ready, id)).toEqual(['torso']);
    expect(lost(frozen, unready)).toEqual([]);
  });
});

describe('a turret and its own mount', () => {
  const shipped = [...registry.furniture.values()].filter(({ turret }) => turret);

  /** Where the turret whose lowest cell is at `foot` looks from, and what the rule gives its look. */
  const lookOf = (entities: BlockEntities, foot: Vec3) => {
    const asked: { from: Viewpoint; look: SightLook }[] = [];
    const observer = entities.at(...foot)!;
    const { pivot } = entities.defOf(observer).turret!;
    const [x, y, z] = observer.pos.map((value, axis) => value + pivot[axis]!) as Vec3;
    const body: Body = { pos: [x, y, z - 5], vel: [0, 0, 0], halfWidth: 0.6, height: 0.1, onGround: true };
    const turrets = new Turrets(entities);
    // A turret looks only on some steps.
    for (let time = 0; time < 1 && asked.length === 0; time += 1 / 20) {
      turrets.step(1 / 20, {
        nowSimSeconds: time,
        blockSize: 0.5,
        player: { ...body, pos: [100, 0, 100] },
        ready: (piece) => piece === observer,
        powered: () => true,
        enemies: () => [[1, body]],
        enemy: () => body,
        sight: (from, _id, look) => {
          asked.push({ from, look });
        },
        fire: () => undefined,
      });
    }
    return asked[0]!;
  };

  it('sees every edge of its wedge past it', () => {
    expect(shipped).not.toEqual([]);
    for (const { id: type, turret } of shipped) {
      // High enough that whoever stands under the downward edge is clear of the floor.
      const foot: Vec3 = [0, 4, 0];
      const { system, entities, addAround, along, health, lost } = yard(standPiece(type, foot));
      const { from, look } = lookOf(entities, foot);
      const { widthDegrees, downDegrees, upDegrees } = turret!.wedge;
      const pivot = turret!.pivot.map((value, axis) => foot[axis]! + value) as Vec3;
      const offset = turret!.trunnionRightBlocks;
      const hidden: { yaw: number; pitch: number }[] = [];
      // Its own blocks are below or above the head, so they hide the edges of the wedge before anything within it.
      for (const pitch of [-downDegrees, upDegrees]) {
        for (let step = -6; step <= 6; step++) {
          const yaw = (step / 12) * widthDegrees;
          const [turn, tilt] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
          const direction: Vec3 = [Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), -Math.cos(turn) * Math.cos(tilt)];
          // Where the gun's line at this turn and tilt is, a little way out.
          const trunnion = [pivot[0] + offset * Math.cos(turn), pivot[1], pivot[2] + offset * Math.sin(turn)];
          const out = trunnion.map((value, axis) => value + direction[axis]! * 2.5) as Vec3;
          const origin = from(out)!;
          const target = addAround(out);
          expect(system.store.get(target)!.body.pos[1], type).toBeGreaterThan(1);
          const seen = system.sightLine(from, target, look);
          const before = health(target);
          system.fireBeam({ ...along(undefined), origin, direction, own: look.own });
          if (!seen || lost(before, target).length === 0) {
            hidden.push({ yaw, pitch });
          }
          // The next line is asked of its own target alone.
          system.store.remove(target);
        }
      }
      expect(hidden, type).toEqual([]);
    }
  });

  it('hides whoever stands behind it from any other look and beam, and stops light', () => {
    expect(shipped).not.toEqual([]);
    for (const { id: type } of shipped) {
      // One stands in the line at the height of its mount, the other beside it.
      const inLine: Vec3 = [0, 1, 2];
      const beside: Vec3 = [3, 1, 2];
      const { entities, shoot } = yard(
        (world, pieces) => {
          standPiece(type, inLine)(world, pieces);
          standPiece(type, beside)(world, pieces);
        },
        { eyeHeight: 1.5 },
      );
      const unseen = { seen: undefined, beam: [], bullet: 0 };
      expect(shoot(), type).toEqual(unseen);
      expect(shoot(lookOf(entities, beside).look.own), type).toEqual(unseen);
      expect(entities.obstructs(...inLine, 'light'), type).toBe(true);
      const { seen, beam } = shoot(lookOf(entities, inLine).look.own);
      expect(seen, type).toBeDefined();
      expect(beam, type).not.toEqual([]);
    }
  });
});

describe('the cell remembered as what stopped a line', () => {
  it('never changes the answer of a fresh walk', () => {
    const rng = Rng.stream(1, 'turret-line-memory');
    const cells = new Map<string, ReturnType<RayAt>>();
    // A tenth whole and a tenth part-filled by a slab on their floor, decided the first time a line asks.
    const blocks: RayAt = (x, y, z) => {
      const at = `${x},${y},${z}`;
      let cell = cells.get(at);
      if (cell === undefined) {
        const roll = rng.range(0, 1);
        const slab: WorldBox = { min: [0, 0, 0], max: [1, 0.4, 1] };
        cell = roll < 0.1 ? (from, direction, maximum) => rayBox(slab, from, direction, maximum) : roll < 0.2;
        cells.set(at, cell);
      }
      return cell;
    };
    // Whole and half coordinates put many lines along faces, edges and corners.
    const near = (centre: number) => centre + rng.int(-4, 4) / 2;
    let stopped = 0;
    let clear = 0;
    for (let scene = 0; scene < 400; scene++) {
      cells.clear();
      const from: Vec3 = [near(0), near(0), near(0)];
      const to: Vec3 = [near(6), near(2), near(0)];
      let last: Vec3 | undefined;
      for (let line = 0; line < 40; line++) {
        const end = to.map((value) => value + rng.int(-2, 2) / 2) as Vec3;
        const fresh = lineStop(from, end, blocks);
        const remembered = lineStop(from, end, blocks, last);
        expect(remembered === undefined, `${from} to ${end} past ${last}`).toBe(fresh === undefined);
        last = remembered ?? last;
        stopped += fresh ? 1 : 0;
        clear += fresh ? 0 : 1;
      }
    }
    expect(Math.min(stopped, clear)).toBeGreaterThan(1000);
  });

  it('answers a line running backwards from beside the cell it remembers, without walking to it', () => {
    const asked: string[] = [];
    // Only x=2 stands; the remembered cell at x=3 is gone.
    const blocks: RayAt = (x, y, z) => {
      asked.push(`${x},${y},${z}`);
      return x === 2;
    };
    const from: Vec3 = [6.5, 0.5, 0.5];
    const gone: Vec3 = [3, 0, 0];

    expect(lineStop(from, [0.5, 0.5, 0.5], blocks, gone)).toBeDefined();
    expect(asked).not.toContain('6,0,0');
    expect(lineStop(from, [4.5, 0.5, 0.5], blocks, gone)).toBeUndefined();
  });
});
