// Drawing from a fitted tank into the vessels in hand, which the hold at its filler cap offers. Filling one is a held
// press at the cap; see `packages/engine/src/game/pourJobs.ts`, `createPourJobs`.
import type { ReplayActionPayload } from '@skelly/engine/input';
import { claimed, type Inventory, type Item } from '@skelly/engine/inventory';
import { dominantSide } from '@skelly/engine/sim';
import { fillText } from '@skelly/engine/text';
import { underRemoval } from '@skelly/engine/vehicles';

export type LiquidPourPayload = Extract<ReplayActionPayload, { kind: 'liquid.pour' }>;

export interface TankDraw {
  readonly label: string;
  readonly payload: LiquidPourPayload;
  /** Why the core refuses the draw now; a refused draw stays listed so its reason can be read. */
  readonly refusal: string | undefined;
}

export interface TankPourSource {
  readonly inventory: Pick<Inventory, 'registry' | 'name' | 'hands' | 'character' | 'locate' | 'vehicles'>;
  /** The core admission for one pour; see `packages/engine/src/game/pourJobs.ts`, `createPourJobs`. */
  readonly pourRefusal: (sourceUid: number, receiverUid: number) => string | undefined;
}

/** A draw into each vessel in hand that pours, the dominant hand's first. A tank a job is taking out has none. */
export const tankDraws = ({ inventory, pourRefusal }: TankPourSource, tank: Item): TankDraw[] => {
  const at = inventory.locate(tank);
  if (
    !inventory.registry.items.get(tank.type)?.vessel ||
    (at?.kind === 'vehicle' && underRemoval(inventory.vehicles.get(at.vehicleId), at.fittingId))
  ) {
    return [];
  }
  const { vehicle: text, quickbar } = claimed(inventory.registry.ui, 'interface')!.screenText;
  const dominant = dominantSide(inventory.character);
  const cans = [dominant, dominant === 'left' ? ('right' as const) : ('left' as const)].flatMap((side) => {
    const can = inventory.hands[side];
    return can && inventory.registry.items.get(can.type)?.vessel?.pour ? [{ side, can }] : [];
  });
  return cans.map(({ side, can }): TankDraw => {
    // Two cans of a type share a name, so with one in each hand only the hand tells their choices apart.
    const item =
      cans.length > 1
        ? fillText(text.vesselInHand, {
            item: inventory.name(can),
            hand: side === 'right' ? quickbar.inRightHand : quickbar.inLeftHand,
          })
        : inventory.name(can);
    return {
      label: fillText(text.drawOut, { item }),
      payload: { kind: 'liquid.pour', sourceUid: tank.uid, receiverUid: can.uid },
      refusal: pourRefusal(tank.uid, can.uid),
    };
  });
};
