// What a tap and a hold do to an aimed vehicle part, so the hint that names them and the press that acts agree.
import type { SeatAdmission } from '@skelly/engine/session';
import { type RadialAction, radialEntries } from '@skelly/engine/sim';
import { fillText } from '@skelly/engine/text';
import type { LiquidPourPayload, TankDraw } from './tankPours.ts';

/** How a ring words and places a choice the core may refuse. */
export interface RefusableRing {
  /** The line with `{action}` and `{reason}` that a refused choice reads. */
  readonly blocked: string;
  readonly directions: Parameters<typeof radialEntries>[1];
}

/** A ring's entry for one choice, greyed out with the reason when it is refused. */
export const refusableEntries = (
  { id, label, refusal }: { readonly id: string; readonly label: string; readonly refusal: string | undefined },
  { blocked, directions }: RefusableRing,
): RadialAction[] => {
  const refused = refusal !== undefined;
  const entries = radialEntries(
    [{ id, label: refused ? fillText(blocked, { action: label, reason: refusal }) : label }],
    directions,
  );
  return refused ? entries.map((entry) => ({ ...entry, unavailable: true as const })) : entries;
};

/**
 * The draw a hold at a filler cap offers, into the first vessel in hand the core admits, else the first. Both ends are
 * fixed here: confirming sends the transfer the choice was shown for, whatever the hands hold by then, and the core
 * refuses one that no longer holds.
 */
export const tankDrawMenu = (draws: () => readonly TankDraw[], ring: RefusableRing) => {
  const all = draws();
  const shown = all.find((draw) => draw.refusal === undefined) ?? all[0];
  return {
    entries: shown ? refusableEntries({ id: 'drawOut', label: shown.label, refusal: shown.refusal }, ring) : [],
    payload: (id: string | undefined): LiquidPourPayload | undefined => (id === 'drawOut' ? shown?.payload : undefined),
  };
};
export type TankDrawMenu = ReturnType<typeof tankDrawMenu>;

/** A seat's held action instead of opening the Work on screen: getting into one with a way in, refused or not. */
export const vehicleHeldEntries = (
  admission: SeatAdmission['kind'] | undefined,
  label: string,
  directions: Parameters<typeof radialEntries>[1],
): RadialAction[] =>
  radialEntries(admission === undefined || admission === 'noWayIn' ? [] : [{ id: 'get_in', label }], directions);

interface VehiclePartPresses {
  /** The presses are on stowed kit, whose own uses are none of the part's. */
  readonly stowed: boolean;
  /** The verbs of a part that opens, which its tap works; undefined for any other. */
  readonly verbs: { readonly open: string; readonly close: string } | undefined;
  readonly open: boolean;
  /** What the hold offers besides opening the Work on screen. */
  readonly held: readonly RadialAction[];
}

/** The line that names the presses, and the verb of the tap on a part that opens. */
export const vehiclePartHintLine = ({
  stowed,
  verbs,
  open,
  held,
}: VehiclePartPresses):
  | { readonly line: 'operate' | 'operateSeat'; readonly action: string }
  | { readonly line: 'stowed' | 'seat' | 'tank' | 'work' } => {
  if (stowed) {
    return { line: 'stowed' };
  }
  const getsIn = held.some(({ id }) => id === 'get_in');
  if (verbs) {
    return { line: getsIn ? 'operateSeat' : 'operate', action: (open ? verbs.close : verbs.open).toLowerCase() };
  }
  if (getsIn) {
    return { line: 'seat' };
  }
  return { line: held.length > 0 ? 'tank' : 'work' };
};

/** A part that shuts a doorway, as its record says it stands. */
interface DoorwayLeaf {
  readonly closure: string;
  readonly open: boolean;
  readonly verbs: { readonly open: string; readonly close: string };
}

/**
 * The line that names the presses on a doorway of the player's own seat, with the part the tap works next and its verb.
 * While a leaf is on the move no press is taken, so no press is named.
 */
export const doorwayHintLine = ({
  moving,
  leaves,
}: {
  readonly moving: boolean;
  readonly leaves: readonly DoorwayLeaf[];
}):
  | { readonly line: 'doorMoving' }
  | { readonly line: 'doorwayBare' }
  | { readonly line: 'doorwayOpen' | 'doorwayShut'; readonly action: string; readonly closure: string } => {
  if (moving) {
    return { line: 'doorMoving' };
  }
  const next = leaves.find((leaf) => !leaf.open) ?? leaves[0];
  if (!next) {
    return { line: 'doorwayBare' };
  }
  const { closure, open, verbs } = next;
  return {
    line: open ? 'doorwayOpen' : 'doorwayShut',
    action: (open ? verbs.close : verbs.open).toLowerCase(),
    closure,
  };
};

/** What a press of the use key on a vehicle part does. */
export type VehiclePress = 'confirm' | 'inventory' | 'operate' | 'menu' | 'work';

/** Which of a part's uses a press takes: the first that applies, the Work on screen at the part when none does. */
export const vehiclePress = ({
  menuOpen,
  stowed,
  mode,
  opens,
  held,
}: {
  /** The vehicle's action menu is open. */
  readonly menuOpen: boolean;
  /** The press is on stowed kit, which the inventory lists under what holds it. */
  readonly stowed: boolean;
  /** A tap pockets and a hold wields. */
  readonly mode: 'pocket' | 'wield';
  /** The part opens and shuts. */
  readonly opens: boolean;
  /** The part has held actions to offer, such as getting into a seat or drawing from a tank. */
  readonly held: boolean;
}): VehiclePress => {
  if (menuOpen) {
    return 'confirm';
  }
  if (stowed) {
    return 'inventory';
  }
  if (mode === 'pocket' && opens) {
    return 'operate';
  }
  return mode === 'wield' && held ? 'menu' : 'work';
};
