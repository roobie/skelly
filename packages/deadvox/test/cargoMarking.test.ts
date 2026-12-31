// Fitting a set of tie-downs at a marked-out size, through the ordinary part job.

import { actionText } from '@skelly/engine/internal/core/actionText.ts';
import type { FloorCell } from '@skelly/engine/internal/core/cargoSpace.ts';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { applyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { buildFramePose } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { decodeSave } from '@skelly/engine/save';
import { describe, expect, it } from 'vitest';
import { fitCargo } from './cargoFitSupport.ts';
import {
  blockId,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  formatVersion,
  scale,
} from './snapshotTestSupport.ts';

type Runtime = ReturnType<typeof createRuntime>;

const layGround = (runtime: Runtime) => {
  const [x, y, z] = runtime.player.body.pos.map(Math.floor) as [number, number, number];
  for (let dx = -16; dx <= 16; dx++) {
    for (let dz = -16; dz <= 16; dz++) {
      runtime.world.setBlock(x + dx, y - 1, z + dz, blockId('planks'));
    }
  }
};

/** The truck with its own cargo space gone, the player at its side with the tailgate down and a set of tie-downs. */
const stage = () => {
  const runtime = createRuntime();
  const { inventory, player } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
      throw new Error('The hands would not empty');
    }
  }
  const id = inventory.registerVehicle(
    { blueprint: 'military_cargo_truck', placementKey: 'marked', origin: [...player.body.pos], facing: 'n' },
    ['bed_cargo'],
  );
  inventory.vehicles.setOpen(inventory.registry, id, 'tailgate', true);
  layGround(runtime);
  const parts = runtime.session.vehicleParts.partsOf(id);
  const rear = Math.min(...parts.flatMap(({ boxes }) => boxes.map(({ min }) => min[0])));
  player.body.pos[0] = (rear - 0.3) / scale.blockSize;
  const item = inventory.create('cargo_space');
  if (!inventory.add(item, { kind: 'hand', side: 'right' })) {
    throw new Error('The tie-downs did not go in hand');
  }
  const [floor] = inventory.vehicles.get(id)!.fittings.flatMap((fitting) => {
    const map = inventory.cargoFloorOf(id, fitting.id, item.type);
    return map ? [map] : [];
  });
  // The free cell at the floor's low corner.
  const anchor = [...floor!.region.clearance.keys()]
    .map((cell) => cell.split(',').map(Number) as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]!;
  const to: FloorCell = [anchor[0] + 2, anchor[1] + 1];
  const sizing = () => inventory.cargoSizing(id, floor!.region.support, item.uid, { anchor, to })!;
  const target = { id: 'marked_cargo', ...sizing().placement! };
  const startFit = () =>
    runtime.session.crafting.servicePart({
      target: { kind: 'vehicle', vehicleId: id, site: target },
      operation: 'fit',
      itemUid: item.uid,
    });
  return { runtime, id, item, floor: floor!, sizing, target, startFit };
};

const job = (runtime: Runtime, id: number) => runtime.inventory.vehicles.get(id)!.work;
const finish = (runtime: Runtime, id: number) =>
  runtime.sim.scheduler.advance(job(runtime, id)!.work!.duration / runtime.sim.clock.ratio + 1);
const unsized = (item: { cargo?: unknown; pockets?: unknown }) => [item.cargo, item.pockets];

const decode = async (snapshot: ReturnType<typeof capture>) =>
  await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });

