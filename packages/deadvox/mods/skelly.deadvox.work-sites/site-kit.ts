// A work site drawn as a ground plan per storey and raised to a flat-roofed building with its yard: `site` turns each
// storey's plan into a shell piece and each flight into a stair piece, the top storey's roofed cells into a roof piece,
// each thing taller than its storey into a piece of its own, and gives each outside door a doorway slot and each window
// bay a window slot. Why a plan and not a piece per room: `packages/deadvox/docs/building-pathway.md`, "Worked example:
// work sites".
//
// A site lists its storeys from the bottom up, `cellars` of them below the ground storey (none when left out). Every
// storey's plan has the same width and depth; the lowest stands on a footing, and each one above stands on a slab
// course over the storey below. A storey gives its plan, its clear `height` (5 when left out), its rooms' standing
// points, optionally a legend of its own, `stair: { climb: 'n' | 's' | 'e' | 'w' }` when a flight rises from it, and
// optionally a loot `tier` of its own, the site's when left out. Each storey is an assembly that hands its tier range
// to its pieces, built by `tools/content/lib/storey-loot.ts`; a storey's tier never falls with depth.
// A site names the `styles` it is built in. With one, the site is one assembly in it; with more, its pieces are built
// as `<id>_build` in the first, and the assembly `<id>` wraps that build in any of them, each as likely.
// A site may hang a `sign` (`signs.ts`, `SignSpec`) on its front wall over the door, which the kit adds as furniture
// of the site's own and a piece of its ground storey.
//
// Plan marks. Row 0 is the front. A mark outside this list is looked up in the storey's legend, then the site's.
//   ','  open ground left to the terrain         ':'  a reserved way across the yard
//   '#'  wall, footing to roof                   '.'  floor a fitting could stand on
//   '_'  reserved way indoors                    'o'  an open doorway through a wall
//   ';'  a reserved way on a poured slab         '+'  poured slab under the open sky
//   's'  on a storey with a stair, its flight: a rectangle `height + 1` long along the climb and at least two wide,
//        rising one block a row to the storey above. The flight's foot, the rows before it that a standing body's
//        width spans, is a reserved way, and so is the landing over its top row on the storey above. The storey is a
//        body's height higher than the tread a body stands on while its back is still over the foot, so its head clears
//        the floor over it. On the storey above, 's' over the flight is
//        its well: no slab, reserved air for a climbing head. A flight never stands over the flight below. The well and
//        the landing are a stair head: roofed, and walled round where they meet the open, so no roof hangs over a deck.
//        The well's sides are walled, glazed or railed, but where the drop to the tread below is a single step.
//   '*'  above the ground storey, the roof of the storey below, open above: its slab and felt, and air over them
//   '|'  above the ground storey, a double-height room: no slab, so the room below rises through this storey. Its
//        edge is walls, window bays or blocks, such as a rail, so no floor of this storey stops at the drop.
// A legend entry is one of the `LegendEntry` types below. A thing or a block stands in the open, under no roof, when it
// adds `yard: true`: in the yard on the ground storey, and on the roof of the storey below above it. On the ground
// storey it stands on a poured slab when it adds `pad: true`. A thing set in a wall's line, such as a roller door, adds
// `wall: true` so the wall closes over it on a steel lintel, since an opening that wide is more than blockwork spans.
// A thing taller than its storey, such as a scaffold, is a piece of its own standing from the storey's floor through
// the courses above, so it rises past the storey only where nothing is built over it: in the open or a '|'
// double-height room. Under a slab, a deck or the roof it is refused.
//
// A cell is roofed when it is not ground, a way, '*' or in the open. Storeys stack without overhangs: above the ground
// storey a storey roofs only cells the storey below roofs, and every cell the storey below roofs is roofed again, '*' or
// in the open. The ground storey stands on the terrain where no cellar is under it. Ways and slabs under the open sky
// are the ground storey's, and a cellar has no doors, no window bays and nothing in the open. A thing set in a wall's
// line is no taller than its storey, so it never reaches the slab of the storey above, whose legend may lack its mark.

import type {
  Face,
  LootContext,
  MapAssembly,
  MapPiece,
  MapStyle,
  PaletteEntry,
  PaletteThing,
  PieceBase,
  Slot,
  Tier,
  Vec3,
} from '../../../../tools/content/lib/map-types.ts';
import { context as storeyLoot } from '../../../../tools/content/lib/storey-loot.ts';
import type { WindowBays, WindowKind } from '../../../../tools/content/lib/window-slots.ts';
import { windowSlots } from '../../../../tools/content/lib/window-slots.ts';
import standingBody from '../../../engine/src/core/standing-body.json' with { type: 'json' };
import { type SignSpec, signFurniture } from './signs.ts';

type Point = [number, number];

type BuiltinKind = 'ground' | 'way' | 'wall' | 'floor' | 'aisle' | 'gap' | 'stair' | 'deck' | 'void';
interface BuiltinEntry {
  kind: BuiltinKind;
  pad?: boolean;
}
// An outside door, two cells along its wall.
export interface DoorEntry {
  door: string;
  face: Face;
  with?: Partial<PaletteThing>;
  kept?: number;
}
// A window bay, as wide as its window.
export interface WindowEntry {
  window: WindowKind;
  face: Face;
  sill?: number;
}
interface Placement {
  tall: number;
  yard?: boolean;
  pad?: boolean;
  wall?: boolean;
}
// Furniture or a spawn marker, drawn over its whole footprint.
export interface ThingEntry extends Placement {
  thing: PaletteThing;
}
// A column, a fence, a rail or a low wall.
export interface BlockEntry extends Placement {
  block: string;
  role: string;
}
export type LegendEntry = BuiltinEntry | DoorEntry | WindowEntry | ThingEntry | BlockEntry;
type Legend = Record<string, LegendEntry>;

interface StoreySpec {
  id: string;
  plan: string[];
  height?: number;
  rooms?: Record<string, Point>;
  legend?: Legend;
  stair?: { climb: Face };
  tier?: Tier;
}

export interface SiteSpec {
  id: string;
  brief: string;
  usage: string[];
  tier: Tier;
  styles: string[];
  cellars?: number;
  storeys: StoreySpec[];
  legend?: Legend;
  entrance: Point;
  sign?: SignSpec;
}

export interface Site {
  styles: string[];
  // The site's own furniture: its sign.
  furniture: ReturnType<typeof signFurniture>[];
  // The assembly a layout or a pool places.
  assembly: MapAssembly;
  mapPieces: MapPiece[];
  // Every assembly the site adds.
  mapAssemblies: MapAssembly[];
}

