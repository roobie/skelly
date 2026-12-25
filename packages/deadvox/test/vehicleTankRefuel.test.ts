import type { Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { weightOf } from '@skelly/engine/internal/core/items.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { pickVehicleFiller } from '@skelly/engine/internal/core/vehicleFillers.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { ActionMenu, offSide } from '@skelly/engine/sim';
import { applyPose, copyVehicleWorkPlacement, fillerBounds, vehicleFillers } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { tankDraws } from '@skelly/presentation/internal/ui/tankPours.ts';
import { tankDrawMenu } from '@skelly/presentation/internal/ui/vehicleActions.ts';
import { describe, expect, it } from 'vitest';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { GASOLINE_CAN, placements, pourFixture, STEP_SECONDS, volumeOf } from './pourFixture.ts';
import {
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  formatVersion,
  type Runtime,
  registry,
  scale,
} from './snapshotTestSupport.ts';

const s = scale.blockSize;

/**
 * The first factory build with a fitted tank that takes `fuel`; that tank's fitting; and the fitting that draws its
 * cap. With `exposed`, the tank draws its own cap; without, a body it is inside does.
 */
const tankOf = (fuel: string, { exposed }: { exposed?: boolean | undefined } = {}) =>
  [...registry.vehicleBlueprints.values()].flatMap((blueprint) =>
    blueprint.fittings.flatMap((fitting) => {
      const accepts = registry.items.get(fitting.part)?.vessel?.accepts;
      const owner = blueprint.fittings.find(({ fillers }) => Object.values(fillers ?? {}).includes(fitting.id));
      return accepts !== undefined &&
        accepts !== 'any' &&
        accepts.includes(fuel) &&
        owner &&
        (exposed === undefined || (owner.id === fitting.id) === exposed)
        ? [{ blueprint: blueprint.id, fittingId: fitting.id, ownerId: owner.id }]
        : [];
    }),
  )[0]!;

/** A can as content makes it, full of `liquid`: the loose vessel a player finds holding that fuel. */
const canTypeOf = (liquid: string): string =>
  [...registry.items.values()].find(({ vehicle, vessel }) => {
    const contents = vessel?.initialContents;
    return !vehicle && vessel?.pour && contents?.kind === 'filled' && contents.liquid === liquid;
  })!.id;

const volume = (item: Item): number =>
  item.liquidContents?.kind === 'filled' ? item.liquidContents.volumeMicrolitres : 0;

/**
 * The content with the tank at `fittingId` of `blueprint` able to be worked off and back on, which no shipped tank is.
 * It becomes a root, since a worked site resting on a part must be one that part provides.
 */
const serviceable = (blueprint: string, fittingId: string): Registry => {
  const build = registry.vehicleBlueprints.get(blueprint)!;
  const { part } = build.fittings.find(({ id }) => id === fittingId)!;
  const item = registry.items.get(part)!;
  const service = {
    mount: 'fixture_tank_mount',
    timeGameMinutes: simToGameSeconds(BASE_CLOCK, simSeconds(1)),
    qualities: {},
  };
  const fittings = build.fittings.map((fitting) =>
    fitting.id === fittingId ? { ...fitting, supportedBy: [], service } : fitting,
  );
  return {
    ...registry,
    items: new Map(registry.items).set(part, { ...item, vehicle: { ...item.vehicle!, mount: service.mount } }),
    vehicleBlueprints: new Map(registry.vehicleBlueprints).set(blueprint, { ...build, fittings }),
  };
};

/** The content with the cap's owner closed away behind another part of the build, which is shut. */
const closedAway = (blueprint: string, ownerId: string): Registry => {
  const build = registry.vehicleBlueprints.get(blueprint)!;
  const closure = build.fittings.find(({ id }) => id !== ownerId)!.id;
  const fittings = build.fittings.map((fitting) =>
    fitting.id === ownerId ? { ...fitting, behind: closure } : fitting,
  );
  return { ...registry, vehicleBlueprints: new Map(registry.vehicleBlueprints).set(blueprint, { ...build, fittings }) };
};

interface Setup {
  tankFuel: string;
  canFuel?: string;
  inTank?: number;
  exposed?: boolean;
  /** Whether the tank can be worked off. */
  removable?: boolean;
  content?: Registry;
}

/** A player standing at a parked vehicle's filler cap, holding one can of `canFuel`, with `inTank` in the tank. */
const beside = ({ tankFuel, canFuel = tankFuel, inTank = 0, removable, ...setup }: Setup) => {
  const { blueprint, fittingId, ownerId } = tankOf(tankFuel, { exposed: setup.exposed });
  const content = removable ? serviceable(blueprint, fittingId) : (setup.content ?? registry);
  const runtime = createRuntime(undefined, false, undefined, { registry: content });
  const { inventory } = runtime;
  const put = (ok: boolean) => {
    if (!ok) {
      throw new Error('Could not set what the player holds');
    }
  };
  for (const item of Object.values(inventory.hands)) {
    put(inventory.move(item!, { kind: 'pile', pos: runtime.session.reach().feet }).ok);
  }
  const vehicleId = inventory.registerVehicle(
    { blueprint, placementKey: 'fixture.refuel', origin: [...runtime.player.body.pos] as Vec3, facing: 'n' },
    [],
    inTank ? { liquids: { [fittingId]: { liquid: tankFuel, volumeMicrolitres: inTank } } } : {},
  );
  const can = inventory.create(canTypeOf(canFuel));
  put(inventory.add(can, { kind: 'hand', side: 'right' }));
  const tank = () => inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!.item;
  const caps = () =>
    vehicleFillers(content, inventory.vehicles.get(vehicleId)!, runtime.session.vehicleParts.partsOf(vehicleId));
  const cap = caps().find(({ tankId }) => tankId === fittingId);
  // The fitting and port alone, so a case can still press where a cap was.
  const { fillers } = inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === ownerId)!;
  const [port] = Object.entries(fillers!).find(([, filled]) => filled === fittingId)!;
  if (cap) {
    const { min, max } = fillerBounds(cap);
    runtime.player.body.pos = [(min[0] + max[0]) / 2 / s, runtime.player.body.pos[1], (min[2] + max[2]) / 2 / s];
  }
  const press = () =>
    runtime.session.pours.pressFiller('right', { kind: 'vehicle', vehicleId, fittingId: ownerId, port });
  return { runtime, content, vehicleId, fittingId, ownerId, can, tank, caps, press };
};

