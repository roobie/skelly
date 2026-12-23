// What a tap and a hold do to an aimed vehicle part, so the hint that names them and the press that acts agree.
import type { SeatAdmission } from '@skelly/engine/session';
import { type RadialAction, radialEntries } from '@skelly/engine/sim';
import type { LiquidPourPayload, TankPourAction } from './tankPours.ts';

/**
 * The pours a hold on a fuel tank offers, one each way by the first vessel in hand the core admits, else the first.
 * Both ends are fixed here: confirming sends the transfer the choice was shown for, whatever the hands hold by then,
 * and the core refuses one that no longer holds.
 */
export const tankPourMenu = (pours: () => readonly TankPourAction[]) => {
  const all = pours();
  const shown = (['pourIn', 'drawOut'] as const).flatMap((direction) => {
    const ways = all.filter((pour) => pour.direction === direction);
    return ways.find((pour) => pour.refusal === undefined) ?? ways[0] ?? [];
  });
  return {
    entries: shown.map(({ direction, label }) => ({ id: direction, label })),
    payload: (id: string | undefined): LiquidPourPayload | undefined =>
      shown.find(({ direction }) => direction === id)?.payload,
  };
};
export type TankPourMenu = ReturnType<typeof tankPourMenu>;

/** The held actions besides opening the Work on screen: a seat that admits offers getting in, a fuel tank its pours. */
export const vehicleHeldEntries = (
  admission: SeatAdmission['kind'] | undefined,
  label: string,
  directions: Parameters<typeof radialEntries>[1],
  pours: readonly { readonly id: string; readonly label: string }[] = [],
): RadialAction[] =>
  radialEntries([...(admission === 'admitted' ? [{ id: 'get_in', label }] : []), ...pours], directions);

interface VehiclePartPresses {
  /** The verbs of a part that opens, which its tap works; undefined for any other. */
  readonly verbs: { readonly open: string; readonly close: string } | undefined;
  readonly open: boolean;
  /** What the hold offers besides opening the Work on screen. */
  readonly held: readonly RadialAction[];
}

/** The line that names the presses, and the verb of the tap on a part that opens. */
export const vehiclePartHintLine = ({
  verbs,
  open,
  held,
}: VehiclePartPresses):
  | { readonly line: 'operate' | 'operateSeat'; readonly action: string }
  | { readonly line: 'seat' | 'tank' | 'inspect' } => {
  const getsIn = held.some(({ id }) => id === 'get_in');
  if (verbs) {
    return { line: getsIn ? 'operateSeat' : 'operate', action: (open ? verbs.close : verbs.open).toLowerCase() };
  }
  if (getsIn) {
    return { line: 'seat' };
  }
  return { line: held.length > 0 ? 'tank' : 'inspect' };
};