type EntryKind = BuiltinKind | 'door' | 'window' | 'thing' | 'block';
// A cell's kind on its storey: a stair mark is a flight or, over the flight below, its well.
type CellKind = Exclude<EntryKind, 'stair'> | 'flight' | 'well';

function check(ok: boolean, message: string): void {
  if (!ok) {
    throw new Error(message);
  }
}
// An entry the kit's own checks put in range: a storey's index, a cell of its plan or a mark of its legend.
function get<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) {
    throw new Error(`no entry ${index}`);
  }
  return value;
}
const entryOf = (legend: Legend, mark: string): LegendEntry => {
  const entry = legend[mark];
  if (entry === undefined) {
    throw new Error(`no legend entry "${mark}"`);
  }
  return entry;
};
const pointOf = (rooms: Record<string, Point>, name: string): Point => {
  const point = rooms[name];
  if (point === undefined) {
    throw new Error(`no room "${name}"`);
  }
  return point;
};
const cell = <T>(grid: readonly (readonly (readonly T[])[])[], i: number, x: number, z: number): T =>
  get(get(get(grid, i), z), x);

const windowSizes: Record<WindowKind, [number, number]> = { casement: [3, 3], hinged: [4, 5] };
const doorTall = 4;
const deckRise = 1;
// The standing body validate walks, `packages/engine/src/core/stairFlight.ts`, `STAIR_BODY_HEIGHT`: the cells it spans
// each side of the point it stands on, the courses it fills and the rows of a flight's foot its width spans.
const reach = Math.ceil(standingBody.halfWidth);
const courses = Math.ceil(standingBody.height);
const footRows = Math.ceil(2 * standingBody.halfWidth);
check(doorTall >= courses, 'a door is lower than a standing body');
const across = (face: string): boolean => face === 'e' || face === 'w';
const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, n) => from + n);
const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
const sortedSet = (values: number[]): number[] => [...new Set(values)].sort((a, b) => a - b);
const cellKey = (x: number, z: number): string => `${x},${z}`;

const builtin: Legend = {
  ',': { kind: 'ground' },
  ':': { kind: 'way' },
  ';': { kind: 'way', pad: true },
  '+': { kind: 'ground', pad: true },
  '#': { kind: 'wall' },
  '.': { kind: 'floor' },
  _: { kind: 'aisle' },
  o: { kind: 'gap' },
  s: { kind: 'stair' },
  '*': { kind: 'deck' },
  '|': { kind: 'void' },
};
const kindOf = (entry: LegendEntry): EntryKind => {
  if ('kind' in entry) {
    return entry.kind;
  }
  if ('door' in entry) {
    return 'door';
  }
  if ('window' in entry) {
    return 'window';
  }
  return 'thing' in entry ? 'thing' : 'block';
};
const isThing = (entry: LegendEntry): entry is ThingEntry => kindOf(entry) === 'thing';
const isDoor = (entry: LegendEntry): entry is DoorEntry => kindOf(entry) === 'door';
const isWindow = (entry: LegendEntry): entry is WindowEntry => kindOf(entry) === 'window';
const flag = (entry: LegendEntry, name: 'yard' | 'pad' | 'wall'): boolean =>
  (entry as Partial<Placement>)[name] ?? false;
const tallOf = (entry: LegendEntry): number => {
  if (!('tall' in entry)) {
    throw new Error('Field does not exist: tall');
  }
  return entry.tall;
};
const open = (entry: LegendEntry): boolean => flag(entry, 'yard');
const roofed = (entry: LegendEntry): boolean => !(['ground', 'way', 'deck'].includes(kindOf(entry)) || open(entry));
// A way or a poured slab under the open sky: the yard's ground.
const yardGround = (entry: LegendEntry): boolean =>
  kindOf(entry) === 'way' || (kindOf(entry) === 'ground' && flag(entry, 'pad'));

// One plan cell as a course of its storey reads it: its mark and legend entry, its kind on its storey, telling a
// flight from a well, and whether it is roofed.
interface PlanCell {
  mark: string;
  entry: LegendEntry;
  kind: CellKind;
  covered: boolean;
  deckGap: boolean;
}

// The mark an unroofed cell shows on course `y`, where `h` is the room's clear height.
function openMarkAt({ mark, entry, kind }: PlanCell, y: number, h: number): string {
  if (y === 0) {
    return flag(entry, 'pad') ? '=' : ',';
  }
  if (kind === 'way') {
    return y <= courses ? '_' : ',';
  }
  if (kind === 'ground') {
    return ',';
  }
  if (kind === 'deck') {
    if (y <= deckRise) {
      return '~';
    }
    return y <= h ? '.' : ',';
  }
  return y <= tallOf(entry) ? mark : ',';
}

// The mark a roofed cell in a wall's line shows on course `y`: a wall, a door, a doorway, a window bay or a thing set
// in the wall. Null for a cell in a room.
function wallMarkAt({ mark, entry, kind, deckGap }: PlanCell, y: number): string | null {
  if (kind === 'wall') {
    return '#';
  }
  if (kind === 'door') {
    return y <= doorTall ? '-' : '#';
  }
  if (kind === 'gap') {
    return y <= (deckGap ? courses + deckRise : doorTall) ? '_' : '#';
  }
  return insetMarkAt(mark, entry, y);
}

// The mark a window bay or a thing set in a wall's line shows on course `y`, or null for any other entry.
function insetMarkAt(mark: string, entry: LegendEntry, y: number): string | null {
  if (isWindow(entry)) {
    const sill = entry.sill ?? 2;
    return y >= sill && y < sill + windowSizes[entry.window][1] ? '-' : '#';
  }
  if (flag(entry, 'wall')) {
    const tall = tallOf(entry);
    if (y <= tall) {
      return mark;
    }
    return y === tall + 1 ? '%' : '#';
  }
  return null;
}

// The mark a roofed cell in a room shows on course `y`: over the room the roof slab at `h + 1` and its felt above.
function roomMarkAt({ mark, entry, kind }: PlanCell, y: number, h: number): string {
  if (!(y >= 1 && y <= h)) {
    return y === h + 1 ? '^' : '~';
  }
  if (kind === 'aisle' || kind === 'well') {
    return y <= courses ? '_' : '.';
  }
  if (kind === 'floor' || kind === 'void') {
    return '.';
  }
  if (kind === 'flight') {
    return '-';
  }
  return y <= tallOf(entry) ? mark : '.';
}