const finish = ({ handling }: Runtime) => {
  const failed: unknown[] = [];
  for (let step = 0; handling.busy && step < 1000; step++) {
    failed.push(...handling.tick(handling.jobs[0]!.duration - handling.jobs[0]!.elapsed).failed);
  }
  if (handling.busy) {
    throw new Error('The pour did not finish');
  }
  return failed;
};

/** Two finished steps of the running pour, and half of the next. */
const pourPartWay = ({ handling }: Runtime) => {
  const step = handling.jobs[0]!.duration;
  handling.tick(step);
  handling.tick(step);
  handling.tick(step / 2);
};

/** Draws a vessel dry, as a player can. */
const emptyOut = ({ inventory }: Runtime, can: Item) => {
  const liquid = can.liquidContents?.kind === 'filled' ? can.liquidContents.liquid : '';
  if (!inventory.drawLiquids([{ uid: can.uid, liquid, volumeMicrolitres: volume(can) }]).ok) {
    throw new Error('Could not draw the vessel dry');
  }
};

type Point = Parameters<typeof applyPose>[1];

/** The middle of a cap's face, and which ways are out of it and up, in world metres. */
const capFace = ({ runtime, content, vehicleId, fittingId, caps }: ReturnType<typeof beside>) => {
  const cap = caps().find(({ tankId }) => tankId === fittingId)!;
  const part = runtime.session.vehicleParts.partsOf(vehicleId).find((own) => own.fittingId === cap.fittingId)!;
  const { frame, envelope } = content.models.get(part.model!)!.fillers!.find(({ id }) => id === cap.port)!;
  const mirrored = ([x, y, z]: Readonly<Point>): Point => [part.transform.mirror ? -x : x, y, z];
  const turned = (axis: Readonly<Point>): Vec3 => {
    const [from, to] = [applyPose(cap.pose, [0, 0, 0]), applyPose(cap.pose, mirrored(axis))];
    return to.map((value, i) => value - from[i]!) as Vec3;
  };
  return {
    face: applyPose(cap.pose, mirrored(frame.position)),
    out: turned(frame.normal),
    up: turned(frame.up),
    height: envelope.max[1] - envelope.min[1],
  };
};

