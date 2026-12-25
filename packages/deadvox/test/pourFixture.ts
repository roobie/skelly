// A real-size generator on the cable cases' floor, and the cans a player pours into it from.

import { fillerBounds, vehicleFillers } from '@skelly/engine/vehicles';
import type { BlockEntity, Vec3 } from '@skelly/engine/world';
import { arrange, base, blockSize, device, fixture, registry } from './powerCableFixture.ts';

export const GENERATOR = 'fuel_generator';
export const GASOLINE_CAN = 'jerry_can';
export const DIESEL_CAN = 'diesel_can';
/** The fixture's own can, so no case rides on the rate the content authors. */
export const CAN_POUR = { incrementMicrolitres: 100_000, microlitresPerSimSecond: 500_000 };
export const STEP_SECONDS = CAN_POUR.incrementMicrolitres / CAN_POUR.microlitresPerSimSecond;
const items = new Map(
  [...registry.items].map(([id, def]) => [
    id,
    id === GASOLINE_CAN || id === DIESEL_CAN ? { ...def, vessel: { ...def.vessel!, pour: CAN_POUR } } : def,
  ]),
);
/** The content's own furniture, so the generator is the real one. */
const content = { ...registry, items, furniture: base.furniture };
const { size } = base.furniture.get(GENERATOR)!;
// Clear of the spawn, so the player stands beside it rather than in it.
const placed = device(GENERATOR, [2, 1, 4], 'plant');
export const placements = [{ ...placed, entitySpec: { ...placed.entitySpec!, size } }];

export const volumeOf = (item: { liquidContents?: { kind: string; volumeMicrolitres?: number } | undefined }): number =>
  item.liquidContents?.volumeMicrolitres ?? 0;

/** The generator drinking fast enough to run its tank dry within a case. */
const thirstyContent = {
  ...content,
  powerDevices: new Map(
    [...base.powerDevices].map(([id, def]) => [
      id,
      def.kind === 'generator' ? { ...def, burnLitresPerGameHour: 10_000 } : def,
    ]),
  ),
};

/**
 * Parks a diesel vehicle whose tank draws its own cap, turned so the cap faces the spawn a couple of blocks ahead of
 * it; answers the cap's middle in blocks and the fitted tank.
 */
export const parkAtFiller = ({ session }: ReturnType<typeof fixture>) => {
  const { inventory } = session;
  const [blueprint, tankId] = [...registry.vehicleBlueprints.values()].flatMap((build) =>
    build.fittings.flatMap(({ id, part, fillers }) => {
      const accepts = registry.items.get(part)?.vessel?.accepts;
      const own = Object.values(fillers ?? {}).includes(id);
      return own && accepts !== 'any' && accepts?.includes('diesel') ? [[build.id, id] as const] : [];
    }),
  )[0]!;
  const park = (origin: Vec3, heading: 'n' | 'e' | 's' | 'w', key: string) => {
    const vehicleId = inventory.registerVehicle({ blueprint, placementKey: key, origin, facing: heading }, []);
    const parts = session.vehicleParts.partsOf(vehicleId);
    const cap = vehicleFillers(registry, inventory.vehicles.get(vehicleId)!, parts).find((c) => c.tankId === tankId)!;
    const { min, max } = fillerBounds(cap);
    const middle = min.map((value, axis) => (value + max[axis]!) / 2 / blockSize) as Vec3;
    // How far towards the spawn's side of the build the cap stands.
    const zs = parts.flatMap(({ boxes }) => boxes.flatMap((box) => [box.min[2] / blockSize, box.max[2] / blockSize]));
    return { vehicleId, middle, proud: middle[2] - (Math.min(...zs) + Math.max(...zs)) / 2 };
  };
  // Tried far off, so none stands where the one that is kept goes.
  const tried = (['n', 'e', 's', 'w'] as const).map((compass, i) => {
    const origin: Vec3 = [1000 + 100 * i, 1, 1000];
    const { middle, proud } = park(origin, compass, `fixture.try.${compass}`);
    return { compass, proud, offset: middle.map((value, axis) => value - origin[axis]!) as Vec3 };
  });
  const { compass: toward, offset } = tried.reduce((best, next) => (next.proud > best.proud ? next : best));
  const [x, , z] = session.reach().feet;
  const { vehicleId, middle } = park(
    [Math.round(x - offset[0]), 1, Math.round(z - 2 - offset[2])],
    toward,
    'fixture.fill',
  );
  const tank = () => inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === tankId)!.item;
  return { vehicleId, cap: middle, tank };
};

export const pourFixture = (
  options: Parameters<typeof fixture>[3] & { restore?: Parameters<typeof fixture>[0]; thirsty?: boolean } = {},
) => {
  const { restore, thirsty, ...rest } = options;
  const f = fixture(restore, undefined, placements, { content: thirsty ? thirstyContent : content, ...rest });
  const { session, power } = f;
  const piece = (): BlockEntity => session.entities.atOrigin(placed.pos)!;
  const id = () => power.control(piece())!.id;
  // The cable cases find it switched on; a pour's cases start it themselves, so no burn hides in their figures.
  if (!restore) {
    arrange(session.powerControl(piece().uid, false), 'switch the generator off');
  }
  return {
    ...f,
    generatorPiece: piece,
    holdCan: (type = GASOLINE_CAN, side: 'left' | 'right' = 'right') => {
      const can = session.inventory.create(type);
      if (!session.inventory.add(can, { kind: 'hand', side })) {
        throw new Error('Could not hold fixture can');
      }
      return can;
    },
    /** The tank's fuel in whole microlitres, rounded up as a pour reads it. */
    fuel: (): number => volumeOf({ liquidContents: power.tank(piece())!.contents }),
    /** The tank's fuel in the network's own units. */
    units: (): number => power.network.snapshot().devices.find((entry) => entry.id === id())!.fuelUnits,
    press: (side: 'left' | 'right' = 'right') =>
      session.pours.pressFiller(side, { kind: 'generator', entity: piece() }),
    seconds: (count: number) => session.sim.scheduler.advance(count),
  };
};
