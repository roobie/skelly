// Finding items on the map and checking a requirement against what a seed lays out. Counts come from the stock the
// map already projects, never from a second derivation; see `docs/review-map.md`, "Finding items".

import type { Registry } from '@skelly/engine/content';
import { startKitByOwner } from '@skelly/engine/sim';
import { type Destination, whereFromStart } from './siteMapInspect.ts';
import type { SiteMapModel } from './siteMapModel.ts';

/** One thing a requirement asks for: any of its alternatives, at least `min` units in all. */
interface NeedPart {
  /** The part as written, which names it in a report. */
  text: string;
  /** Item ids, or `category:` and a content item category; the part counts the units of every one. */
  alternatives: readonly string[];
  min: number;
}

/**
 * A requirement: all of its parts or any one of them, within a distance of the start when it has one, crediting the
 * start's kit when it asks to.
 */
export interface Need {
  name: string;
  mode: 'all' | 'any';
  parts: readonly NeedPart[];
  /** Straight-line metres from the start to a destination's centre, as the map lists it; absent: no bound. */
  within: number | undefined;
  creditKit: boolean;
}

const CATEGORY_PREFIX = 'category:';
const WHOLE_NUMBER = /^\d+$/;
const NAME_PATTERN = /^[a-z0-9_]+$/;

const parsePart = (text: string): NeedPart | { refused: string } => {
  const [selector = '', min, ...rest] = text.trim().split('*');
  const wanted = min === undefined || WHOLE_NUMBER.test(min.trim()) ? Number(min?.trim() ?? 1) : 0;
  if (rest.length > 0 || wanted < 1) {
    return { refused: `"${text.trim()}" is not an item or group with a whole minimum of 1 or more, such as a*3` };
  }
  const alternatives = selector.split('|').map((alternative) => alternative.trim());
  const named = (alternative: string) => NAME_PATTERN.test(alternative.replace(CATEGORY_PREFIX, ''));
  if (!alternatives.every(named)) {
    return { refused: `"${text.trim()}" names an item or category:group with letters, digits and _ only` };
  }
  return { text: text.trim(), alternatives, min: wanted };
};

const parseParts = (text: string): NeedPart[] | { refused: string } => {
  const parts = text.split(',').map(parsePart);
  const refused = parts.find((part) => 'refused' in part);
  return refused === undefined ? (parts as NeedPart[]) : refused;
};

/**
 * Reads a requirement of the form `name;all|any;part,part;metres;kit`, where a part is `item`, `a|b` or
 * `category:food`, optionally followed by `*minimum`, and the last two fields may be left empty.
 */
export const parseNeed = (text: string): Need | { refused: string } => {
  const [name, mode, partsText, within = '', credit = '', ...rest] = text.split(';').map((field) => field.trim());
  const reason = `"${text}" is not a requirement, name;all|any;parts;metres;kit`;
  if (!name || (mode !== 'all' && mode !== 'any') || !partsText || rest.length > 0) {
    return { refused: reason };
  }
  if (credit !== '' && credit !== 'kit') {
    return { refused: `${reason}: the last field is kit or empty` };
  }
  if (within !== '' && !(WHOLE_NUMBER.test(within) && Number(within) > 0)) {
    return { refused: `${reason}: the distance is a whole number of metres` };
  }
  const parts = parseParts(partsText);
  if ('refused' in parts) {
    return parts;
  }
  return { name, mode, parts, within: within === '' ? undefined : Number(within), creditKit: credit === 'kit' };
};

/** A search for any of the items or groups written, such as `a|b` or `category:food`, as a requirement of one part. */
export const parseSearch = (text: string): Need | { refused: string } => {
  const part = parsePart(text);
  if ('refused' in part) {
    return part;
  }
  return { name: part.text, mode: 'any', parts: [part], within: undefined, creditKit: false };
};

/** The item types a part counts, or why it names nothing the content defines. */
const resolveTypes = (registry: Registry, { alternatives }: NeedPart): ReadonlySet<string> | { refused: string } => {
  const types = new Set<string>();
  for (const alternative of alternatives) {
    if (alternative.startsWith(CATEGORY_PREFIX)) {
      const category = alternative.slice(CATEGORY_PREFIX.length);
      const members = [...registry.items.values()].filter((item) => item.category === category);
      if (members.length === 0) {
        return { refused: `The loaded content has no items in the category "${category}"` };
      }
      for (const { id } of members) {
        types.add(id);
      }
    } else if (registry.items.has(alternative)) {
      types.add(alternative);
    } else {
      return { refused: `The loaded content defines no item "${alternative}"` };
    }
  }
  return types;
};

