// A small real session for a beginner's walk: flat clay ground, what a test stamps into it, and only legal actions.

import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { claimedId } from '@skelly/engine/internal/core/capabilities.ts';
import { fitsAt } from '@skelly/engine/internal/core/items.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import type { ReplayControlSample } from '@skelly/engine/internal/game/inputReplay.ts';
import { resolvePlayerMeleeWeapon, startPlayerMelee, unarmedMeleeWeapon } from '@skelly/engine/internal/game/melee.ts';
import type { Item } from '@skelly/engine/inventory';
import { createCommandRouter, createSession, IDLE, type Session } from '@skelly/engine/session';
import { type BlockEntity, CHUNK, sitePalette, type Vec3, World } from '@skelly/engine/world';
import { stackActorFigureFiles } from '../baseContentFiles.ts';
import { baseRegistry } from '../baseRegistry.ts';
import { routerPorts } from '../commandRouterPorts.ts';
import { swungMeleeClass } from './swungMeleeClass.ts';
import { fixtureTerrain } from './terrain.ts';

export const registry = baseRegistry();
export const FLOOR = 3;
export const FEET: Vec3 = [8, FLOOR + 1, 6];
const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
/** Far more blows than breaking soil takes. */
const MOST_BLOWS = 200;

export const arrange = (done: boolean, what: string) => {
  if (!done) {
    throw new Error(`Arrange failed: ${what}`);
  }
};

export interface WitnessGround {
  /** Soil cells at floor level, stamped so that they are only ever struck. */
  soil: readonly Vec3[];
  /** Other cells the site already has: a pond, a wall. */
  stamped?: readonly { cell: Vec3; block: string }[];
}

