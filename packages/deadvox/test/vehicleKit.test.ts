import type { ActorFigureFiles } from '@skelly/engine/content';
import { vehiclePartAlong } from '@skelly/engine/internal/core/vehiclePartRay.ts';
import { createCommandRouter } from '@skelly/engine/internal/game/commandRouter.ts';
import { Inventory, type Item, ItemFactory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import type { InteractionTarget } from '@skelly/engine/sim';
import { coreMessage } from '@skelly/engine/text';
import { fittedOpening, VehicleParts } from '@skelly/engine/vehicles';
import { BlockEntities, CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import {
  tankDrawMenu,
  targetKit,
  vehicleChoicePayload,
  vehicleHeldEntries,
  vehicleOffers,
  vehiclePartHintLine,
  vehiclePress,
  vehicleRingAim,
} from '@skelly/presentation/internal/ui/vehicleActions.ts';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { contentLookup, encodeFixture, formatVersion, registry } from './snapshotTestSupport.ts';

const scale = makeScale(0.5);
const s = scale.blockSize;
const figures: ActorFigureFiles = stackActorFigureFiles(registry);
const actionMenu = [...registry.ui.values()].find((entry) => entry.actionMenu)!.actionMenu!;

const slotCount = (type: string) =>
  registry.items.get(type)?.container?.pockets.filter(({ slot }) => slot !== undefined).length ?? 0;
const blueprints = [...registry.vehicleBlueprints.values()];
/** Every fitting that comes stowed, with its vehicle. */
const stowing = blueprints.flatMap((blueprint) =>
  blueprint.fittings.filter(({ stowed }) => stowed).map((fitting) => ({ blueprint: blueprint.id, fitting })),
);
/** A holder of one slot that comes with a vessel in it, as a can in its bracket. */
const bracket = stowing.find(
  ({ fitting }) =>
    slotCount(fitting.part) === 1 && Object.values(fitting.stowed!).some((type) => registry.items.get(type)?.vessel),
)!;
/** A locker of several slots that comes holding several things. */
const locker = stowing.find(({ fitting }) => Object.keys(fitting.stowed!).length > 1)!;

/** A floor one block thick under the sixteen chunks round the origin. */
const floor = (): World => {
  const world = new World();
  const planks = registry.blockIds.get('planks')!;
  for (let cx = -2; cx < 2; cx += 1) {
    for (let cz = -2; cz < 2; cz += 1) {
      const chunk = new Chunk(cx, 0, cz);
      for (let x = 0; x < CHUNK; x += 1) {
        for (let z = 0; z < CHUNK; z += 1) {
          chunk.set(x, 0, z, planks);
        }
      }
      world.addChunk(chunk);
    }
  }
  return world;
};

const startSession = (spawn: Vec3, restore?: Readonly<SaveSnapshot>, content = registry) => {
  const solid = (_x: number, y: number) => y === 0;
  const session = createSession({
    registry: content,
    actorFigureFiles: figures,
    ...(restore ? { restore } : {}),
    world: floor(),
    isSolid: solid,
    isOpaque: solid,
    scale,
    seed: 17,
    start: 43_200,
    spawn,
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  const ports = routerPorts({ registry: content });
  const router = createCommandRouter({
    ...ports,
    session: () => session,
    inventory: () => session.inventory,
    sim: () => session.sim,
    scale,
    pick: { worldSeed: 17, isSolid: solid, isOpaque: solid },
  });
  return { session, router };
};

const parkedAt = { origin: [0, 1, 0] as Vec3, facing: 'n' as const };

/** The boxes of a blueprint's vehicle parked at the origin, read before any session so the player can spawn by one. */
const boxesOf = (blueprint: string, fittingId: string) => {
  const inventory = new Inventory(registry, new ItemFactory(), new BlockEntities(registry, 17));
  const id = inventory.registerVehicle({ blueprint, placementKey: 'fixture.kit', ...parkedAt });
  const parts = VehicleParts.of(registry, inventory.vehicles, s);
  return {
    all: parts.boxesOf(id),
    own: parts.partsOf(id).find((candidate) => candidate.fittingId === fittingId)!.boxes,
  };
};

const centre = (boxes: readonly { readonly min: Readonly<Vec3>; readonly max: Readonly<Vec3> }[]): Vec3 =>
  [0, 1, 2].map(
    (axis) => (Math.min(...boxes.map(({ min }) => min[axis]!)) + Math.max(...boxes.map(({ max }) => max[axis]!))) / 2,
  ) as Vec3;

/**
 * A player on the floor `metres` out from a fitting, on the side of the vehicle it hangs on, with the vehicle parked
 * and whatever closes the fitting away standing open.
 */
const standingBy = (
  { blueprint, fitting }: (typeof stowing)[number],
  { metres = 1, along, clear = false }: { metres?: number; along?: 0 | 2; clear?: boolean } = {},
) => {
  const { all, own } = boxesOf(blueprint, fitting.id);
  const at = centre(own);
  const from = centre(all);
  const axis = along ?? (Math.abs(at[0] - from[0]) > Math.abs(at[2] - from[2]) ? 0 : 2);
  const spawn: Vec3 = [at[0] / s, 1, at[2] / s];
  // `clear` measures from the whole vehicle's side rather than the fitting's, for one that stands inside its outline.
  const outline = clear ? all : own;
  const edge =
    at[axis] < from[axis]
      ? Math.min(...outline.map((box) => box.min[axis]!))
      : Math.max(...outline.map((box) => box.max[axis]!));
  spawn[axis] = (edge + (at[axis] < from[axis] ? -metres : metres)) / s;
  const run = startSession(spawn);
  const vehicleId = run.session.inventory.registerVehicle({ blueprint, placementKey: 'fixture.kit', ...parkedAt });
  if (fitting.behind) {
    run.session.inventory.vehicles.setOpen(registry, vehicleId, fitting.behind, true);
  }
  return { ...run, spawn, vehicleId, fittingId: fitting.id };
};
type Run = ReturnType<typeof standingBy>;
type VehicleTarget = Extract<InteractionTarget, { kind: 'vehicle' }>;

const part = ({ session, vehicleId, fittingId }: Run) =>
  session.vehicleParts.partsOf(vehicleId).find((candidate) => candidate.fittingId === fittingId)!;
const holder = ({ session, vehicleId, fittingId }: Run) =>
  session.inventory.vehicles.get(vehicleId)!.fittings.find((candidate) => candidate.id === fittingId)!.item;
const stowedIn = (run: Run): Item[] => holder(run).pockets!.flatMap((pocket) => pocket.map(({ item }) => item));
const inHands = ({ session }: Pick<Run, 'session'>): number[] =>
  Object.values(session.inventory.hands).flatMap((item) => (item ? [item.uid] : []));

/** Shares of a box along each axis: a fine grid across it and a coarse one through it. */
const grid: readonly Vec3[] = Array.from({ length: 13 * 13 * 3 }, (_, at) => [
  (at % 13) / 12,
  (Math.floor(at / 13) % 13) / 12,
  Math.floor(at / 169) / 2,
]);

/** Every look from the eye at a grid of points over `boxes`, with what the pick finds along it. */
function* looksAt(run: Run, boxes: readonly { readonly min: Readonly<Vec3>; readonly max: Readonly<Vec3> }[]) {
  const eye = run.session.playerEye();
  const points = boxes.flatMap(({ min, max }) =>
    grid.map((shares) => min.map((low, axis) => low + (max[axis]! - low) * shares[axis]!) as Vec3),
  );
  for (const point of points) {
    const direction = point.map((metres, axis) => metres / s - eye[axis]!) as Vec3;
    const target = run.router.interactionTargetAt(eye, direction);
    if (target?.kind === 'vehicle' && target.vehicleId === run.vehicleId && !target.filler) {
      yield { target, direction };
    }
  }
}

const lookFor = (run: Run, want: (target: VehicleTarget, direction: Vec3) => boolean): VehicleTarget => {
  const { boxes, stowed } = part(run);
  for (const { target, direction } of looksAt(run, [...stowed.flatMap((kit) => kit.aimBoxes), ...boxes])) {
    if (want(target, direction)) {
      return target;
    }
  }
  throw new Error(`No look from here finds what the case wants of ${run.fittingId}`);
};

const atKit = (run: Run, slot: string) =>
  lookFor(run, (target) => target.fittingId === run.fittingId && target.slot === slot);
/** A look that meets the holder's own shape with its kit behind it along the same ray. */
const atHolderOverKit = (run: Run) =>
  lookFor(run, (target, direction) => {
    const length = Math.hypot(...direction);
    return (
      target.fittingId === run.fittingId &&
      target.slot === undefined &&
      vehiclePartAlong([{ ...part(run), boxes: [], ownBoxes: [] }], {
        origin: run.session.playerEye().map((blocks) => blocks * s) as Vec3,
        direction: direction.map((value) => value / length) as Vec3,
        maxDistanceMetres: 10,
      }) !== undefined
    );
  });

const heldEntries = (run: Run, target: VehicleTarget) =>
  vehicleHeldEntries(
    { admission: undefined, kit: targetKit(run.session.inventory, target) !== undefined },
    { take: 'take', getIn: 'get in', work: 'work', inventory: 'inventory', blocked: '{action}: {reason}' },
    actionMenu.directions.vehicle,
  );

/** The use key on a vehicle target, tapped or held, by the decisions and the command the game makes of it. */
const press = (run: Run, target: VehicleTarget, mode: 'pocket' | 'wield') => {
  const kit = targetKit(run.session.inventory, target);
  const fitted = fittedOpening(run.session.inventory, target.vehicleId, target.fittingId);
  return vehiclePress({
    menuOpen: false,
    kit: kit !== undefined,
    mode,
    opens: fitted?.opening !== undefined,
    held: heldEntries(run, target).length > 0,
  });
};
const choose = (run: Run, target: VehicleTarget, chosen: string) => {
  const payload = vehicleChoicePayload(chosen, {
    vehicleId: target.vehicleId,
    fittingId: target.fittingId,
    kit: targetKit(run.session.inventory, target)?.item,
    seatId: undefined,
    draws: tankDrawMenu(() => [], { blocked: '', directions: actionMenu.directions.filler }),
    feet: () => [...run.session.body.pos] as Vec3,
  });
  return payload && run.router.dispatchScreenCommand(payload);
};
const finish = ({ session }: Pick<Run, 'session'>) => {
  for (let frame = 0; frame < 3600 && session.queue.jobs.length > 0; frame += 1) {
    session.frame(1 / 60);
  }
  if (session.queue.jobs.length > 0) {
    throw new Error('The handling queue did not finish');
  }
};
const tap = (run: Run, target: VehicleTarget) => {
  const pressed = press(run, target, 'pocket');
  const reason = pressed === 'take' ? choose(run, target, pressed) : undefined;
  finish(run);
  return { pressed, reason };
};

const bracketRun = (options?: Parameters<typeof standingBy>[1]) => standingBy(bracket, options);
const bracketSlot = Object.keys(bracket.fitting.stowed!)[0]!;

describe('a ring over a vehicle', () => {
  it('is the same ring at a holder and at its one piece of kit', () => {
    const run = bracketRun();
    const aim = (target: VehicleTarget) => vehicleRingAim(run.session.inventory, target);

    expect(aim(atHolderOverKit(run))).toBe(aim(atKit(run, bracketSlot)));
  });

  it('is another once the look takes in another thing or none', () => {
    const run = standingBy(locker);
    const [first, second] = Object.keys(locker.fitting.stowed!);
    const aim = (target: VehicleTarget | undefined) => vehicleRingAim(run.session.inventory, target);
    const wall = lookFor(run, (target) => target.fittingId === run.fittingId && target.slot === undefined);
    const opened = aim(atKit(run, first!));

    expect([aim(atKit(run, second!)), aim(wall), aim(undefined)]).not.toContain(opened);
  });

  it('is another once its slot holds another item', () => {
    const run = bracketRun();
    const { inventory } = run.session;
    const [can] = stowedIn(run);
    const target = atKit(run, bracketSlot);
    const opened = vehicleRingAim(inventory, target);
    const pocket = registry.items.get(holder(run).type)!.container!.pockets.findIndex(({ slot }) => slot);

    tap(run, target);
    expect(inHands(run)).toContain(can!.uid);
    expect(inventory.add(inventory.create(can!.type), { kind: 'pocket', owner: holder(run), pocket })).toBe(true);
    expect(vehicleRingAim(inventory, target)).not.toBe(opened);
  });
});

describe('a tap on stowed kit', () => {
  it.each([
    ['the can', (run: Run) => atKit(run, bracketSlot)],
    ['the holder in front of it', atHolderOverKit],
  ] as const)('takes what a one-slot holder holds into the hands, aimed at %s', async (_aim, aim) => {
    const run = bracketRun();
    const [can] = stowedIn(run);

    expect(tap(run, aim(run))).toEqual({ pressed: 'take', reason: undefined });
    expect(inHands(run)).toContain(can!.uid);
    expect(stowedIn(run)).toEqual([]);

    const saved = run.session.snapshot({ worldId: 'kit-world', characterId: 'kit-character' });
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    const loaded: Run = { ...run, ...startSession(run.spawn, decoded.snapshot) };
    expect(inHands(loaded)).toContain(can!.uid);
    expect(stowedIn(loaded)).toEqual([]);
  });

  it('reaches the truck’s spare, high between cab and bed, from the ground beside it', () => {
    const spare = stowing.find(
      ({ blueprint, fitting }) => blueprint === 'military_cargo_truck' && fitting.id === 'spare_wheel',
    )!;
    const run = standingBy(spare, { along: 2, clear: true, metres: 0.4 });
    const [wheel] = stowedIn(run);

    expect(tap(run, atKit(run, Object.keys(spare.fitting.stowed!)[0]!))).toEqual({
      pressed: 'take',
      reason: undefined,
    });
    expect(inHands(run)).toContain(wheel!.uid);
  });

  it('leaves an empty holder to what it does without kit', () => {
    const run = bracketRun();
    tap(run, atKit(run, bracketSlot));
    const emptied = lookFor(run, (target) => target.fittingId === run.fittingId);

    expect(press(run, emptied, 'pocket')).toBe('work');
    expect(press(run, emptied, 'wield')).toBe('work');
  });

  it('takes the one thing aimed at in a locker of several, and nothing at the locker itself', () => {
    const run = standingBy(locker);
    // Not the first filled slot, which a press taking whatever comes first would empty just as well.
    const at = holder(run).pockets!.findLastIndex((pocket) => pocket.length > 0);
    const slot = registry.items.get(holder(run).type)!.container!.pockets[at]!.slot!;
    const before = stowedIn(run).map(({ uid }) => uid);
    const wall = lookFor(run, (target) => target.fittingId === run.fittingId && target.slot === undefined);

    expect(tap(run, wall).pressed).not.toBe('take');
    expect(stowedIn(run).map(({ uid }) => uid)).toEqual(before);

    const tool = holder(run).pockets![at]![0]!.item;
    expect(tap(run, atKit(run, slot))).toEqual({ pressed: 'take', reason: undefined });
    expect(inHands(run)).toContain(tool.uid);
    expect(stowedIn(run).map(({ uid }) => uid)).toEqual(before.filter((uid) => uid !== tool.uid));
  });

  it.each([
    ['one-handed', false],
    ['two-handed', true],
  ] as const)('makes room in full hands for a %s thing as taking a loose one does', (_grip, twoHanded) => {
    const found = stowing
      .flatMap((holding) => Object.entries(holding.fitting.stowed!).map(([slot, type]) => ({ holding, slot, type })))
      .find(({ type }) => Boolean(registry.items.get(type)!.twoHanded) === twoHanded)!;
    /** Where each thing the player started with ends up, after taking the thing with both hands full. */
    const taking = (from: 'vehicle' | 'ground') => {
      const run = standingBy(found.holding);
      const { inventory } = run.session;
      const held = (['right', 'left'] as const).map((side) => {
        const item = inventory.create('rag');
        expect(inventory.add(item, { kind: 'hand', side })).toBe(true);
        return item;
      });
      const target = atKit(run, found.slot);
      let reason: unknown;
      if (from === 'vehicle') {
        ({ reason } = tap(run, target));
      } else {
        const loose = inventory.create(found.type);
        const feet = run.session.body.pos.map(Math.floor) as Vec3;
        expect(inventory.add(loose, { kind: 'pile', pos: feet })).toBe(true);
        reason = run.router.dispatchScreenCommand({ kind: 'item.pickup', itemUid: loose.uid, mode: 'wield', feet });
        finish(run);
      }
      const hands = Object.values(inventory.hands).map((item) => item?.type);
      return { reason, hands, held: held.map((item) => inventory.locate(item)?.kind) };
    };

    const stowed = taking('vehicle');
    expect(stowed.hands).toContain(found.type);
    expect(stowed).toEqual(taking('ground'));
  });

  it('finds nothing to take from too far off', () => {
    const far = bracketRun({ metres: 6 });
    const { boxes, stowed } = part(far);

    expect([...looksAt(far, [...stowed.flatMap((kit) => kit.aimBoxes), ...boxes])]).toEqual([]);
  });

  it.each([
    ['stowed', 'empty'],
    ['stowed', 'full'],
    ['loose', 'empty'],
    ['loose', 'full'],
  ] as const)('says why a %s thing out of reach is not taken with %s hands, and moves nothing', (from, hands) => {
    const run = bracketRun({ metres: 6 });
    const { inventory, queue } = run.session;
    const [can] = stowedIn(run);
    const held = (hands === 'full' ? (['right', 'left'] as const) : []).map((side) => {
      const item = inventory.create('rag');
      expect(inventory.add(item, { kind: 'hand', side })).toBe(true);
      return item;
    });
    let target = can!;
    if (from === 'loose') {
      target = inventory.create(can!.type);
      const beside = run.session.body.pos.map((value, axis) => Math.floor(value) + (axis === 0 ? 8 / s : 0)) as Vec3;
      expect(inventory.add(target, { kind: 'pile', pos: beside })).toBe(true);
    }
    const whereabouts = () => [target, ...held].map((item) => inventory.locate(item));
    const before = whereabouts();
    const feet = [...run.session.body.pos] as Vec3;

    const reason = run.router.dispatchScreenCommand({ kind: 'item.pickup', itemUid: target.uid, mode: 'wield', feet });

    expect(reason).toBe(coreMessage(registry, 'tooFar'));
    expect(queue.jobs).toEqual([]);
    finish(run);
    expect(whereabouts()).toEqual(before);
  });

  it('finds kit that stands out from the car by a look that crosses nothing else of it', () => {
    // The shipped can lies within its car, so this one is drawn long: it blocks nothing and reaches out past the car.
    const model = registry.items.get(bracket.fitting.stowed![bracketSlot]!)!.model!;
    const drawn = registry.models.get(model)!;
    const { min, max } = drawn.drawnBounds!;
    const content = {
      ...registry,
      models: new Map(registry.models).set(model, {
        ...drawn,
        drawnBounds: { min: [min[0] - 6, min[1], min[2]], max: [max[0] + 6, max[1], max[2]] },
      }),
    };
    const inventory = new Inventory(content, new ItemFactory(), new BlockEntities(content, 17));
    const id = inventory.registerVehicle({ blueprint: bracket.blueprint, placementKey: 'fixture.kit', ...parkedAt });
    const parts = VehicleParts.of(content, inventory.vehicles, s);
    const car = parts.boxesOf(id);
    const can = parts.partsOf(id).find(({ fittingId }) => fittingId === bracket.fitting.id)!.stowed[0]!.aimBoxes[0]!;
    const high = (axis: number) => Math.max(...car.map((box) => box.max[axis]!));
    const out = [0, 2].find((axis) => can.max[axis]! > high(axis) + 2)!;
    const across = 2 - out;
    const aim = centre([can]);
    aim[out] = high(out) + 1;
    const spawn: Vec3 = [aim[0] / s, 1, aim[2] / s];
    spawn[across] = (can.min[across]! - 1) / s;

    const { session, router } = startSession(spawn, undefined, content);
    session.inventory.registerVehicle({ blueprint: bracket.blueprint, placementKey: 'fixture.kit', ...parkedAt });
    const eye = session.playerEye();

    expect(router.interactionTargetAt(eye, aim.map((metres, axis) => metres / s - eye[axis]!) as Vec3)).toMatchObject({
      kind: 'vehicle',
      fittingId: bracket.fitting.id,
      slot: bracketSlot,
    });
  });

  it('offers what the holder offers from its kit as from the holder', () => {
    const run = bracketRun();
    const { type } = holder(run);
    const def = registry.items.get(type)!;
    // A holder that both opens and has a way into a seat, which no shipped one does.
    const opening = [...registry.items.values()].find((item) => item.vehicle?.opening)!.vehicle!.opening!;
    const inventory = Object.create(run.session.inventory, {
      registry: {
        value: {
          ...registry,
          items: new Map(registry.items).set(type, { ...def, vehicle: { ...def.vehicle!, opening } }),
        },
      },
    }) as Inventory;
    const refused = { kind: 'refused', cause: 'doorShut', reason: 'fixture reason' } as const;
    const seat = { seatOf: () => 'seat', admission: () => refused } as never;
    const offered = (target: VehicleTarget) => {
      const { admission, verbs } = vehicleOffers(inventory, seat, target);
      return { admission, verbs };
    };

    expect(offered(atHolderOverKit(run))).toEqual({ admission: refused, verbs: opening.verbs });
    expect(offered(atKit(run, bracketSlot))).toEqual({ admission: refused, verbs: opening.verbs });

    // In a ring with other choices only the refused one is greyed, and it says why.
    const ring = vehicleHeldEntries(
      { admission: refused, kit: true },
      { take: 'take', getIn: 'get in', work: 'work', inventory: 'inventory', blocked: '{action}: {reason}' },
      actionMenu.directions.vehicle,
    );
    expect(ring.filter(({ unavailable }) => unavailable).map(({ id }) => id)).toEqual(['get_in']);
    expect(ring.length).toBeGreaterThan(1);
    expect(ring.find(({ id }) => id === 'get_in')!.label).toContain(refused.reason);
    // Aiming there still names the kit's presses, and says why getting in is refused.
    expect(
      vehiclePartHintLine({ kit: true, verbs: opening.verbs, open: false, held: ring, admission: refused }),
    ).toEqual({ line: 'stowed', refusal: refused.reason });
  });

  it('is offered first on a hold, beside the Work on screen at the holder', () => {
    const run = bracketRun();
    const target = atHolderOverKit(run);
    const [can] = stowedIn(run);

    expect(press(run, target, 'wield')).toBe('menu');
    const offered = heldEntries(run, target).map(({ id }) => id);
    expect(offered[0]).toBe('take');
    expect(offered).toContain('work');

    expect(choose(run, target, 'take')).toBeUndefined();
    finish(run);
    expect(inHands(run)).toContain(can!.uid);
  });
});