// The mark one plan cell shows on course `y` of its storey, where `h` is the room's clear height: the footing at 0,
// the room from 1 to `h`, and over the top storey the roof slab at `h + 1` and its felt at `h + 2`.
function markAt(planCell: PlanCell, y: number, h: number): string {
  if (!planCell.covered) {
    return openMarkAt(planCell, y, h);
  }
  if (y === 0) {
    return '=';
  }
  if (y === h + 2) {
    return '~';
  }
  return wallMarkAt(planCell, y) ?? roomMarkAt(planCell, y, h);
}

const claim = (mark: string, spawns: Set<string>): string => {
  if (mark === '_') {
    return 'R';
  }
  if (mark === ',' || mark === '-') {
    return '.';
  }
  return mark === '.' || spawns.has(mark) ? 'A' : 'S';
};

// One look: the blocks a site's walls, footing, roof slab and roofing are built of.
export const style = (id: string, walls: string, roofing = 'bitumen_felt'): MapStyle => ({
  id,
  bindings: {
    opening: { role: 'opening', block: 'air' },
    walls: { role: 'shell', block: walls },
    footing: { role: 'support', block: 'concrete' },
    roof_deck: { role: 'interior_floor', block: 'slab_deck' },
    roofing: { role: 'roof', block: roofing },
    columns: { role: 'support', block: 'concrete' },
    lintel: { role: 'support', block: 'steel_joist' },
    fence: { role: 'trim', block: 'chain_link' },
    sandbags: { role: 'trim', block: 'sandbag' },
  },
});

interface Flight {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  size: Vec3;
  cells: number;
  climb: Face | '';
  long: number;
  wide: number;
  // The row along the climb, 0 at the foot; null when the flight climbs no way.
  row: (x: number, z: number) => number | null;
  foot: Point[];
  landing: Point[];
}