/** Flat clay ground with patches of soil and what the test stamps. Empty hands. */
export const witnessSite = ({ soil, stamped = [] }: WitnessGround) => {
  const ground = { ...sitePalette(registry).terrain, sand: registry.blockIds.get('clay_bank')! };
  const world = new World();
  const stamp = ([x, y, z]: Vec3, block: number) => ({
    min: [x, y, z] as Vec3,
    max: [x + 1, y + 1, z + 1] as Vec3,
    block,
  });
  const evaluator = fixtureTerrain({
    scale,
    blocks: ground,
    // A stamped cell is never dug, so the clay is the ground itself.
    structures: [
      ...soil.map((cell) => stamp(cell, ground.grass)),
      ...stamped.map(({ cell, block }) => stamp(cell, registry.blockIds.get(block)!)),
    ],
    site: {
      kind: 'forest-flat',
      data: { floor: FLOOR, bounds: { x0: 0, x1: CHUNK, z0: 0, z1: CHUNK }, trees: [], litter: ground.grass },
    },
  });
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  /** A press of the crouch key not yet taken by the session. */
  let crouchPressed = false;
  /** Where the player looks, and whether the dominant hand's use is held. */
  const look = { yaw: 0, pitch: 0 };
  let useHeld = false;
  let session: Session;
  const solid = (x: number, y: number, z: number) => registry.blocks[world.getBlock(x, y, z)]!.solid;
  const router = createCommandRouter(
    routerPorts({
      registry,
      session: () => session,
      inventory: () => session.inventory,
      sim: () => session.sim,
      scale,
      pick: { worldSeed: 17, isSolid: (x, y, z) => session.terrainRayCells(x, y, z), isOpaque: solid },
      replaySample: () => ({ intent: { useDominantHeld: useHeld, useOffHeld: false } }) as ReplayControlSample,
      presentation: {
        ...routerPorts({}).presentation,
        refusal: (reason) => arrange(false, `the press is taken (${JSON.stringify(reason)})`),
        noPrimaryAction: (item) => arrange(false, `${item.type} has a use here`),
      },
    }),
  );
  session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 17,
    start: 43_200,
    spawn: FEET,
    terrainDestruction: { terrain: new CanonicalTerrain(world, evaluator), source },
    isSolid: solid,
    isOpaque: solid,
    ready: () => true,
    controls: {
      ...router.controls,
      active: () => true,
      intent: () => ({ ...IDLE, useDominantHeld: useHeld }),
      yaw: () => look.yaw,
      pitch: () => look.pitch,
      walking: () => false,
      descending: () => false,
      consumeStanceToggle: () => {
        const pressed = crouchPressed;
        crouchPressed = false;
        return pressed ? 'crouch' : undefined;
      },
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  installColumn(world, evaluator.generateColumn(0, 0));
  const { inventory, crafting, sim, entities } = session;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    arrange(!held || inventory.consume(held), 'empty hands');
  }
  sim.paused = false;
  const stand = (type: string, pos: Vec3) =>
    inventory.furnish({ type, pos, size: [...registry.furniture.get(type)!.size], facing: 'n' })!;

  const wait = (gameSeconds: number) => sim.scheduler.advance(Math.ceil(gameSeconds / sim.clock.ratio) + 1);
  /** A firing is judged by the calendar alone, so its hours are skipped rather than simulated tick by tick. */
  const leaveFiring = (recipeId: string) => {
    sim.setDebugCalendarTime(sim.calendar + registry.recipes.get(recipeId)!.timeGameMinutes);
    wait(60);
  };
  /** Carries the job just begun to its end. */
  const finish = (refusal: unknown) => {
    arrange(refusal === undefined, `the job starts (${JSON.stringify(refusal)})`);
    const job = [...inventory.items()].map(({ item }) => item).find((item) => item.work);
    const piece = [...entities.all].find((entity) => entity.work);
    const work = (job?.work ?? piece?.work?.work)!;
    wait(work.duration - work.elapsed);
  };
  const all = (type: string): Item[] =>
    [...inventory.items()].map(({ item }) => item).filter((item) => item.type === type);
  const count = (type: string) => all(type).reduce((sum, item) => sum + item.count, 0);
  const frames = (total: number) => {
    for (let frame = 0; frame < total; frame += 1) {
      session.frame(1 / 30);
    }
  };
  /** A standing arm falls short of the ground, so the player goes down to it. */
  const crouch = () => {
    crouchPressed = true;
    frames(60);
  };
  /** Bare fists against one cell of the ground until it gives way. */
  const punch = (cell: Vec3) => {
    const before = world.getBlock(...cell);
    // The blow as the player's own swing resolves it, so hands too weak for soil break nothing.
    const weapon = resolvePlayerMeleeWeapon(
      unarmedMeleeWeapon(registry.meleeClasses),
      {
        defaults: swungMeleeClass(registry.meleeClasses, claimedId(registry.meleeClasses, 'unarmed')),
        damageKinds: registry.damageKinds,
      },
      session.character,
      sim.body.consequences.swingSlowdown * sim.body.pain.effects.handlingSlowdown,
    );
    for (let blow = 0; blow < MOST_BLOWS && world.getBlock(...cell) === before; blow += 1) {
      const origin = session.playerEye();
      const away = cell.map((value, axis) => value + 0.5 - origin[axis]!);
      const length = Math.hypot(...away);
      startPlayerMelee(
        session.playerCombat,
        sim.needs,
        {
          origin,
          direction: away.map((value) => value / length) as Vec3,
          weapon,
          profile: 'fists',
          twoHanded: false,
          hands: { right: null, left: null },
        },
        sim.body,
      );
      // Long enough for the swing to land and the breath to come back.
      frames(90);
    }
    arrange(world.getBlock(...cell) !== before, `break ${cell}`);
  };
  /** Takes the named items out of a piece's pocket and puts them down. */
  const collect = (piece: BlockEntity, type: string, pocket = 0) => {
    entities.markSearched(piece);
    for (const { item } of [...piece.pockets![pocket]!].filter((held) => held.item.type === type)) {
      arrange(inventory.move(item, { kind: 'pile', pos: FEET }).ok, `collect ${type}`);
    }
  };
  const load = (piece: BlockEntity, type: string, amount: number, pocket = 0) => {
    entities.markSearched(piece);
    for (let left = amount; left > 0; ) {
      const item = all(type).find((found) => !piece.pockets![pocket]!.some((held) => held.item === found))!;
      const moved = Math.min(left, item.count);
      arrange(inventory.move(item, { kind: 'furniture', entity: piece, pocket }, moved).ok, `load ${type}`);
      left -= moved;
    }
  };
  /** Drags `amount` single pieces in, each as it hangs to the first place it fits: a drag turns nothing. */
  const dragIn = (piece: BlockEntity, type: string, amount: number, pocket: number) => {
    entities.markSearched(piece);
    const [w, h] = registry.furniture.get(piece.type)!.container!.pockets[pocket]!.grid!;
    const places = Array.from({ length: w * h }, (_, cell) => ({
      x: cell % w,
      y: Math.floor(cell / w),
      rotated: false,
    }));
    for (let left = amount; left > 0; left -= 1) {
      const item = all(type).find((found) => !piece.pockets![pocket]!.some((held) => held.item === found))!;
      // A drop on another piece would trade places with it.
      const at = places.find((place) =>
        fitsAt(registry, { size: { w, h }, placed: piece.pockets![pocket]! }, item, place),
      );
      arrange(at !== undefined, `see room to drag in ${type}`);
      arrange(inventory.move(item, { kind: 'furniture', entity: piece, pocket, at: at! }, 1).ok, `drag in ${type}`);
    }
  };
  const take = (item: Item) =>
    arrange(
      inventory.hands.right === item || inventory.move(item, { kind: 'hand', side: 'right' }).ok,
      `take ${item.type}`,
    );
  const putDown = (item: Item) =>
    arrange(inventory.move(item, { kind: 'pile', pos: FEET }).ok, `put down ${item.type}`);
  const emptyHands = () => {
    for (const held of [inventory.hands.left, inventory.hands.right]) {
      if (held) {
        putDown(held);
      }
    }
  };
  /** Turns the head, looking down, until the hand's use is offered water, as a player does by the prompt. */
  const aimAtWater = () => {
    for (let yaw = -Math.PI; yaw < Math.PI; yaw += 0.2) {
      for (const pitch of [-0.5, -0.8]) {
        look.yaw = yaw;
        look.pitch = pitch;
        frames(3);
        if (router.offeredLiquid('right', undefined)) {
          return;
        }
      }
    }
    arrange(false, 'see water');
  };
  /** Presses the dominant hand's use and holds it for `simSeconds`. */
  const holdUse = (simSeconds: number) => {
    useHeld = true;
    router.controls.useDominant!.call(router.controls);
    frames(Math.round(simSeconds * 30));
    useHeld = false;
    frames(2);
  };
  return {
    session,
    world,
    crouch,
    punch,
    collect,
    inventory,
    crafting,
    entities,
    router,
    stand,
    leaveFiring,
    finish,
    wait,
    all,
    count,
    load,
    dragIn,
    take,
    putDown,
    emptyHands,
    aimAtWater,
    holdUse,
  };
};