/** What one destination holds of a part: its units and how they split across the part's item types. */
export interface Hit {
  destination: Destination;
  units: number;
  items: readonly { type: string; units: number }[];
}

/** One part's outcome: what the seed lays out within reach, the kit's credit and the destinations holding it. */
interface PartResult {
  part: NeedPart;
  have: number;
  /** The units of `have` the start's kit supplies. */
  fromKit: number;
  met: boolean;
  /** Nearest to the start first. */
  hits: readonly Hit[];
}

export type NeedResult =
  | { kind: 'unavailable'; reason: string }
  | {
      kind: 'checked';
      met: boolean;
      parts: readonly PartResult[];
      /** The first part, in the order written, that is not met; absent when the requirement is met. */
      firstUnmet: PartResult | undefined;
      /** Every destination holding any part, nearest first. */
      hits: readonly Hit[];
      /**
       * Destinations in reach whose projection is incomplete: it failed, or a column the game would not publish is
       * left out of its totals. What they do publish counts, so an absence is confirmed only when this is zero.
       */
      incomplete: number;
      /** The distance bound the search was checked over; absent: the whole site. */
      within: number | undefined;
    };

const unavailable = (reason: string): NeedResult => ({ kind: 'unavailable', reason });

/**
 * Units of each item type the character's own kit rows put in the hands, pockets and slots, loaded rounds included.
 * Rows that stand in the world, ground piles and what they hold, are no one's kit.
 */
const kitUnits = (start: NonNullable<SiteMapModel['start']>): Map<string, number> => {
  const units = new Map<string, number>();
  const add = (type: string, count: number) => units.set(type, (units.get(type) ?? 0) + count);
  for (const entry of startKitByOwner(start.kit).personal) {
    add(entry.item, entry.count ?? 1);
    for (const round of [...(entry.cartridges ?? []), ...(entry.tube ?? [])]) {
      add(round, 1);
    }
    for (const chamber of entry.cylinder?.chambers ?? []) {
      if (chamber.state === 'round') {
        add(chamber.roundType, 1);
      }
    }
  }
  return units;
};

const nearestFirst = (a: Hit, b: Hit) =>
  (a.destination.fromStart?.distance ?? Number.POSITIVE_INFINITY) -
    (b.destination.fromStart?.distance ?? Number.POSITIVE_INFINITY) || a.destination.index - b.destination.index;

/** One hit per destination, with the units of every part it holds, nearest first. */
const mergedHits = (hits: readonly Hit[]): Hit[] => {
  const byDestination = new Map<number, Hit>();
  for (const { destination, items } of hits) {
    const known = byDestination.get(destination.index);
    const types = new Map((known?.items ?? []).map(({ type, units }) => [type, units]));
    for (const { type, units } of items) {
      types.set(type, units);
    }
    const merged = [...types].map(([type, units]) => ({ type, units }));
    byDestination.set(destination.index, {
      destination,
      units: merged.reduce((sum, { units }) => sum + units, 0),
      items: merged,
    });
  }
  return [...byDestination.values()].sort(nearestFirst);
};

/**
 * Checks a requirement against the stock the map projects for the seed. Quantities add up over every destination
 * within the distance, because a kit is gathered along a trip and not found in one building. A destination counts
 * the stock the game publishes, column by column; one with a failed projection or an unpublished column is also
 * counted as incomplete, so an absence is confirmed only when none is. A site that cannot say what its destinations
 * hold is unavailable instead of empty, and a start is needed only to measure a distance from or to credit its kit.
 */