describe('fitting tie-downs', () => {
  it('commits the previewed place and size, and only as the job ends', () => {
    const { runtime, id, item, sizing, startFit } = stage();
    const preview = sizing().placement!;
    expect(startFit()).toBeUndefined();
    expect(unsized(item)).toEqual([undefined, undefined]);
    finish(runtime, id);
    const fitted = runtime.inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.item === item)!;
    expect([item.cargo, fitted.at, fitted.supportedBy]).toEqual([preview.cargo, preview.at, preview.supportedBy]);
  });

  it('leaves the tie-downs as they were through a pause, a save, a load and a cancel', async () => {
    const { runtime, id, item, target, startFit } = stage();
    const before = snapshotItem(item);
    startFit();
    runtime.sim.scheduler.advance(job(runtime, id)!.work!.duration / runtime.sim.clock.ratio / 2);
    runtime.sim.actions.stop();
    const loaded = createRuntime((await decode(capture(runtime))).snapshot);
    layGround(loaded);
    const work = job(loaded, id)!;
    const [held] = work.work!.components;
    expect(snapshotItem(held!)).toEqual(before);
    expect((work.work as { site: { target: unknown } }).site.target).toEqual(target);
    expect(loaded.session.crafting.act(work.uid, 'apart')).toBeUndefined();
    expect(unsized(loaded.inventory.itemByUid(item.uid)!)).toEqual([undefined, undefined]);
  });

  it('refuses a size the floor would not make, and leaves the tie-downs as they were', () => {
    const { runtime, id, item, target, startFit } = stage();
    const [x, y, z] = target.cargo;
    // A size short of the floor's height, and one far wider than any floor.
    for (const cargo of [
      [x, y - 1, z],
      [Number.MAX_SAFE_INTEGER, y, z],
    ] as [number, number, number][]) {
      const refused = runtime.session.crafting.servicePart({
        target: { kind: 'vehicle', vehicleId: id, site: { ...target, cargo } },
        operation: 'fit',
        itemUid: item.uid,
      });
      expect(refused).toBeDefined();
      expect(job(runtime, id)).toBeUndefined();
      expect(unsized(item)).toEqual([undefined, undefined]);
    }
    // Nor does a removal name one.
    startFit();
    finish(runtime, id);
    const removal = runtime.inventory.vehicleTransfer({
      kind: 'remove',
      vehicleId: id,
      fittingId: target.id,
      itemUid: item.uid,
      placement: target,
      output: { kind: 'pile', pos: runtime.inventory.dropFeet()! },
    });
    expect(removal).toBeDefined();
    expect(runtime.inventory.vehicles.get(id)!.fittings.map((fitting) => fitting.item)).toContain(item);
  });

  it('refuses at Start a floor that changed after the preview', () => {
    const { runtime, id, item, sizing, startFit } = stage();
    const [x, , z] = sizing().cells;
    const { left, right } = runtime.inventory.hands;
    expect([left, right]).toContain(item);
    runtime.inventory.move(item, { kind: 'pile', pos: runtime.inventory.dropFeet()! });
    const other = fitCargo(runtime.inventory, id, [x, 1, z]);
    runtime.inventory.move(item, { kind: 'hand', side: 'right' });
    expect(other).toBeDefined();
    expect(startFit()).toBeDefined();
    expect(job(runtime, id)).toBeUndefined();
  });

  it('refuses a save whose held fit could not have been made', async () => {
    const { runtime, id, startFit } = stage();
    startFit();
    runtime.sim.actions.stop();
    const taken = runtime.inventory.vehicles.get(id)!.fittings[0]!.id;
    const tamperings: ((target: { id: string; cargo: number[] }) => void)[] = [
      (target) => {
        target.cargo[1]! -= 1;
      },
      (target) => {
        target.cargo[0] = Number.MAX_SAFE_INTEGER;
      },
      (target) => {
        target.cargo.push(1);
      },
      (target) => {
        target.id = taken;
      },
    ];
    const refused = tamperings.map(async (tamper) => {
      const snapshot = structuredClone(capture(runtime));
      const held = snapshot.world.vehicles.instances[0]!.vehicle.work!.work as {
        site: { target: { id: string; cargo: number[] } };
      };
      tamper(held.site.target);
      await expect(async () => createRuntime((await decode(snapshot)).snapshot)).rejects.toThrow('its own part job');
    });
    await Promise.all(refused);
  });

  it('does not mark out room round somebody, at Start or as the job ends', () => {
    const { runtime, id, item, floor, target, startFit } = stage();
    const outside: [number, number, number] = [...runtime.player.body.pos];
    const s = scale.blockSize;
    // On the ground beside the truck, leaning a hand's breadth into the outline. A truck facing north has its own
    // x along the world's z, so the outline's width is what faces the player.
    const posed = applyPose(buildFramePose(runtime.inventory.vehicles, s, id), target.at);
    const nearEdge = (posed[0] - (target.cargo[2] * floor.cellMetres) / 2) / s;
    const within: [number, number, number] = [
      nearEdge - runtime.player.body.halfWidth + 0.05,
      outside[1],
      posed[2] / s,
    ];
    const refusal = actionText(runtime.inventory.registry).vehicleParts.inTheWay.player;
    runtime.player.body.pos.splice(0, 3, ...within);
    expect(startFit()).toBe(refusal);
    runtime.player.body.pos.splice(0, 3, ...outside);
    expect(startFit()).toBeUndefined();
    runtime.player.body.pos.splice(0, 3, ...within);
    finish(runtime, id);
    expect(job(runtime, id)).toBeDefined();
    expect(unsized(item)).toEqual([undefined, undefined]);
  });

  it('does not mark out room on a vehicle somebody sits in, at Start, resume or completion', () => {
    // The cab shuts the bed away from this truck's own seats, and reach is not what this is about.
    const reaching = () => {
      const staged = stage();
      staged.runtime.inventory.cargoReach = () => 'reached';
      return staged;
    };
    const seated = reaching();
    const refusal = actionText(seated.runtime.inventory.registry).vehicleParts.inTheWay.player;
    expect(seated.runtime.session.seat.sit(seated.id)).toBe('seated');
    expect(seated.startFit()).toBe(refusal);

    // Started on foot, then sat in: the job may neither end nor go on.
    const { runtime, id, item, startFit } = reaching();
    expect(startFit()).toBeUndefined();
    expect(runtime.session.seat.sit(id)).toBe('seated');
    finish(runtime, id);
    expect(unsized(item)).toEqual([undefined, undefined]);
    runtime.sim.actions.stop();
    expect(runtime.session.crafting.act(job(runtime, id)!.uid, 'continue')).toBe(refusal);
  });
});