/** What the player would aim at from `from` in metres, among these vehicles' parts and caps. */
const aimAt = (
  { runtime, content }: ReturnType<typeof beside>,
  vehicleIds: readonly number[],
  from: Readonly<Point>,
  direction: Readonly<Point>,
) => {
  const { vehicles } = runtime.inventory;
  const parts = runtime.session.vehicleParts;
  let filler: ReturnType<typeof pickVehicleFiller>;
  const target = pickInteractionTarget({
    inventory: runtime.inventory,
    entities: runtime.inventory.entities,
    origin: from.map((value) => value / s) as Vec3,
    direction: [...direction] as Vec3,
    maxDistance: 3 / s,
    blockSize: s,
    worldSeed: 1,
    isSolid: () => false,
    isOpaque: () => false,
    hasModel: () => false,
    vehicleParts: vehicleIds.flatMap((id) => [...parts.partsOf(id)]),
    vehicleFiller: (unit) => {
      filler = pickVehicleFiller({
        registry: content,
        vehicles,
        parts,
        vehicleIds,
        blockSize: s,
        origin: [...from] as Vec3,
        direction: unit,
        maxDistanceMetres: 3,
      });
      return filler;
    },
  });
  return { target, filler };
};

/** A second vehicle of the same build, parked on top of the first until a case moves it. */
const parkAnother = ({ runtime, vehicleId }: ReturnType<typeof beside>): number => {
  const { blueprint, origin } = runtime.inventory.vehicles.get(vehicleId)!;
  return runtime.inventory.registerVehicle(
    { blueprint: blueprint!, placementKey: 'fixture.neighbour', origin: [...origin] as Vec3, facing: 'n' },
    [],
  );
};

const reload = async (from: Runtime, content: Registry) => {
  const saved = await decodeSave(await encodeFixture(capture(from)), { version: formatVersion, contentLookup });
  return createRuntime(saved.snapshot, false, undefined, { registry: content });
};

/** Takes the tank off its vehicle, onto a pile clear of what the player put down. */
const takeOff = ({ inventory, session }: Runtime, vehicleId: number, fittingId: string) => {
  const fitted = inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!;
  const request = {
    vehicleId,
    fittingId,
    itemUid: fitted.item.uid,
    placement: copyVehicleWorkPlacement(fitted),
  };
  const [x, y, z] = session.reach().feet;
  const output = { kind: 'pile' as const, pos: [x + 2, y, z] as Vec3 };
  return { request, refusal: inventory.vehicleTransfer({ ...request, kind: 'remove', output }) };
};

