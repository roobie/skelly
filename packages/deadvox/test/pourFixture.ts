// A real-size generator on the cable cases' floor, and the cans a player pours into it from.

import type { BlockEntity } from '@skelly/engine/world';
import { arrange, base, device, fixture, registry } from './powerCableFixture.ts';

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
    press: (side: 'left' | 'right' = 'right') => session.pours.pressFiller(side, piece()),
    seconds: (count: number) => session.sim.scheduler.advance(count),
  };
};
