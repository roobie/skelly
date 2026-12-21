// What a tap and a hold do to an aimed vehicle part, so the hint that names them and the press that acts agree.
import type { SeatAdmission } from '@skelly/engine/session';
import { type RadialAction, radialEntries } from '@skelly/engine/sim';

/** The held actions besides inspecting: a driver's seat that admits offers getting in. */
export const vehicleHeldEntries = (
  admission: SeatAdmission['kind'],
  label: string,
  directions: Parameters<typeof radialEntries>[1],
): RadialAction[] => (admission === 'admitted' ? radialEntries([{ id: 'get_in', label }], directions) : []);

interface VehiclePartPresses {
  /** The verbs of a part that opens, which its tap works; undefined for any other. */
  readonly verbs: { readonly open: string; readonly close: string } | undefined;
  readonly open: boolean;
  /** What the hold offers besides inspecting. */
  readonly held: readonly RadialAction[];
}

/** The line that names the presses, and the verb of the tap on a part that opens. */
export const vehiclePartHintLine = ({
  verbs,
  open,
  held,
}: VehiclePartPresses):
  | { readonly line: 'operate' | 'operateSeat'; readonly action: string }
  | { readonly line: 'seat' | 'inspect' } => {
  const getsIn = held.length > 0;
  if (verbs) {
    return { line: getsIn ? 'operateSeat' : 'operate', action: (open ? verbs.close : verbs.open).toLowerCase() };
  }
  return { line: getsIn ? 'seat' : 'inspect' };
};
