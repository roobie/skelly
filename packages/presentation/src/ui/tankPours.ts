// The pours between a fitted tank and the vessels in hand, which the hold menu, the tank's work site and its details offer.
import type { ReplayActionPayload } from '@skelly/engine/input';
import { claimed, type Inventory, type Item, pourTuning } from '@skelly/engine/inventory';
import { type ClockSettings, dominantSide, simSeconds, simToGameSeconds } from '@skelly/engine/sim';
import { fillText } from '@skelly/engine/text';
import { underRemoval } from '@skelly/engine/vehicles';
import { craftingText, craftTime } from './craftReadout.ts';

export type LiquidPourPayload = Extract<ReplayActionPayload, { kind: 'liquid.pour' }>;

export interface TankPourAction {
  readonly direction: 'pourIn' | 'drawOut';
  readonly label: string;
  /** The game time the pour takes, as every job shows it; a refused pour has none. */
  readonly span?: string;
  readonly payload: LiquidPourPayload;
  /** Why the core refuses the pour now; a refused pour stays listed so its reason can be read. */
  readonly refusal: string | undefined;
}

export interface TankPourSource {
  readonly inventory: Pick<
    Inventory,
    'registry' | 'name' | 'hands' | 'character' | 'planLiquidTransfer' | 'locate' | 'vehicles'
  >;
  readonly clock: ClockSettings;
  /** The core admission for one pour; see `packages/engine/src/game/survival.ts`, `Survival.pourRefusal`. */
  readonly pourRefusal: (sourceUid: number, receiverUid: number) => string | undefined;
}

/**
 * Pouring between a fitted tank and each vessel in hand that pours, the dominant hand's first. A tank a job is taking
 * out has none.
 */
export const tankPourActions = ({ inventory, clock, pourRefusal }: TankPourSource, tank: Item): TankPourAction[] => {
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
  return cans.flatMap(({ side, can }) => {
    // Two cans of a type share a name, so with one in each hand only the hand tells their choices apart.
    const item =
      cans.length > 1
        ? fillText(text.vesselInHand, {
            item: inventory.name(can),
            hand: side === 'right' ? quickbar.inRightHand : quickbar.inLeftHand,
          })
        : inventory.name(can);
    return (['pourIn', 'drawOut'] as const).map((direction): TankPourAction => {
      const [source, receiver] = direction === 'pourIn' ? [can, tank] : [tank, can];
      const plan = inventory.planLiquidTransfer(source.uid, receiver.uid);
      const refusal = pourRefusal(source.uid, receiver.uid);
      const simDuration =
        plan.ok && refusal === undefined
          ? plan.volumeMicrolitres / pourTuning(inventory, source, receiver).microlitresPerSimSecond
          : undefined;
      return {
        direction,
        label: fillText(text[direction], { item }),
        ...(simDuration === undefined
          ? {}
          : { span: craftTime(simToGameSeconds(clock, simSeconds(simDuration)), craftingText(inventory.registry)) }),
        payload: { kind: 'liquid.pour', sourceUid: source.uid, receiverUid: receiver.uid },
        refusal,
      };
    });
  });
};