describe('aiming at a filler cap', () => {
  // Every gasoline tank is inside a body, and a diesel truck's hangs in the open.
  it.each([
    ['diesel', 'an exposed tank', true],
    ['gasoline', 'a tank inside a body', false],
  ])('picks the %s cap of %s on a turned and tilted vehicle, and nothing beside or behind it', (fuel, _, exposed) => {
    const setup = beside({ tankFuel: fuel, exposed });
    const { runtime, vehicleId, fittingId } = setup;
    const [cos, sin] = [Math.cos(0.3), Math.sin(0.3)];
    runtime.inventory.vehicles.carry(vehicleId, {
      pose: { rotation: [cos, -sin, 0, sin, cos, 0, 0, 0, 1], translation: [0, 0, 0] },
      moving: false,
    });
    const { face, out, up, height } = capFace(setup);
    const aim = (from: Readonly<Point>, direction: Readonly<Point>) =>
      aimAt(setup, [vehicleId], from, direction).target;
    const at = (point: Readonly<Point>, metres: number) => point.map((value, i) => value + out[i]! * metres) as Vec3;
    const towards = out.map((value) => -value) as Vec3;
    expect(aim(at(face, 0.3), towards)).toMatchObject({ kind: 'vehicle', vehicleId, filler: { tankId: fittingId } });
    // Off the cap by its own height, and from the far side of the build.
    const aside = face.map((value, i) => value + up[i]! * height) as Vec3;
    for (const target of [aim(at(aside, 0.3), towards), aim(at(face, -2.5), out)]) {
      expect(target?.kind === 'vehicle' ? target.filler : undefined).toBeUndefined();
    }
  });

  it('hides a cap behind another vehicle that stands in front of it', () => {
    const setup = beside({ tankFuel: 'diesel', exposed: true });
    const { runtime, vehicleId } = setup;
    const { face, out } = capFace(setup);
    const eye = face.map((value, i) => value + out[i]! * 0.6) as Vec3;
    const towards = out.map((value) => -value) as Vec3;
    const other = parkAnother(setup);
    const aim = () => aimAt(setup, [vehicleId, other], eye, towards);
    expect(aim().filler?.filler.vehicleId).toBe(vehicleId);
    const [{ min, max }] = runtime.session.vehicleParts.partsOf(other)[0]!.boxes as [{ min: Vec3; max: Vec3 }];
    // One of its parts, moved to halfway along the line to the cap.
    runtime.inventory.vehicles.carry(other, {
      pose: {
        ...IDENTITY_POSE,
        translation: face.map((value, i) => value + out[i]! * 0.3 - (min[i]! + max[i]!) / 2) as Vec3,
      },
      moving: false,
    });
    const { target, filler } = aim();
    expect(filler?.filler.vehicleId).not.toBe(vehicleId);
    expect(target).toMatchObject({ kind: 'vehicle', vehicleId: other });
  });

  it("keeps a cap whose line a tilted neighbour's world box crosses and its shape does not", () => {
    const setup = beside({ tankFuel: 'diesel', exposed: true });
    const { runtime, vehicleId, fittingId } = setup;
    const { face, out } = capFace(setup);
    // Level, and at 45 degrees to the cap's face.
    const across: Vec3 = [-out[2]!, 0, out[0]!];
    const back = out.map((value, i) => (value + across[i]!) * Math.SQRT1_2) as Vec3;
    const side: Vec3 = [-back[2]!, 0, back[0]!];
    const eye = face.map((value, i) => value + back[i]! * 0.6) as Vec3;
    const towards = back.map((value) => -value) as Vec3;
    const other = parkAnother(setup);
    const boxes = runtime.session.vehicleParts.partsOf(other).flatMap((part) => part.boxes);
    // Turned so that its faces run along the line.
    const bearing = Math.atan2(back[0]!, back[2]!);
    const [cos, sin] = [Math.cos(bearing), Math.sin(bearing)];
    const turn = { rotation: [cos, 0, sin, 0, 1, 0, -sin, 0, cos] as const, translation: [0, 0, 0] as Vec3 };
    // The corner furthest towards the line, of the boxes at its height, set just short of it.
    const offLine = (point: Readonly<Point>) => point[0] * side[0]! + point[2] * side[2]!;
    const corner = boxes
      .filter(({ min, max }) => min[1]! < face[1]! && max[1]! > face[1]!)
      .flatMap(({ min, max }) =>
        [min[0]!, max[0]!].flatMap((x) => [min[2]!, max[2]!].map((z) => applyPose(turn, [x, face[1]!, z]))),
      )
      .toSorted((a, b) => offLine(a) - offLine(b))[0]!;
    const halfway = face.map((value, i) => value + back[i]! * 0.3 + side[i]! * 0.02) as Vec3;
    runtime.inventory.vehicles.carry(other, {
      pose: { ...turn, translation: [halfway[0]! - corner[0], 0, halfway[2]! - corner[2]] },
      moving: false,
    });

    const { target } = aimAt(setup, [vehicleId, other], eye, towards);
    const boxOnly = pickInteractionTarget({
      inventory: runtime.inventory,
      entities: runtime.inventory.entities,
      origin: eye.map((value) => value / s) as Vec3,
      direction: towards,
      maxDistance: 3 / s,
      blockSize: s,
      worldSeed: 1,
      isSolid: () => false,
      isOpaque: () => false,
      hasModel: () => false,
      vehicleParts: runtime.session.vehicleParts.partsOf(other),
    });
    expect(boxOnly).toMatchObject({ kind: 'vehicle', vehicleId: other });
    expect(boxOnly!.distanceBlocks).toBeLessThan(0.6 / s);
    expect(target).toMatchObject({ kind: 'vehicle', vehicleId, filler: { tankId: fittingId } });
  });

  it('offers no cap closed away behind a shut part, and takes no pour there', () => {
    const { blueprint, ownerId } = tankOf('gasoline');
    const { caps, press, can, tank } = beside({ tankFuel: 'gasoline', content: closedAway(blueprint, ownerId) });
    const full = volume(can);
    expect(caps()).toEqual([]);
    expect(press()).toBeDefined();
    expect([volume(can), volume(tank())]).toEqual([full, 0]);
  });
});

