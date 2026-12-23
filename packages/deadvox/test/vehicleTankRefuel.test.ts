import type { Registry } from '@skelly/engine/content';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { weightOf } from '@skelly/engine/internal/core/items.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { tankPourActions } from '@skelly/presentation/internal/ui/tankPours.ts';
import { tankPourMenu } from '@skelly/presentation/internal/ui/vehicleActions.ts';
import { describe, expect, it } from 'vitest';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import {
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  formatVersion,
  type Runtime,
  registry,
} from './snapshotTestSupport.ts';

/**
 * The first factory build with a fitted tank that takes `fuel`, and that tank's fitting; with `capped`, a tank that
 * draws its own cap, so taking it off takes the cap binding's owner off.
 */
const tankOf = (fuel: string, capped = false) =>
  [...registry.vehicleBlueprints.values()].flatMap((blueprint) =>
    blueprint.fittings
      .filter(({ part, fillers }) => {
        const accepts = registry.items.get(part)?.vessel?.accepts;
        return accepts !== undefined && accepts !== 'any' && accepts.includes(fuel) && (!capped || fillers);
      })
      .map((fitting) => ({ blueprint: blueprint.id, fittingId: fitting.id })),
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

/** A player beside a parked vehicle, holding one can of `canFuel`, with the vehicle's tank holding `inTank`. */
const beside = ({ tankFuel, canFuel = tankFuel, inTank = 0, capped }: Setup) => {
  const { blueprint, fittingId } = tankOf(tankFuel, capped);
  const content = capped ? serviceable(blueprint, fittingId) : registry;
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
  return { runtime, content, vehicleId, fittingId, can, tank };
};
interface Setup {
  tankFuel: string;
  canFuel?: string;
  inTank?: number;
  capped?: boolean;
}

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

describe('pouring between a held can and a fitted tank', () => {
  it.each(['gasoline', 'diesel'])('pours %s in and draws it back, keeping the volume and the tank fitted', (fuel) => {
    const { runtime, can, tank } = beside({ tankFuel: fuel });
    const { inventory } = runtime;
    const total = volume(can);
    expect(runtime.session.pours.pour(can.uid, tank().uid)).toBeUndefined();
    expect(finish(runtime)).toEqual([]);
    expect(volume(tank())).toBeGreaterThan(0);
    expect(volume(can) + volume(tank())).toBe(total);
    const fitted = volume(tank());
    expect(runtime.session.pours.pour(tank().uid, can.uid)).toBeUndefined();
    expect(finish(runtime)).toEqual([]);
    expect(volume(tank())).toBeLessThan(fitted);
    expect(volume(can) + volume(tank())).toBe(total);
    expect(inventory.locate(tank())?.kind).toBe('vehicle');
  });

  it('gauges a draw from a fitted tank as one pour, not a step at a time', () => {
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

  it('refuses the wrong fuel, a full receiver and an empty source, each with its own reason', () => {
    const wrong = beside({ tankFuel: 'gasoline', canFuel: 'diesel' });
    expect(wrong.runtime.session.pours.pour(wrong.can.uid, wrong.tank().uid)).toBe(
      coreMessage(registry, 'liquidWrongKind', { liquid: registry.liquids.get('diesel')!.name.toLowerCase() }),
    );
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline' });
    expect(runtime.session.pours.pour(tank().uid, can.uid)).toBe(coreMessage(registry, 'liquidSourceEmpty'));
    const { capacityMicrolitres } = registry.items.get(tank().type)!.vessel!;
    const full = beside({ tankFuel: 'gasoline', inTank: capacityMicrolitres });
    expect(full.runtime.session.pours.pour(full.can.uid, full.tank().uid)).toBe(
      coreMessage(registry, 'liquidReceiverFull'),
    );
    expect(wrong.runtime.handling.busy || runtime.handling.busy || full.runtime.handling.busy).toBe(false);
  });

  it('stops without moving more when the vehicle leaves reach mid-pour', () => {
    const { runtime, vehicleId, can, tank } = beside({ tankFuel: 'gasoline' });
    expect(runtime.session.pours.pour(can.uid, tank().uid)).toBeUndefined();
    runtime.handling.tick(runtime.handling.jobs[0]!.duration);
    const moved = volume(tank());
    expect(moved).toBeGreaterThan(0);
    runtime.inventory.vehicles.carry(vehicleId, {
      pose: { ...IDENTITY_POSE, translation: [100, 0, 0] },
      moving: true,
    });
    expect(finish(runtime)).toHaveLength(1);
    expect(volume(tank())).toBe(moved);
  });

  it('keeps a drawn tank and its cap across a save and a refit, and weighs what the tank holds', async () => {
    const { runtime, content, vehicleId, fittingId, can, tank } = beside({
      tankFuel: 'diesel',
      inTank: 5_000_000,
      capped: true,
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
    const reload = async (from: Runtime) => {
      const saved = await decodeSave(await encodeFixture(capture(from)), { version: formatVersion, contentLookup });
      return createRuntime(saved.snapshot, false, undefined, { registry: content });
    };
    const fittedIn = ({ inventory: held }: Runtime) =>
      held.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === fittingId)!;
    const loaded = await reload(runtime);
    const kept = fittedIn(loaded).item;
    expect(volume(kept)).toBe(left);
    expect(weightOf(registry, kept)).toBe(weightOf(registry, tank()));
    expect(volume(loaded.inventory.itemByUid(can.uid)!)).toBe(volume(can));

    const fitted = fittedIn(loaded);
    const { fillers } = fitted;
    expect(Object.values(fillers ?? {})).toContain(fittingId);
    const request = { vehicleId, fittingId, itemUid: kept.uid, placement: copyVehicleWorkPlacement(fitted) };
    // A tank does not share the pile the player's things were put down in.
    const [x, y, z] = loaded.session.reach().feet;
    const output = { kind: 'pile' as const, pos: [x + 2, y, z] as Vec3 };
    expect(loaded.inventory.vehicleTransfer({ ...request, kind: 'remove', output })).toBeUndefined();
    const resumed = await reload(loaded);
    expect(resumed.inventory.vehicleTransfer({ ...request, kind: 'install' })).toBeUndefined();
    expect(fittedIn(await reload(resumed)).fillers).toEqual(fillers);
  });

  it('sends the transfer a held choice was shown for, though another can has taken its hand since', () => {
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline' });
    const { inventory } = runtime;
    const source = {
      inventory,
      clock: runtime.sim.clock,
      pourRefusal: (from: number, to: number) => runtime.session.pours.vesselRefusal(from, to),
    };
    const menu = tankPourMenu(() => tankPourActions(source, tank()));
    expect(inventory.consume(can)).toBe(true);
    expect(inventory.add(inventory.create(can.type), { kind: 'hand', side: 'right' })).toBe(true);
    const sent = menu.payload('pourIn')!;
    expect(sent).toEqual({ kind: 'liquid.pour', sourceUid: can.uid, receiverUid: tank().uid });
    expect(runtime.session.pours.pour(sent.sourceUid, sent.receiverUid)).toBeDefined();
  });

  it('tells two cans of one type apart by label', () => {
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline' });
    const { inventory } = runtime;
    expect(inventory.add(inventory.create(can.type), { kind: 'hand', side: 'left' })).toBe(true);
    const labels = tankPourActions(
      { inventory, clock: runtime.sim.clock, pourRefusal: (from, to) => runtime.session.pours.vesselRefusal(from, to) },
      tank(),
    ).map(({ label }) => label);
    expect(labels).toHaveLength(4);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('refuses a transfer to a fitted tank the player cannot reach', () => {
    const { runtime, vehicleId, can, tank } = beside({ tankFuel: 'gasoline' });
    runtime.inventory.vehicles.carry(vehicleId, {
      pose: { ...IDENTITY_POSE, translation: [100, 0, 0] },
      moving: false,
    });
    expect(runtime.inventory.transferLiquid(can.uid, tank().uid)).toEqual({ ok: false, reason: 'unreachable' });
    expect(volume(tank())).toBe(0);
  });

  it('lists a fitted tank both ways by the vessel in hand, as commands the core admits or refuses', () => {
    const { runtime, can, tank } = beside({ tankFuel: 'gasoline' });
    const { inventory } = runtime;
    const [pourIn, drawOut] = tankPourActions(
      { inventory, clock: runtime.sim.clock, pourRefusal: (from, to) => runtime.session.pours.vesselRefusal(from, to) },
      tank(),
    );
    expect(pourIn!.payload).toEqual({ kind: 'liquid.pour', sourceUid: can.uid, receiverUid: tank().uid });
    expect(pourIn!.refusal).toBeUndefined();
    expect(pourIn!.span).toBeDefined();
    expect(drawOut!.payload).toEqual({ kind: 'liquid.pour', sourceUid: tank().uid, receiverUid: can.uid });
    expect(drawOut!.refusal).toBe(coreMessage(registry, 'liquidSourceEmpty'));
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
