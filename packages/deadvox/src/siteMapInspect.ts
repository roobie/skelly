// What the map says about each building it draws: its label, where it stands from the start, its loot context and who
// stands around it. Everything here reads the built site and its composition record; see `docs/review-map.md`,
// "Destinations".
import { compareCodeUnits } from '@skelly/engine/packs';
import { buildingBounds } from '@skelly/engine/terrain';
import { type BuildingOrigin, buildingSource, compassBearing, type FillRowId } from '@skelly/engine/world';
import type { SiteMapModel } from './siteMapModel.ts';

type Rect = ReturnType<typeof buildingBounds>;

export const rowName = (fillRow: FillRowId): string => (fillRow === 'rest' ? 'rest' : `mix[${fillRow}]`);

/** One building the map draws, with the label lines that name it. */
export interface MapBuilding {
  /** Its index in the layout's buildings. */
  index: number;
  rect: Rect;
  origin: BuildingOrigin | undefined;
  /** What placed it: a place ask's id, a fill ask with its cell, or a link. */
  ask: string;
  /** The template or assembly standing there. */
  template: string;
  /** That, with its style and the brief an assembly answers. */
  kind: string;
  /** The pool it was drawn from, with the fill row, when it has one. */
  valueClass?: string;
}

const originLabel = (origin: BuildingOrigin | undefined): Pick<MapBuilding, 'ask' | 'valueClass'> => {
  switch (origin?.role) {
    case 'ask':
      return origin.pool === undefined ? { ask: origin.ask } : { ask: origin.ask, valueClass: origin.pool };
    case 'cell':
      return {
        ask: `${origin.ask} ${origin.cell.join(',')}`,
        valueClass: `${origin.pool} · ${rowName(origin.fillRow)}`,
      };
    case 'transition':
      return { ask: `link ${origin.link}` };
    default:
      return { ask: '' };
  }
};

/** The layout's buildings the content can name, each labelled by what placed it. */
export const mapBuildings = (model: Pick<SiteMapModel, 'content' | 'layout' | 'composition'>): MapBuilding[] =>
  (model.layout?.buildings ?? []).flatMap((building, index) => {
    const source = buildingSource(model.content.registry, building);
    if (!source) {
      return [];
    }
    const origin = model.composition?.buildings[index];
    const brief = source.kind === 'assembly' ? source.definition.brief : undefined;
    return [
      {
        index,
        rect: buildingBounds(building, source.definition.size),
        origin,
        ...originLabel(origin),
        template: building.template,
        kind: [building.template, building.style, brief && `brief ${brief}`].filter(Boolean).join(' · '),
      },
    ];
  });

/**
 * Clockwise degrees from north to the direction from one ground point to another; north is −z, as the game's.
 * @internal Exported for tests.
 */
export const bearingBetween = ([fromX, fromZ]: [number, number], [toX, toZ]: [number, number]): number =>
  // A camera yaw looks along (−sin yaw, −cos yaw), so this is the yaw facing the target.
  compassBearing(Math.atan2(-(toX - fromX), -(toZ - fromZ)));

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compassPoint = (bearing: number): string => COMPASS[Math.round(bearing / 45) % COMPASS.length]!;

/** A building a review walks to: every building but a road's transitions, measured from the player's start. */
export interface Destination extends MapBuilding {
  /** What the list groups it under: its ask, or the layout for one drawn as authored. */
  group: string;
  distance: number;
  bearing: number;
}

const centre = ({ x0, z0, x1, z1 }: Rect): [number, number] => [(x0 + x1) / 2, (z0 + z1) / 2];

/** The destinations grouped by ask in the order they were placed, then by value class, nearest first. */
export const destinations = (model: Pick<SiteMapModel, 'content' | 'layout' | 'composition'>): Destination[] => {
  const start = model.layout?.player.position;
  if (!start) {
    return [];
  }
  const from: [number, number] = [start[0], start[2]];
  const listed = mapBuildings(model)
    .filter(({ origin }) => origin?.role !== 'transition')
    .map((building) => {
      const to = centre(building.rect);
      const group =
        building.origin?.role === 'ask' || building.origin?.role === 'cell' ? building.origin.ask : 'layout';
      return {
        ...building,
        group,
        distance: Math.hypot(to[0] - from[0], to[1] - from[1]),
        bearing: bearingBetween(from, to),
      };
    });
  const groups = [...new Set(listed.map(({ group }) => group))];
  return listed.sort(
    (a, b) =>
      groups.indexOf(a.group) - groups.indexOf(b.group) ||
      compareCodeUnits(a.valueClass ?? '', b.valueClass ?? '') ||
      a.distance - b.distance,
  );
};

/** The destination standing at a ground point, if any. */
export const destinationAt = (list: readonly Destination[], x: number, z: number): Destination | undefined =>
  list.find(({ rect }) => x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < rect.z1);

export const whereFromStart = ({ distance, bearing }: Pick<Destination, 'distance' | 'bearing'>): string =>
  `${Math.round(distance)} m · ${compassPoint(bearing)}`;

/** The occupants a fill row wanted around this building and how many found a spot, when its row stood any. */
const occupantsOf = (model: Pick<SiteMapModel, 'composition'>, origin: BuildingOrigin | undefined) => {
  if (origin?.role !== 'cell') {
    return;
  }
  const [column, row] = origin.cell;
  return model.composition?.fills
    .find(({ ask }) => ask === origin.ask)
    ?.cells.find((cell) => cell.column === column && cell.row === row)?.occupants;
};

/** The hover card's lines: what stands there, where from the start, its loot context and who stands around it. */
export const cardLines = (
  model: Pick<SiteMapModel, 'composition' | 'inspection'>,
  destination: Destination,
): string[] => {
  const { kind, ask, valueClass, bearing, index, origin } = destination;
  const lines = [
    kind,
    valueClass ? `${ask} · ${valueClass}` : ask,
    `${whereFromStart(destination)} (${Math.round(bearing)}°) from the start`,
  ];
  const { inspection } = model;
  if (!inspection) {
    return lines;
  }
  const { context, points } = inspection.loot(index);
  lines.push(
    [
      `Loot ${context.usage.join(', ')}`,
      context.lowerTiers ? `${context.tier} and lower` : context.tier,
      ...(context.abundance === undefined ? [] : [`abundance ${context.abundance}`]),
    ].join(' · '),
  );
  const channels = new Map<string, number>();
  const tables = new Set<string>();
  for (const { channel, supply } of points) {
    channels.set(channel, (channels.get(channel) ?? 0) + 1);
    if (supply.kind !== 'empty' && supply.table !== undefined) {
      tables.add(supply.table);
    }
  }
  lines.push(
    channels.size === 0
      ? 'No loot points'
      : `Points ${[...channels].map(([channel, count]) => `${channel} ${count}`).join(' · ')}`,
  );
  if (tables.size > 0) {
    lines.push(`Tables ${[...tables].sort(compareCodeUnits).join(', ')}`);
  }
  const occupants = occupantsOf(model, origin);
  if (occupants) {
    lines.push(`Occupants ${occupants.placed} of ${occupants.wanted} wanted`);
  }
  const markers = inspection.actorSpawns.filter(({ building }) => building === index).length;
  lines.push(`Marker spawns ${markers}`);
  return lines;
};