describe('pouring a held can into a vehicle', () => {
  it.each([
    ['diesel', 'an exposed tank', { exposed: true }],
    ['gasoline', 'a tank inside a car body', { exposed: false }],
  ])('takes from the can exactly what %s gives %s, and draws it back at the cap', (fuel, _, which) => {
    const { runtime, can, tank, press } = beside({ tankFuel: fuel, ...which });
    const total = volume(can);
    expect(press()).toBeUndefined();
    expect(finish(runtime)).toEqual([]);
    expect(volume(tank())).toBeGreaterThan(0);
    expect(volume(can) + volume(tank())).toBe(total);
    const fitted = volume(tank());
    expect(runtime.session.pours.pour(tank().uid, can.uid)).toBeUndefined();
    expect(finish(runtime)).toEqual([]);
    expect(volume(tank())).toBeLessThan(fitted);
    expect(volume(can) + volume(tank())).toBe(total);
    expect(runtime.inventory.locate(tank())?.kind).toBe('vehicle');
  });

  it('refuses the wrong fuel, a full tank and an empty can, each with its own reason, and moves nothing', () => {
    const { capacityMicrolitres } = registry.items.get(beside({ tankFuel: 'gasoline' }).tank().type)!.vessel!;
    const cases = [
      {
        setup: beside({ tankFuel: 'gasoline', canFuel: 'diesel' }),
        reason: coreMessage(registry, 'liquidWrongKind', {
          liquid: registry.liquids.get('diesel')!.name.toLowerCase(),
        }),
      },
      {
        setup: beside({ tankFuel: 'gasoline', inTank: capacityMicrolitres }),
        reason: coreMessage(registry, 'liquidReceiverFull'),
      },
      // Room for less than a step, which a running engine's tank has a moment after it was full.
      {
        setup: beside({ tankFuel: 'gasoline', inTank: capacityMicrolitres - 1 }),
        reason: coreMessage(registry, 'liquidReceiverFull'),
      },
      { setup: beside({ tankFuel: 'gasoline' }), reason: coreMessage(registry, 'liquidSourceEmpty'), empty: true },
    ];
    for (const { setup, reason, empty } of cases) {
      const { runtime, can, tank, press } = setup;
      if (empty) {
        emptyOut(runtime, can);
      }
      const before = [volume(can), volume(tank())];
      expect(press()).toBe(reason);
      expect(runtime.handling.busy).toBe(false);
      expect([volume(can), volume(tank())]).toEqual(before);
    }
  });

  it('refuses a cap whose tank has been taken off, and keeps the can full', () => {
    const { runtime, vehicleId, fittingId, can, press } = beside({ tankFuel: 'gasoline', removable: true });
    const full = volume(can);
    expect(takeOff(runtime, vehicleId, fittingId).refusal).toBeUndefined();
    expect(press()).toBe(coreMessage(registry, 'noTank'));
    expect(runtime.handling.busy).toBe(false);
    expect(volume(can)).toBe(full);
  });

  it('keeps only the finished steps when the hand lets go in the middle of one', () => {
    const { runtime, can, tank, press } = beside({ tankFuel: 'gasoline' });
    const total = volume(can);
    expect(press()).toBeUndefined();
    pourPartWay(runtime);
    const held = [volume(can), volume(tank())];
    expect(held[1]).toBeGreaterThan(0);
    runtime.session.pours.releaseUnheld(() => false);
    expect(finish(runtime)).toEqual([]);
    expect([volume(can), volume(tank())]).toEqual(held);
    expect(volume(can) + volume(tank())).toBe(total);
  });

  it.each(['the vehicle leaves reach', 'the tank is taken off'])('stops without moving more when %s', (what) => {
    const { runtime, vehicleId, fittingId, can, tank, press } = beside({ tankFuel: 'gasoline', removable: true });
    expect(press()).toBeUndefined();
    pourPartWay(runtime);
    const item = tank();
    const moved = [volume(can), volume(item)];
    expect(moved[1]).toBeGreaterThan(0);
    if (what === 'the tank is taken off') {
      expect(takeOff(runtime, vehicleId, fittingId).refusal).toBeUndefined();
      // The HUD asks for the pour's progress every frame, the one the tank came off in too.
      expect(() => runtime.session.pours.progress(runtime.handling.jobs[0]!)).not.toThrow();
    } else {
      runtime.inventory.vehicles.carry(vehicleId, {
        pose: { ...IDENTITY_POSE, translation: [100, 0, 0] },
        moving: true,
      });
    }
    expect(finish(runtime)).toHaveLength(1);
    expect([volume(can), volume(item)]).toEqual(moved);
  });

  it('loads a save made mid-pour with every finished step and no pour still running', async () => {
    const { runtime, content, can, tank, press } = beside({ tankFuel: 'gasoline' });
    expect(press()).toBeUndefined();
    pourPartWay(runtime);
    const kept = [volume(can), volume(tank())];
    expect(kept[1]).toBeGreaterThan(0);
    const loaded = await reload(runtime, content);
    const filled = loaded.inventory.itemByUid(tank().uid)!;
    expect([volume(loaded.inventory.itemByUid(can.uid)!), volume(filled)]).toEqual(kept);
    expect(loaded.handling.busy).toBe(false);
  });

  it('pours into a fitted tank from no inventory action', () => {
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline' });
    const full = volume(can);
    expect(runtime.session.pours.pour(can.uid, tank().uid)).toBe(coreMessage(registry, 'liquidTransferRefused'));
    expect(runtime.handling.busy).toBe(false);
    expect([volume(can), volume(tank())]).toEqual([full, 0]);
  });
});

