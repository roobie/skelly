import { check, type InferOutput, integer, maxValue, minValue, number, partial, pipe, strictObject } from 'valibot';
import { BODY_REGIONS } from './body.ts';
import { Positive } from './schema/primitives.ts';

/**
 * Every action a radial menu may show, by menu. Each id needs an authored direction, so a new action cannot land on
 * a position chosen at run time and move the others.
 */
export const ACTION_MENU_ACTIONS = {
  furniture: ['push', 'drag', 'lift', 'lift_bar', 'repair', 'continue', 'take_apart', 'board_up', 'fire'],
  cell: ['cut', 'repair', 'take_apart', 'fell', 'dig'],
  /** What a hold offers on an actor that cannot resist; a tap searches it. */
  body: ['finish-off', 'dismember'],
  /** A vehicle part's held actions: a seat's is getting in, and stowed kit's lead with taking it. */
  vehicle: ['take', 'get_in', 'operate', 'work', 'inventory'],
  /** A filler cap's held action: its own ring, so it takes no place on a part's ring. */
  filler: ['drawOut'],
  /** What a hold offers on an item in the world with more than wielding to it, such as pulling a placed charge's pin; a tap pockets it. */
  item: ['wield', 'pull-pin'],
  /** A plug's one held action: the part's own ring, so it takes no place on the piece's ring. */
  plug: ['unplug'],
  held: ['own', 'sharpen', 'open-can', 'magazine:strip', 'consumable:unload', 'continue-work', 'treat', 'place'],
  /** The emote ring's modes, each opening a child ring of the emotes content places under it. */
  emote: ['gun'],
} as const;

export type ActionMenuSource = keyof typeof ACTION_MENU_ACTIONS;
export type EmoteMode = (typeof ACTION_MENU_ACTIONS.emote)[number];

/** Each emote needs code that performs it; which mode's ring it sits on, if any, is content. */
export const EMOTES = ['press-check', 'shut-cover'] as const;
export type Emote = (typeof EMOTES)[number];

/** Degrees clockwise from straight up. */
const Direction = pipe(
  number(),
  minValue(0, 'must be 0 or more'),
  check((degrees) => degrees < 360, 'must be less than 360 degrees'),
);

const directionsFor = (ids: readonly string[]) =>
  strictObject(Object.fromEntries(ids.map((id) => [id, Direction])) as Record<string, typeof Direction>);

export const ActionMenuTuningSchema = strictObject({
  radiusPixels: Positive,
  deadZonePixels: Positive,
  selectionHalfAngleDegrees: pipe(Positive, maxValue(90, 'must be 90 or less')),
  pullIndicatorPixels: Positive,
  strokePixels: Positive,
  selectedLabelScale: Positive,
  labelPaddingRem: Positive,
  entryCap: pipe(number(), integer('must be a whole number'), minValue(1, 'must be 1 or more')),
  directions: strictObject({
    furniture: directionsFor(ACTION_MENU_ACTIONS.furniture),
    cell: directionsFor(ACTION_MENU_ACTIONS.cell),
    body: directionsFor(ACTION_MENU_ACTIONS.body),
    vehicle: directionsFor(ACTION_MENU_ACTIONS.vehicle),
    filler: directionsFor(ACTION_MENU_ACTIONS.filler),
    item: directionsFor(ACTION_MENU_ACTIONS.item),
    plug: directionsFor(ACTION_MENU_ACTIONS.plug),
    held: directionsFor(ACTION_MENU_ACTIONS.held),
    /** The emote ring's modes: one left out is never offered. */
    emote: partial(directionsFor(ACTION_MENU_ACTIONS.emote)),
    /** The child ring of the emote ring's `gun` mode: an emote placed here sits under it, so a pack can drop or move one. */
    gun: partial(directionsFor(EMOTES)),
    /** The child ring of the held menu's `treat` entry, one wound per body region. */
    treat: directionsFor(BODY_REGIONS),
  }),
});

export type ActionMenuTuning = InferOutput<typeof ActionMenuTuningSchema>;

const angularGapDegrees = (a: number, b: number): number => {
  const gap = Math.abs(a - b) % 360;
  return Math.min(gap, 360 - gap);
};

/** Entries no one target ever offers together, so they may take one place: a door is never a heat source. */
const NEVER_TOGETHER: Readonly<Partial<Record<string, readonly (readonly [string, string])[]>>> = {
  furniture: [['lift_bar', 'fire']],
};

/**
 * Two directions closer than two half-angles would share pointer positions, so one entry could never be picked
 * there; more directions than the cap would not fit on one ring. A dead zone reaching the entry radius would leave
 * every entry unreachable, so no pull could ever choose.
 */
export const actionMenuIssues = (tuning: ActionMenuTuning, path: string): [string, string][] => {
  const out: [string, string][] = [];
  if (tuning.deadZonePixels >= tuning.radiusPixels) {
    out.push([`${path}.deadZonePixels`, `must be less than radiusPixels ${tuning.radiusPixels}`]);
  }
  for (const [menu, directions] of Object.entries(tuning.directions)) {
    const entries = Object.entries<number | undefined>(directions).filter(
      (entry): entry is [string, number] => entry[1] !== undefined,
    );
    const shared = NEVER_TOGETHER[menu] ?? [];
    const exclusive = (a: string, b: string): boolean =>
      shared.some(([first, second]) => (a === first && b === second) || (a === second && b === first));
    entries.forEach(([action, degrees], index) => {
      const crowded = entries
        .slice(0, index)
        .find(
          ([name, other]) =>
            !exclusive(name, action) && angularGapDegrees(degrees, other) < 2 * tuning.selectionHalfAngleDegrees,
        );
      if (crowded) {
        out.push([
          `${path}.directions.${menu}.${action}`,
          `is closer to "${crowded[0]}" than two selection half-angles`,
        ]);
      }
    });
    const together = entries.length - shared.filter((pair) => pair.every((id) => directions[id] !== undefined)).length;
    if (together > tuning.entryCap) {
      out.push([`${path}.directions.${menu}`, `has more directions than entryCap ${tuning.entryCap}`]);
    }
  }
  return out;
};