export const checkNeed = (
  model: Pick<SiteMapModel, 'content' | 'stock' | 'start'>,
  list: readonly Destination[],
  need: Need,
): NeedResult => {
  const { stock } = model;
  if (stock.kind === 'unavailable') {
    return unavailable(stock.reason);
  }
  const resolved = need.parts.map((part) => resolveTypes(model.content.registry, part));
  const refused = resolved.find((types) => 'refused' in types);
  if (refused !== undefined) {
    return unavailable(refused.refused);
  }
  if (need.within !== undefined && list.some(({ fromStart }) => fromStart === undefined)) {
    return unavailable('This site has no start to measure a distance from.');
  }
  if (need.creditKit && model.start === undefined) {
    return unavailable('This site has no start whose kit could be credited.');
  }
  const reach = list.filter(({ fromStart }) => need.within === undefined || fromStart!.distance <= need.within);
  const held = reach.map((destination) => ({ destination, building: stock.of(destination.index) }));
  const incomplete = held.filter(
    ({ building }) => building.error !== undefined || building.points.some(({ published }) => !published),
  );
  const kit = need.creditKit && model.start ? kitUnits(model.start) : new Map<string, number>();
  const parts = need.parts.map((part, index): PartResult => {
    const types = resolved[index] as ReadonlySet<string>;
    const hits = held
      .map(({ destination, building }): Hit => {
        const items = building.totals.stocked
          .filter(({ type }) => types.has(type))
          .map(({ type, fixed, rolled }) => ({ type, units: fixed + rolled }));
        return { destination, units: items.reduce((sum, { units }) => sum + units, 0), items };
      })
      .filter(({ units }) => units > 0)
      .sort(nearestFirst);
    const fromKit = [...types].reduce((sum, type) => sum + (kit.get(type) ?? 0), 0);
    const have = fromKit + hits.reduce((sum, { units }) => sum + units, 0);
    return { part, have, fromKit, met: have >= part.min, hits };
  });
  const met = need.mode === 'all' ? parts.every((part) => part.met) : parts.some((part) => part.met);
  return {
    kind: 'checked',
    met,
    parts,
    firstUnmet: met ? undefined : parts.find((part) => !part.met),
    hits: mergedHits(parts.flatMap((part) => part.hits)),
    incomplete: incomplete.length,
    within: need.within,
  };
};

/** What the panel says of a result: a verdict, then a line per part, then a note on what the count leaves out. */
export const resultLines = (result: NeedResult): { met: boolean | undefined; lines: string[] } => {
  if (result.kind === 'unavailable') {
    return { met: undefined, lines: [`Unavailable: ${result.reason}`] };
  }
  const { firstUnmet, incomplete } = result;
  const verdict = firstUnmet
    ? `Not met · first unmet part ${firstUnmet.part.text}: ${firstUnmet.have} of ${firstUnmet.part.min}`
    : 'Met';
  return {
    met: result.met,
    lines: [
      verdict,
      ...result.parts.map(
        ({ part, have, fromKit }) =>
          `${part.text} · ${have} of ${part.min}${fromKit > 0 ? ` · ${fromKit} from the start's kit` : ''}`,
      ),
      ...(incomplete > 0
        ? [
            `${incomplete} destination${incomplete === 1 ? '' : 's'} could not be projected in full; only the stock the game would publish is counted.`,
          ]
        : []),
    ],
  };
};

/**
 * Whether a search that found nothing proves absence, over what reach, and how many destinations could not be read in
 * full; undefined when it found something. `absenceLine` words exactly these facts.
 *
 * @internal Exported for tests.
 */
export const absence = ({ hits, incomplete, within }: Extract<NeedResult, { kind: 'checked' }>) =>
  hits.length > 0 ? undefined : { confirmed: incomplete === 0, within, incomplete };

/** What to say when no destination holds the search: a confirmed absence, or an unconfirmed one. */
export const absenceLine = (result: Extract<NeedResult, { kind: 'checked' }>): string | undefined => {
  const facts = absence(result);
  if (facts === undefined) {
    return undefined;
  }
  const reach = facts.within === undefined ? '' : ` within ${facts.within} m`;
  return facts.confirmed
    ? `No destination${reach} holds it.`
    : `No readable destination${reach} holds it; ${facts.incomplete} could not be read in full.`;
};

/** One found destination's row: its rank from the start, what stands there and what it holds of the search. */
export const hitLine = ({ destination, items }: Hit, rank: number): string =>
  [
    `${rank + 1}`,
    destination.template,
    ...(destination.fromStart ? [whereFromStart(destination.fromStart)] : []),
    items.map(({ type, units }) => `${type} ×${units}`).join(', '),
  ].join(' · ');