interface Bounds {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

// The row along a flight's climb of a cell, 0 at the foot; null when the flight climbs no way.
const climbRow =
  (climb: Face | '', { x0, x1, z0, z1 }: Bounds) =>
  (x: number, z: number): number | null => {
    switch (climb) {
      case 'n':
        return z1 - z;
      case 's':
        return z - z0;
      case 'e':
        return x - x0;
      case 'w':
        return x1 - x;
      default:
        return null;
    }
  };

// A flight's foot: the rows before its first tread that a standing body's width spans, as wide as the flight.
function footOf(climb: Face | '', { x0, x1, z0, z1 }: Bounds, row: (x: number, z: number) => number | null): Point[] {
  const beside = (x: number, z: number): boolean => (across(climb) ? z >= z0 && z <= z1 : x >= x0 && x <= x1);
  return range(x0 - footRows, x1 + footRows).flatMap((x) =>
    range(z0 - footRows, z1 + footRows)
      .filter((z) => {
        const r = row(x, z);
        return r !== null && r >= -footRows && r <= -1 && beside(x, z);
      })
      .map((z): Point => [x, z]),
  );
}

interface Tall {
  storey: number;
  index: number;
  entry: ThingEntry;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  cells: number;
  // The highest course it fills, counted as the site's are.
  top: number;
  size: Vec3;
  covers: (x: number, z: number) => boolean;
}

interface Bay<E> {
  x: number;
  z: number;
  mark: string;
  entry: E;
}

export function site(spec: SiteSpec): Site {
  const { storeys } = spec;
  const count = storeys.length;
  const ground = spec.cellars ?? 0;
  const top = count - 1;
  const levels = range(0, top);
  const width = get(get(storeys, 0).plan, 0).length;
  const depth = get(storeys, 0).plan.length;
  const heights = storeys.map((storey) => storey.height ?? 5);
  // Each storey stands one slab course above the room of the storey below.
  const floors = levels.map((i) => 1 + sum(range(0, i - 1).map((j) => get(heights, j) + 1)));
  const ownLegends = [spec.legend ?? {}, ...storeys.map((storey) => storey.legend ?? {})];
  const legends = levels.map((i): Legend => ({ ...builtin, ...ownLegends[0], ...ownLegends[i + 1] }));
  // `lowerTiers` makes the assembly hand its tier range to its pieces, so the site keeps its tier wherever it stands.
  const context: LootContext = { usage: spec.usage, tier: spec.tier, lowerTiers: true };
  const storeyContexts = storeys.map((storey) => storeyLoot(context, storey.tier ?? spec.tier));
  check(
    spec.styles.length > 0 && new Set(spec.styles).size === spec.styles.length,
    `site "${spec.id}": its styles are one or more, each once`,
  );
  // The pieces are built in the first style; a wrapper builds the whole site in any of them.
  const base: PieceBase = { style: get(spec.styles, 0), lootContext: context };
  const inside = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < width && z < depth;
  const at = (i: number, x: number, z: number): string => {
    if (!inside(x, z)) {
      return ',';
    }
    const mark = get(get(storeys, i).plan, z)[x];
    if (mark === undefined) {
      throw new Error(`site "${spec.id}": no plan cell ${x}, ${z}`);
    }
    return mark;
  };
  const entryAt = (i: number, x: number, z: number): LegendEntry => entryOf(get(legends, i), at(i, x, z));
  const xs = range(0, width - 1);
  const zs = range(0, depth - 1);
  const cells: Point[] = zs.flatMap((z) => xs.map((x): Point => [x, z]));
  // A storey's name in the ids of its pieces and slots: none for the ground storey, so a one-storey site reads plain.
  const tag = (i: number): string => (i === ground ? '' : `_${get(storeys, i).id}`);
  check(ground >= 0 && ground < count, `site "${spec.id}": its cellars leave no ground storey`);
  check(new Set(storeys.map((storey) => storey.id)).size === count, `site "${spec.id}": storey ids repeat`);
  check(
    storeys.every((storey) => storey.plan.length === depth && storey.plan.every((row) => row.length === width)),
    `site "${spec.id}": every storey plan needs the same width and depth in every row`,
  );
  check(
    levels.every((i) =>
      get(storeys, i).plan.every((row) => [...row].every((mark) => Object.hasOwn(get(legends, i), mark))),
    ),
    `site "${spec.id}": a plan mark has no legend entry`,
  );
  check(
    ownLegends.every((legend) =>
      Object.keys(legend).every((mark) => !(['-', '=', '%', '^', '~'].includes(mark) || Object.hasOwn(builtin, mark))),
    ),
    `site "${spec.id}": a legend mark is a plan mark of the kit or one it draws with`,
  );
  // Each cell's kind on its storey, read once: an 's' over the flight below is a well, any other 's' a flight.
  const kinds: CellKind[][][] = [];
  for (const i of levels) {
    kinds.push(
      zs.map((z) =>
        xs.map((x): CellKind => {
          const kind = kindOf(entryAt(i, x, z));
          if (kind !== 'stair') {
            return kind;
          }
          return i > 0 && cell(kinds, i - 1, x, z) === 'flight' ? 'well' : 'flight';
        }),
      ),
    );
  }
  const kindAt = (i: number, x: number, z: number): CellKind => (inside(x, z) ? cell(kinds, i, x, z) : 'ground');
  const covered = levels.map((i) => zs.map((z) => xs.map((x) => roofed(entryAt(i, x, z)))));
  const roofedStorey = levels.map((i) => cells.some(([x, z]) => cell(covered, i, x, z)));
  const coveredAt = (i: number, x: number, z: number): boolean => inside(x, z) && cell(covered, i, x, z);
  const where = (test: (i: number, x: number, z: number) => boolean): string[] =>
    levels.filter((i) => cells.some(([x, z]) => test(i, x, z))).map((i) => get(storeys, i).id);
  const slabbed = where((i, x, z) => i !== ground && yardGround(entryAt(i, x, z)));
  check(
    slabbed.length === 0,
    `site "${spec.id}": storey ${slabbed.join(', ')} has a way or a slab under the open sky; those are the ground storey's`,
  );
  const overGround = where((i, x, z) => i <= ground && ['deck', 'void'].includes(kindAt(i, x, z)));
  check(
    overGround.length === 0,
    `site "${spec.id}": storey ${overGround.join(', ')} has '*' or '|', which stand above the ground storey`,
  );
  const buried = where(
    (i, x, z) => i < ground && (open(entryAt(i, x, z)) || ['door', 'window'].includes(kindAt(i, x, z))),
  );
  check(
    buried.length === 0,
    `site "${spec.id}": cellar ${buried.join(', ')} has a door, a window bay or something in the open`,
  );
  const reaching = where((i, x, z) => flag(entryAt(i, x, z), 'wall') && tallOf(entryAt(i, x, z)) > get(heights, i));
  check(
    reaching.length === 0,
    `site "${spec.id}": storey ${reaching.join(', ')} has a thing in a wall's line taller than the storey`,
  );
  // Above the ground storey nothing overhangs the storey below; the ground storey stands on the terrain beside a cellar.
  const overhung = where((i, x, z) => i > ground && coveredAt(i, x, z) && !coveredAt(i - 1, x, z));
  check(
    overhung.length === 0,
    `site "${spec.id}": storey ${overhung.join(', ')} roofs a cell the storey below does not`,
  );
  const unroofed = where(
    (i, x, z) =>
      i > 0 && coveredAt(i - 1, x, z) && !coveredAt(i, x, z) && kindAt(i, x, z) !== 'deck' && !open(entryAt(i, x, z)),
  );
  check(
    unroofed.length === 0,
    `site "${spec.id}": storey ${unroofed.join(', ')} leaves part of the roof below as neither room, '*' nor open`,
  );
  const adrift = where(
    (i, x, z) => i > ground && (kindAt(i, x, z) === 'deck' || open(entryAt(i, x, z))) && !coveredAt(i - 1, x, z),
  );
  check(adrift.length === 0, `site "${spec.id}": storey ${adrift.join(', ')} has '*' or an open thing over no roof`);
  // A double-height room's drop is walled, glazed or railed all round, so no floor of the storey stops at it.
  const steps: Point[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const unrailed = where(
    (i, x, z) =>
      kindAt(i, x, z) === 'void' &&
      steps.some(
        ([dx, dz]) =>
          !['void', 'wall', 'window', 'block'].includes(kindAt(i, x + dx, z + dz)) || open(entryAt(i, x + dx, z + dz)),
      ),
  );
  check(unrailed.length === 0, `site "${spec.id}": storey ${unrailed.join(', ')} has a '|' cell beside a floor`);
  // A flight: one rectangle of 's' cells on its storey, rising a row at a time along its climb.
  const flights = levels.map((i): Flight | null => {
    const own = cells.filter(([x, z]) => cell(kinds, i, x, z) === 'flight');
    if (own.length === 0) {
      return null;
    }
    const ownXs = own.map(([x]) => x);
    const ownZs = own.map(([, z]) => z);
    const x0 = Math.min(...ownXs);
    const x1 = Math.max(...ownXs);
    const z0 = Math.min(...ownZs);
    const z1 = Math.max(...ownZs);
    const size: Vec3 = [x1 - x0 + 1, get(heights, i), z1 - z0 + 1];
    const climb = get(storeys, i).stair?.climb ?? '';
    const bounds = { x0, x1, z0, z1 };
    const row = climbRow(climb, bounds);
    const foot = footOf(climb, bounds, row);
    return {
      x0,
      x1,
      z0,
      z1,
      size,
      cells: own.length,
      climb,
      long: across(climb) ? size[0] : size[2],
      wide: across(climb) ? size[2] : size[0],
      row,
      foot,
      landing: own.filter(([x, z]) => row(x, z) === get(heights, i)),
    };
  });
  const stairs = levels.filter((i) => get(flights, i) !== null);
  const flightOf = (i: number): Flight => {
    const flight = get(flights, i);
    if (flight === null) {
      throw new Error(`site "${spec.id}": storey ${get(storeys, i).id} has no flight`);
    }
    return flight;
  };
  const stairless = levels
    .filter((i) => (get(flights, i) === null) !== (get(storeys, i).stair === undefined))
    .map((i) => get(storeys, i).id);
  check(
    stairless.length === 0,
    `site "${spec.id}": storey ${stairless.join(', ')} needs both a stair and its flight, or neither`,
  );
  const shapeIssues = (i: number, flight: Flight): string[] => [
    ...(['n', 's', 'e', 'w'].includes(flight.climb) ? [] : ['climbs no way']),
    ...(i < top ? [] : ['has no storey to reach']),
    ...(flight.cells === flight.size[0] * flight.size[2] ? [] : ['is no rectangle']),
    ...(flight.long === get(heights, i) + 1 ? [] : ['is not one longer than its storey is high']),
    ...(flight.wide >= 2 ? [] : ['is narrower than two']),
  ];
  const accessIssues = (i: number, flight: Flight): string[] => [
    ...(get(heights, i) >= footRows + courses
      ? []
      : ['rises in a storey too low for a climbing head to clear the floor over its foot']),
    ...(flight.foot.every(([x, z]) => kindAt(i, x, z) === 'aisle') ? [] : ['has no reserved way at its foot']),
    ...(i === top || flight.landing.every(([x, z]) => kindAt(i + 1, x, z) === 'aisle')
      ? []
      : ['has no reserved way at its landing']),
  ];
  const badFlights = stairs
    .map((i) => ({ i, issues: [...shapeIssues(i, flightOf(i)), ...accessIssues(i, flightOf(i))] }))
    .filter(({ issues }) => issues.length > 0)
    .map(({ i, issues }) => `${get(storeys, i).id} ${issues.join(', ')}`);
  check(badFlights.length === 0, `site "${spec.id}": the flight on storey ${badFlights.join('; ')}`);
  const neighbours = (x: number, z: number): Point[] => [
    [x + 1, z],
    [x - 1, z],
    [x, z + 1],
    [x, z - 1],
  ];
  const guards = (i: number, x: number, z: number, guarding: CellKind[]): boolean =>
    inside(x, z) && guarding.includes(kindAt(i, x, z)) && !open(entryAt(i, x, z));
  // A well's sides are guarded as a double-height room's are, but over the flight's last tread, a step below the floor.
  const exposedWells = stairs
    .filter(
      (i) =>
        i < top &&
        cells.some(([x, z]) => {
          const row = flightOf(i).row(x, z);
          return (
            kindAt(i + 1, x, z) === 'well' &&
            row !== null &&
            row < get(heights, i) - 1 &&
            !neighbours(x, z).every(([nx, nz]) => guards(i + 1, nx, nz, ['well', 'wall', 'window', 'block']))
          );
        }),
    )
    .map((i) => get(storeys, i + 1).id);
  check(
    exposedWells.length === 0,
    `site "${spec.id}": storey ${exposedWells.join(', ')} has a well beside a floor deeper than a step`,
  );
  // The stair head: the roofed room a flight's landing opens into, found by spreading from the landing through roofed
  // cells short of walls, doors, windows, things set in a wall's line and blocks as tall as the room. Where it meets
  // an unroofed cell, its roof would hang over the open.
  const walled = (i: number, x: number, z: number): boolean => {
    const entry = entryAt(i, x, z);
    return (
      ['wall', 'door', 'window', 'gap'].includes(kindAt(i, x, z)) ||
      flag(entry, 'wall') ||
      (kindAt(i, x, z) === 'block' && !open(entry) && tallOf(entry) >= get(heights, i))
    );
  };
  const within = (i: number, x: number, z: number): boolean => coveredAt(i, x, z) && !walled(i, x, z);
  const key = (x: number, z: number): number => z * width + x;
  const cellOf = (k: number): Point => [k % width, Math.floor(k / width)];
  // The cells reached by spreading from `region` through the cells `joins` admits, as sorted keys.
  const spread = (region: number[], joins: (x: number, z: number) => boolean): number[] => {
    let current = region;
    for (;;) {
      const grown = sortedSet([
        ...current,
        ...current.flatMap((k) =>
          neighbours(...cellOf(k))
            .filter(([x, z]) => joins(x, z))
            .map(([x, z]) => key(x, z)),
        ),
      ]);
      if (grown.length === current.length) {
        return current;
      }
      current = grown;
    }
  };
  const head = (i: number, region: number[]): number[] => spread(region, (x, z) => within(i, x, z));
  const openHeads = stairs
    .filter(
      (i) =>
        i < top &&
        head(i + 1, sortedSet(flightOf(i).landing.map(([x, z]) => key(x, z)))).some((k) =>
          neighbours(...cellOf(k)).some(([x, z]) => !coveredAt(i + 1, x, z)),
        ),
    )
    .map((i) => get(storeys, i + 1).id);
  check(
    openHeads.length === 0,
    `site "${spec.id}": storey ${openHeads.join(', ')} has a stair head open to the sky; wall it in`,
  );
  // A thing taller than its storey, a scaffold or a raised barrier, is a piece of its own standing from the storey's
  // floor through the courses above, one per run of its mark. Each run is a rectangle, so it splits into whole pieces.
  const tallAt = (i: number, x: number, z: number): boolean =>
    kindAt(i, x, z) === 'thing' && tallOf(entryAt(i, x, z)) > get(heights, i);
  const run = (i: number, region: number[]): number[] => {
    const mark = at(i, ...cellOf(get(region, 0)));
    return spread(region, (x, z) => inside(x, z) && at(i, x, z) === mark);
  };
  const talls = levels.flatMap((i): Tall[] => {
    const starts = cells.filter(([x, z]) => tallAt(i, x, z));
    const own = starts
      .map(([x, z]) => run(i, [key(x, z)]))
      .filter((region, n) => get(region, 0) === key(...get(starts, n)));
    return own.map((region, n): Tall => {
      const tallXs = region.map((k) => cellOf(k)[0]);
      const tallZs = region.map((k) => cellOf(k)[1]);
      const entry = entryAt(i, ...cellOf(get(region, 0)));
      if (!isThing(entry)) {
        throw new Error(`site "${spec.id}": a tall run is no thing`);
      }
      const x0 = Math.min(...tallXs);
      const x1 = Math.max(...tallXs);
      const z0 = Math.min(...tallZs);
      const z1 = Math.max(...tallZs);
      return {
        storey: i,
        index: n,
        entry,
        x0,
        x1,
        z0,
        z1,
        cells: region.length,
        top: get(floors, i) + entry.tall - 1,
        size: [x1 - x0 + 1, entry.tall, z1 - z0 + 1],
        covers: (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1,
      };
    });
  });
  const ragged = talls
    .filter((tall) => tall.cells !== tall.size[0] * tall.size[2])
    .map((tall) => get(storeys, tall.storey).id);
  check(
    ragged.length === 0,
    `site "${spec.id}": storey ${ragged.join(', ')} has a thing taller than its storey in a run that is no rectangle`,
  );
  // It rises through the storeys above only where nothing is built over it: a double-height room or open
  // sky. A slab, a deck or the roof over it would be pierced.
  const clearAbove = (j: number, x: number, z: number): boolean =>
    kindAt(j, x, z) === 'void' || (!(coveredAt(j - 1, x, z) || coveredAt(j, x, z)) && kindAt(j, x, z) !== 'deck');
  const footprint = (tall: Tall): Point[] =>
    range(tall.x0, tall.x1).flatMap((x) => range(tall.z0, tall.z1).map((z): Point => [x, z]));
  const pierced = talls
    .filter(
      (tall) =>
        levels.some(
          (j) =>
            j > tall.storey && get(floors, j) - 1 <= tall.top && footprint(tall).some(([x, z]) => !clearAbove(j, x, z)),
        ) ||
        (footprint(tall).some(([x, z]) => coveredAt(top, x, z)) && tall.top >= get(floors, top) + get(heights, top)) ||
        tall.top >= get(floors, top) + get(heights, top) + (roofedStorey[top] ? 2 : 0),
    )
    .map((tall) => get(storeys, tall.storey).id);
  check(
    pierced.length === 0,
    `site "${spec.id}": storey ${pierced.join(', ')} has a thing taller than its storey under a slab or a roof; stand it in a double-height room or the open`,
  );
  // The courses a tall thing fills are left to its piece in every storey it rises through.
  const reached = (i: number, x: number, z: number, y: number): boolean => {
    const course = get(floors, i) - 1 + y;
    return talls.some((tall) => tall.covers(x, z) && course >= get(floors, tall.storey) && course <= tall.top);
  };
  // A room's anchor and the entrance are where a body stands. A body is wider than a cell, so a point is the
  // north-west corner of the cell named, and the body spans the cells within its reach of that corner. All of them
  // must be a reserved way, as validate reserves a standing body's whole footprint, and one must have a floor under
  // it.
  const rooms = levels.flatMap((i) => {
    const own = get(storeys, i).rooms ?? {};
    return Object.keys(own)
      .sort()
      .map((name) => ({ name, storey: i, at: pointOf(own, name) }));
  });
  check(new Set(rooms.map((room) => room.name)).size === rooms.length, `site "${spec.id}": room names repeat`);
  const points = [{ name: 'entrance', storey: ground, at: spec.entrance }, ...rooms];
  const bodyAt = ([cx, cz]: Point): Point[] =>
    range(cx - reach, cx + reach - 1).flatMap((x) => range(cz - reach, cz + reach - 1).map((z): Point => [x, z]));
  const reservedWay = (i: number, x: number, z: number): boolean => ['aisle', 'way'].includes(kindAt(i, x, z));
  const floored = (i: number, x: number, z: number): boolean =>
    inside(x, z) && (cell(covered, i, x, z) || flag(entryAt(i, x, z), 'pad'));
  const offStanding = points
    .filter(
      (point) =>
        !(
          bodyAt(point.at).every(([x, z]) => reservedWay(point.storey, x, z)) &&
          bodyAt(point.at).some(([x, z]) => floored(point.storey, x, z))
        ),
    )
    .map((point) => point.name);
  check(
    offStanding.length === 0,
    `site "${spec.id}": ${offStanding.join(', ')} not where a body stands: the cells its body spans must be an aisle or a way, one with a floor`,
  );
  // Each run of a door or window mark starts where the cell before it along its wall is another mark.
  const bays = <E extends DoorEntry | WindowEntry>(i: number, is: (entry: LegendEntry) => entry is E): Bay<E>[] =>
    cells.flatMap(([x, z]): Bay<E>[] => {
      const entry = entryAt(i, x, z);
      if (!is(entry)) {
        return [];
      }
      if ((across(entry.face) ? at(i, x, z - 1) : at(i, x - 1, z)) === at(i, x, z)) {
        return [];
      }
      return [{ x, z, mark: at(i, x, z), entry }];
    });
  const doors = levels.map((i) => bays(i, isDoor));
  const windows = levels.map((i) => bays(i, isWindow));
  const spawns = new Set(
    legends.flatMap((legend) =>
      Object.keys(legend).filter((mark) => {
        const entry = entryOf(legend, mark);
        return isThing(entry) && 'spawn' in entry.thing;
      }),
    ),
  );
  // A body stepping onto the flight stands on a tread while its back is still over the foot, so the foot is as many
  // rows as the body's width spans and reserved the room's whole height.
  const feet = levels.map((i) => new Set((get(flights, i)?.foot ?? []).map(([x, z]) => cellKey(x, z))));
  // A body stands at a spawn marker's corner, so under the open sky the site owns the air over every cell the body
  // spans, which the template would otherwise leave to the terrain.
  const markerBodies = levels.map(
    (i) =>
      new Set(
        cells
          .filter(([x, z]) => spawns.has(at(i, x, z)))
          .flatMap(bodyAt)
          .map(([x, z]) => cellKey(x, z)),
      ),
  );
  const strayMarkers = where(
    (i, x, z) => spawns.has(at(i, x, z)) && !bodyAt([x, z]).every(([bx, bz]) => inside(bx, bz)),
  );
  check(
    strayMarkers.length === 0,
    `site "${spec.id}": storey ${strayMarkers.join(', ')} has a spawn marker whose body reaches past the plan`,
  );
  const cellMark = (i: number, x: number, z: number, y: number): string => {
    const kind = kindAt(i, x, z);
    const deckGap = kind === 'gap' && neighbours(x, z).some(([nx, nz]) => kindAt(i, nx, nz) === 'deck');
    if (deckGap) {
      check(
        get(heights, i) >= courses + deckRise,
        `site "${spec.id}": storey ${get(storeys, i).id} is too low for a deck gap at ${x},${z}`,
      );
    }
    const planCell = {
      mark: at(i, x, z),
      entry: entryAt(i, x, z),
      kind,
      deckGap,
      covered: cell(covered, i, x, z),
    };
    const mark = markAt(planCell, y, get(heights, i));
    if (y >= 1 && y <= get(heights, i) && get(feet, i).has(cellKey(x, z))) {
      return '_';
    }
    if (y >= 1 && y <= courses && mark === ',' && get(markerBodies, i).has(cellKey(x, z))) {
      return '.';
    }
    return mark;
  };
  // A storey above the lowest stands on what the storey below shows over its room, its slab and its walls carried
  // through the slab, but where the cell opens into the storey below. The ground storey stands on a footing where
  // no cellar is under it.
  const baseMark = (i: number, x: number, z: number): string => {
    if (i === 0 || (i === ground && !cell(covered, i - 1, x, z))) {
      return cellMark(i, x, z, 0);
    }
    if (!cell(covered, i - 1, x, z)) {
      return ',';
    }
    if (cell(kinds, i, x, z) === 'well') {
      return '_';
    }
    if (cell(kinds, i, x, z) === 'void') {
      return '.';
    }
    return cellMark(i - 1, x, z, get(heights, i - 1) + 1);
  };
  const layerMark = (i: number, x: number, z: number, y: number): string => {
    if (reached(i, x, z, y)) {
      return '-';
    }
    return y === 0 ? baseMark(i, x, z) : cellMark(i, x, z, y);
  };
  const layers = (i: number, from: number, to: number): string[][] =>
    range(from, to).map((y) => zs.map((z) => xs.map((x) => layerMark(i, x, z, y)).join('')));
  const palette = (i: number): Record<string, PaletteEntry> => {
    const own: Record<string, PaletteEntry> = {};
    for (const [mark, entry] of Object.entries(get(legends, i))) {
      if ('thing' in entry && isThing(entry)) {
        own[mark] = entry.thing;
      } else if ('block' in entry) {
        own[mark] = { role: entry.role, material: entry.block };
      }
    }
    return {
      _: { role: 'opening', material: 'opening' },
      ',': { role: 'opening', material: 'opening' },
      '-': { role: 'opening', material: 'opening' },
      '.': { role: 'opening', material: 'opening' },
      '#': { role: 'shell', material: 'walls' },
      '=': { role: 'support', material: 'footing' },
      '%': { role: 'support', material: 'lintel' },
      '^': { role: 'interior_floor', material: 'roof_deck' },
      '~': { role: 'roof', material: 'roofing' },
      ...own,
    };
  };
  const claims = (rows: string[][]): string[][] =>
    rows.map((layer) => layer.map((row) => [...row].map((mark) => claim(mark, spawns)).join('')));
  // The roof is a piece of its own above the walls, so the yard, its fences and the slab are no part of what covers
  // the building.
  const part = (id: string, i: number, from: number, to: number): MapPiece => {
    const rows = layers(i, from, to);
    return {
      ...base,
      id: `${spec.id}_${id}`,
      lootContext: get(storeyContexts, i),
      size: [width, to - from + 1, depth],
      palette: palette(i),
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    };
  };
  const shells = levels.map((i) => part(`shell${tag(i)}`, i, 0, get(heights, i)));
  const roofs = roofedStorey[top] ? [part('roof', top, get(heights, top) + 1, get(heights, top) + 2)] : [];
  const size: Vec3 = [width, get(floors, top) + get(heights, top) + (roofedStorey[top] ? 2 : 0), depth];
  // A flight's treads, as the village shop lays them: at course `c` a row lower than `c` is reserved air for the
  // climber and the rest is solid, so each row stands one block over the row before it.
  const stairPiece = (i: number): MapPiece => {
    const flight = flightOf(i);
    const rows = range(0, get(heights, i) - 1).map((c) =>
      range(flight.z0, flight.z1).map((z) =>
        range(flight.x0, flight.x1)
          .map((x) => {
            const row = flight.row(x, z);
            return row !== null && row < c ? '_' : 'p';
          })
          .join(''),
      ),
    );
    return {
      ...base,
      id: `${spec.id}_stair${tag(i)}`,
      lootContext: get(storeyContexts, i),
      size: flight.size,
      palette: { _: { role: 'opening', material: 'opening' }, p: { role: 'support', material: 'footing' } },
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    };
  };
  const tallPiece = (tall: Tall): MapPiece => {
    const rows = range(1, tall.size[1]).map(() => range(1, tall.size[2]).map(() => 'T'.repeat(tall.size[0])));
    return {
      ...base,
      id: `${spec.id}_tall${tag(tall.storey)}_${tall.index}`,
      lootContext: get(storeyContexts, tall.storey),
      size: tall.size,
      palette: { T: tall.entry.thing },
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    };
  };
  const whole = (piece: MapPiece, origin: Vec3): Slot => ({
    id: piece.id.slice(spec.id.length + 1),
    at: origin,
    size: piece.size,
    turn: 0,
    choices: [{ ref: { kind: 'piece', id: piece.id }, weight: 1 }],
  });
  const doorSize = (face: Face): Vec3 => (across(face) ? [1, doorTall, 2] : [2, doorTall, 1]);
  const doorCells = (face: Face, mark: string): string[][] =>
    range(1, doorTall).map(() => range(1, doorSize(face)[2]).map(() => mark.repeat(doorSize(face)[0])));
  const doorPiece = (i: number, door: Bay<DoorEntry>, index: number, missing: boolean): MapPiece => ({
    ...base,
    id: `${spec.id}_door${tag(i)}_${index}_${missing ? 'missing' : 'leaf'}`,
    lootContext: get(storeyContexts, i),
    size: doorSize(door.entry.face),
    palette: missing
      ? { '.': { role: 'opening', material: 'opening' } }
      : { D: { furniture: door.entry.door, facing: door.entry.face, ...door.entry.with } as PaletteThing },
    layers: doorCells(door.entry.face, missing ? '.' : 'D'),
    ownership: { layers: doorCells(door.entry.face, missing ? 'A' : 'S') },
    anchors: {},
    ports: [],
    ...(missing ? { aftermath: ['broken'] } : {}),
  });
  const allWindows = windows.flat();
  const glassKinds = [...new Set(allWindows.map((window) => window.entry.window))].sort();
  const glazing = new Map(
    glassKinds.map((kind): [WindowKind, WindowBays] => [
      kind,
      windowSlots(
        `${spec.id}_${kind}`,
        base,
        [
          ...new Set(allWindows.filter((window) => window.entry.window === kind).map((window) => window.entry.face)),
        ].sort(),
        kind,
      ),
    ]),
  );
  const glazed = (kind: WindowKind): WindowBays => {
    const found = glazing.get(kind);
    if (found === undefined) {
      throw new Error(`site "${spec.id}": no ${kind} glazing`);
    }
    return found;
  };
  // The sign hangs on the course over the door heads, in the row in front of the wall, so the street sees it and a
  // body walking in passes under it.
  const signCourse = doorTall + 1;
  const signAt = (sign: SignSpec): Point => {
    const door = get(doors, ground).find((bay) => bay.entry.face === 'n');
    if (sign.at === undefined && door === undefined) {
      throw new Error(`site "${spec.id}": its sign has no front door to hang over; give it \`at\``);
    }
    return sign.at ?? [door!.x + 1 - Math.floor(sign.width / 2), door!.z - 1];
  };
  const signs = spec.sign === undefined ? [] : [{ ...spec.sign, at: signAt(spec.sign) }];
  const unhung = signs.filter(
    ({ at: [x0, z], width: wide }) =>
      signCourse > get(heights, ground) ||
      !range(x0, x0 + wide - 1).every(
        (x) =>
          inside(x, z) &&
          inside(x, z + 1) &&
          layerMark(ground, x, z, signCourse) === ',' &&
          layerMark(ground, x, z + 1, signCourse) === '#',
      ),
  );
  check(
    unhung.length === 0,
    `site "${spec.id}": its sign needs open air with a wall behind it along its whole width, ${signCourse} courses up`,
  );
  const signPieces = signs.map(({ width: wide }): MapPiece => {
    const rows = [['S'.repeat(wide)]];
    return {
      ...base,
      id: `${spec.id}_sign`,
      lootContext: get(storeyContexts, ground),
      size: [wide, 1, 1],
      palette: { S: { furniture: `${spec.id}_sign`, facing: 'n' } },
      layers: rows,
      ownership: { layers: claims(rows) },
      anchors: {},
      ports: [],
    };
  });
  const mapPieces = [
    ...signPieces,
    ...shells,
    ...roofs,
    ...stairs.map(stairPiece),
    ...talls.map(tallPiece),
    ...levels.flatMap((i) =>
      get(doors, i).flatMap((door, index) => [doorPiece(i, door, index, false), doorPiece(i, door, index, true)]),
    ),
    ...glassKinds.flatMap((kind) => glazed(kind).mapPieces),
  ];
  // The site as its brief sees it, shared by the build and its wrapper; each has its own id and slots.
  const shared = {
    brief: spec.brief,
    eligibility: { settlementKinds: ['rural'] },
    lootContext: context,
    size,
    joins: [] as [],
    ports: [] as [],
    anchors: Object.fromEntries(
      rooms.map((room) => [
        room.name,
        { kind: 'standing' as const, at: [room.at[0], get(floors, room.storey), room.at[1]] as Vec3 },
      ]),
    ),
    // The flights are owned geometry with reserved air over their treads, as the village shop's, so the walk climbs
    // them without a declared flight.
    access: {
      ground: get(storeys, ground).id,
      entrance: [spec.entrance[0], get(floors, ground), spec.entrance[1]] as Vec3,
      storeys: levels.map((i) => ({ id: get(storeys, i).id, floor: get(floors, i) })),
      stairs: [] as [],
    },
  };
  // Each storey's slots in an assembly of its own, so the storey's tier range reaches its pieces. The assembly spans
  // the storey's own courses, from the slab or footing under its floor to its ceiling or to the top of a thing that
  // rises out of it, whichever is higher, so the roof stays a slot of the build that reaches the site's top. `y` turns
  // a course of the site into a course of the storey's assembly.
  const storeyBase = (i: number): number => get(floors, i) - 1;
  const storeyTop = (i: number): number =>
    Math.max(
      get(floors, i) + get(heights, i) - 1,
      ...talls.filter((tall) => tall.storey === i).map((tall) => tall.top),
    );
  const storeySlots = (i: number): Slot[] => {
    const y = (course: number): number => course - storeyBase(i);
    const flight = get(flights, i);
    return [
      whole(get(shells, i), [0, y(get(floors, i) - 1), 0]),
      ...(i === ground
        ? signs.map(({ at: [x, z] }, n) => whole(get(signPieces, n), [x, y(get(floors, i) - 1 + signCourse), z]))
        : []),
      ...(flight === null ? [] : [whole(stairPiece(i), [flight.x0, y(get(floors, i)), flight.z0])]),
      ...talls
        .filter((tall) => tall.storey === i)
        .map((tall) => whole(tallPiece(tall), [tall.x0, y(get(floors, tall.storey)), tall.z0])),
      ...get(doors, i).map(
        (door, index): Slot => ({
          id: `door${tag(i)}_${index}`,
          at: [door.x, y(get(floors, i)), door.z],
          size: doorSize(door.entry.face),
          turn: 0,
          doorway: true,
          choices: [
            { ref: { kind: 'piece', id: doorPiece(i, door, index, false).id }, weight: door.entry.kept ?? 4 },
            { ref: { kind: 'piece', id: doorPiece(i, door, index, true).id }, weight: 1 },
          ],
        }),
      ),
      ...get(windows, i).map((window, index) =>
        glazed(window.entry.window).slot(
          `window${tag(i)}_${index}`,
          [window.x, y(get(floors, i) + (window.entry.sill ?? 2) - 1), window.z],
          window.entry.face,
        ),
      ),
    ];
  };
  const storeyAssemblies = levels.map(
    (i): MapAssembly => ({
      id: `${spec.id}_storey_${get(storeys, i).id}`,
      size: [width, storeyTop(i) - storeyBase(i) + 1, depth],
      lootContext: get(storeyContexts, i),
      slots: storeySlots(i),
      joins: [],
      ports: [],
      anchors: {},
    }),
  );
  const build: MapAssembly = {
    ...shared,
    id: spec.styles.length === 1 ? spec.id : `${spec.id}_build`,
    slots: [
      ...levels.map(
        (i): Slot => ({
          id: `storey_${get(storeys, i).id}`,
          at: [0, storeyBase(i), 0],
          size: get(storeyAssemblies, i).size,
          turn: 0,
          choices: [{ ref: { kind: 'assembly', id: get(storeyAssemblies, i).id }, weight: 1 }],
        }),
      ),
      ...roofs.map((roof) => whole(roof, [0, get(floors, top) + get(heights, top), 0])),
    ],
  };
  // A site of several looks wraps its build in one slot that draws the style, and the style applies to the whole
  // nested build, so its walls and its roof always match. A style per slot would draw the shell and the roof apart.
  const wrapper: MapAssembly = {
    ...shared,
    id: spec.id,
    slots: [
      {
        id: 'build',
        at: [0, 0, 0],
        size,
        turn: 0,
        choices: spec.styles.map((look) => ({ ref: { kind: 'assembly', id: build.id, style: look }, weight: 1 })),
      },
    ],
  };
  return {
    styles: spec.styles,
    furniture: signs.map((sign) => signFurniture(`${spec.id}_sign`, sign)),
    assembly: spec.styles.length === 1 ? build : wrapper,
    mapPieces,
    mapAssemblies: [...storeyAssemblies, ...(spec.styles.length === 1 ? [build] : [build, wrapper])],
  };
}