describe('drawing from a fitted tank', () => {
  const source = ({ inventory, session }: Runtime) => ({
    inventory,
    pourRefusal: (from: number, to: number) => session.pours.vesselRefusal(from, to),
  });

  it('gauges a draw as one pour, not a step at a time', () => {
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline', inTank: 5_000_000 });
    const { handling, inventory, session } = runtime;
    expect(inventory.drawLiquids([{ uid: can.uid, liquid: 'gasoline', volumeMicrolitres: 1_000_000 }]).ok).toBe(true);
    expect(session.pours.pour(tank().uid, can.uid)).toBeUndefined();
    const gauge = () => session.pours.progress(handling.jobs[0]!)!;
    const step = handling.jobs[0]!.duration;
    const atStart = gauge();
    expect(atStart.elapsedSimSeconds).toBe(0);
    expect(atStart.durationSimSeconds).toBeGreaterThan(step);
    handling.tick(step);
    expect(gauge().elapsedSimSeconds).toBeCloseTo(step);
    expect(gauge().durationSimSeconds).toBeCloseTo(atStart.durationSimSeconds);
  });

  it('keeps a drawn tank and its cap across a save and a refit, and weighs what the tank holds', async () => {
    const { runtime, content, vehicleId, fittingId, can, tank } = beside({
      tankFuel: 'diesel',
      inTank: 5_000_000,
      exposed: true,
      removable: true,
    });
    const { inventory } = runtime;
    // Room for part of the tank only, so the load can be told from an empty tank and from the parked one.
    expect(inventory.drawLiquids([{ uid: can.uid, liquid: 'diesel', volumeMicrolitres: 1_000_000 }]).ok).toBe(true);
    const parkedWeight = weightOf(registry, tank());
    expect(runtime.session.pours.pour(tank().uid, can.uid)).toBeUndefined();
    expect(finish(runtime)).toEqual([]);
    const left = volume(tank());
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(5_000_000);
    expect(weightOf(registry, tank())).toBeLessThan(parkedWeight);
    const fittedIn = ({ inventory: held }: Runtime) =>
      held.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!;
    const loaded = await reload(runtime, content);
    const kept = fittedIn(loaded).item;
    expect(volume(kept)).toBe(left);
    expect(weightOf(registry, kept)).toBe(weightOf(registry, tank()));
    expect(volume(loaded.inventory.itemByUid(can.uid)!)).toBe(volume(can));

    const { fillers } = fittedIn(loaded);
    expect(Object.values(fillers ?? {})).toContain(fittingId);
    const { request, refusal } = takeOff(loaded, vehicleId, fittingId);
    expect(refusal).toBeUndefined();
    const resumed = await reload(loaded, content);
    expect(resumed.inventory.vehicleTransfer({ ...request, kind: 'install' })).toBeUndefined();
    expect(fittedIn(await reload(resumed, content)).fillers).toEqual(fillers);
  });

  const { screenText, actionMenu } = claimed(registry.ui, 'interface')!;
  const ring = { blocked: screenText.interaction.blocked, directions: actionMenu.directions.filler };
  const drawMenu = (runtime: Runtime, tank: () => Item) => tankDrawMenu(() => tankDraws(source(runtime), tank()), ring);

  it('sends nothing until the draw on the ring is chosen, then the transfer it was shown for', () => {
    const { runtime, vehicleId, can, tank } = beside({ tankFuel: 'gasoline', inTank: 5_000_000 });
    const { inventory, handling } = runtime;
    emptyOut(runtime, can);
    const draws = drawMenu(runtime, tank);
    const held = new ActionMenu();
    // Opening the ring moves nothing, and nor does letting go in its middle.
    expect(held.open('filler', { uid: vehicleId }, draws.entries)).toBeUndefined();
    expect(held.opened).toBeDefined();
    expect(draws.payload(held.confirm(draws.entries)?.id)).toBeUndefined();
    expect(handling.busy).toBe(false);
    held.open('filler', { uid: vehicleId }, draws.entries);
    held.step(draws.entries, 1);
    const sent = draws.payload(held.confirm(draws.entries)?.id);
    expect(sent).toEqual({ kind: 'liquid.pour', sourceUid: tank().uid, receiverUid: can.uid });
    // Another can has taken the hand since the choice was shown.
    expect(inventory.consume(can)).toBe(true);
    expect(inventory.add(inventory.create(can.type), { kind: 'hand', side: 'right' })).toBe(true);
    expect(runtime.session.pours.pour(sent!.sourceUid, sent!.receiverUid)).toBeDefined();
  });

  it('opens the ring on a refused draw, greyed out so it cannot be chosen', () => {
    // The can is already full.
    const { runtime, vehicleId, tank } = beside({ tankFuel: 'gasoline', inTank: 5_000_000 });
    const draws = drawMenu(runtime, tank);
    const held = new ActionMenu();
    held.open('filler', { uid: vehicleId }, draws.entries);
    expect(held.opened).toBeDefined();
    expect(draws.entries).toMatchObject([{ unavailable: true }]);
    held.step(draws.entries, 1);
    expect(held.confirm(draws.entries)).toBeUndefined();
  });

  it.each([
    ['the can drawn into', 'receiver'],
    ['the can drawn from', 'source'],
  ] as const)('pours between cans with no hand on a ladder, which holds %s', (_, held) => {
    const ladder = { type: 'ladder', pos: [5, 1, 5] as Vec3, size: [1, 1, 1] as Vec3, facing: 'n' as const };
    const f = pourFixture({ furniture: [...placements.map(({ entitySpec }) => entitySpec!), ladder] });
    const { session } = f;
    const offHand = offSide(session.character);
    const onLadder = f.holdCan(GASOLINE_CAN, offHand);
    const free = f.holdCan(GASOLINE_CAN, offHand === 'left' ? 'right' : 'left');
    const [from, to] = held === 'source' ? [onLadder, free] : [free, onLadder];
    expect(
      session.inventory.drawLiquids([{ uid: to.uid, liquid: 'gasoline', volumeMicrolitres: volumeOf(to) }]).ok,
    ).toBe(true);
    expect(session.pours.pour(from.uid, to.uid)).toBeUndefined();
    f.seconds(STEP_SECONDS * 2);
    const moved = [volumeOf(from), volumeOf(to)];
    expect(moved[1]).toBeGreaterThan(0);
    expect(session.grabLadder(f.piece(ladder))).toBeUndefined();
    expect(session.ladderHold.on).toBe(true);
    // The running pour stops at its next step, and no other starts.
    f.seconds(STEP_SECONDS * 2);
    expect(session.pours.pour(from.uid, to.uid)).toBeDefined();
    expect([volumeOf(from), volumeOf(to)]).toEqual(moved);
  });

  it('tells two cans of one type apart by label', () => {
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline' });
    const { inventory } = runtime;
    expect(inventory.add(inventory.create(can.type), { kind: 'hand', side: 'left' })).toBe(true);
    const labels = tankDraws(source(runtime), tank()).map(({ label }) => label);
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('reaches a fitted tank at its cap, not at the tank itself', () => {
    const { runtime, vehicleId, fittingId, can, tank, caps } = beside({
      tankFuel: 'gasoline',
      inTank: 5_000_000,
    });
    const { inventory, player } = runtime;
    emptyOut(runtime, can);
    expect(inventory.planLiquidTransfer(tank().uid, can.uid).ok).toBe(true);
    const { min, max } = fillerBounds(caps().find(({ tankId }) => tankId === fittingId)!);
    const cap = [(min[0] + max[0]) / 2 / s, (min[2] + max[2]) / 2 / s];
    const [, y] = player.body.pos;
    // Somewhere near the build the tank is within reach and its cap is not.
    const steps = Array.from({ length: 33 }, (_, i) => (i - 16) / 2);
    const stance = steps
      .flatMap((dx) => steps.map((dz): Vec3 => [cap[0]! + dx, y, cap[1]! + dz]))
      .find((pos) => {
        player.body.pos = pos;
        return inventory.canReachVehicle(vehicleId, fittingId) && !inventory.canReachFiller(vehicleId, fittingId);
      });
    expect(stance).toBeDefined();
    player.body.pos = stance!;
    expect(inventory.transferLiquid(tank().uid, can.uid)).toEqual({ ok: false, reason: 'unreachable' });
    expect(volume(can)).toBe(0);
  });
});

it('puts every fuel an engine burns somewhere in loot, held by a vessel that pours', () => {
  const rolled = new Set(
    [...registry.loot.values()].flatMap(({ entries }) =>
      entries.flatMap((entry) => (entry.table === undefined && entry.item ? [entry.item] : [])),
    ),
  );
  const found = new Set(
    [...rolled].flatMap((id) => {
      const vessel = registry.items.get(id)?.vessel;
      return vessel?.pour && vessel.initialContents.kind === 'filled' ? [vessel.initialContents.liquid] : [];
    }),
  );
  const burned = [...registry.items.values()].flatMap(({ vehicle }) => (vehicle?.engine ? [vehicle.engine.fuel] : []));
  expect(burned).not.toEqual([]);
  expect(burned.filter((fuel) => !found.has(fuel))).toEqual([]);
});
