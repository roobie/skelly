// What the map says about what it draws: each building's label, where it stands from the start, its loot context and
// who stands around it, and each anchor's releases. Everything here reads the built site and its composition record;
// see `docs/review-map.md`, "Destinations", and `docs/review-map.md`, "Layers".

import type { EventRuleDef } from '@skelly/engine/content';
import { compareCodeUnits } from '@skelly/engine/packs';
import { type GameSeconds, gameSecondsToMinutes } from '@skelly/engine/sim';
import { buildingBounds } from '@skelly/engine/terrain';
import {
  BLOCK_SIZE,
  type BuildingOrigin,
  buildingSource,
  compassBearing,
  type FillRowId,
  type SiteComposition,
} from '@skelly/engine/world';
import type { SiteMapModel } from './siteMapModel.ts';

type Rect = ReturnType<typeof buildingBounds>;

const rowName = (fillRow: FillRowId): string => (fillRow === 'rest' ? 'rest' : `mix[${fillRow}]`);

/**
 * Each value class once, in the order the fills' rows first name it, with every row that draws from it. The legend,
 * the footprint colours and the destination list all follow this order.
 */
export const valueClasses = (composition: SiteComposition): Map<string, string[]> => {
  const classes = new Map<string, string[]>();
  for (const fill of composition.fills) {
    for (const { fillRow, pool } of fill.rows) {
      classes.set(pool, [...(classes.get(pool) ?? []), `${fill.ask} ${rowName(fillRow)}`]);
    }
  }
  return classes;
};

/** One building the map draws, with the label lines that name it. */
export interface MapBuilding {
  /** Its index in the layout's buildings. */
  index: number;
  rect: Rect;
  origin: BuildingOrigin | undefined;
  /** What placed it: a place ask's id, a fill ask with its cell, a link, or for a layout drawn as authored its index. */
  ask: string;
  /** The template or assembly standing there. */
  template: string;
  /** That, with its style and the brief an assembly answers. */
  kind: string;
  /** The pool it was drawn from, with the fill row, when it has one. */
  valueClass?: string;
}

const originLabel = (origin: BuildingOrigin | undefined, index: number): Pick<MapBuilding, 'ask' | 'valueClass'> => {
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
      return { ask: `building ${index}` };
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
        ...originLabel(origin, index),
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
  /** The value class its footprint is coloured by: a fill cell's pool. */
  pool: string | undefined;
  distance: number;
  bearing: number;
}

const centre = ({ x0, z0, x1, z1 }: Rect): [number, number] => [(x0 + x1) / 2, (z0 + z1) / 2];

/**
 * The destinations grouped by ask in the order they were placed, then by value class in the legend's order, nearest
 * first.
 */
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
      const { origin } = building;
      return {
        ...building,
        group: origin?.role === 'ask' || origin?.role === 'cell' ? origin.ask : 'layout',
        pool: origin?.role === 'cell' ? origin.pool : undefined,
        distance: Math.hypot(to[0] - from[0], to[1] - from[1]),
        bearing: bearingBetween(from, to),
      };
    });
  const groups = [...new Set(listed.map(({ group }) => group))];
  const classes = [...(model.composition ? valueClasses(model.composition).keys() : [])];
  const classRank = ({ pool }: Destination) => (pool === undefined ? -1 : classes.indexOf(pool));
  return listed.sort(
    (a, b) =>
      groups.indexOf(a.group) - groups.indexOf(b.group) || classRank(a) - classRank(b) || a.distance - b.distance,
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

/** One release a site's rules send to an anchor: when, under which day phases, and how many arrive. */
interface AnchorRelease {
  rule: string;
  /** After the run starts, as the rule's trigger holds it. */
  afterGameSeconds: GameSeconds;
  phases: readonly string[];
  members: number;
}

type AnchorRecord = SiteComposition['anchors'][number];

/**
 * The releases arriving at each anchor, earliest first. A resolved release names its anchor's cell, and anchors cannot
 * share a cell because each reserves its ground (see `packages/engine/src/core/composeLayout.ts`, `anchorCleared`), so
 * the cell finds the anchor.
 * @internal Exported for tests.
 */
export const releasesByAnchor = (
  anchors: readonly AnchorRecord[],
  eventRules: readonly EventRuleDef[],
): Map<string, AnchorRelease[]> => {
  const byCell = new Map(anchors.map(({ id, at }) => [at.join(','), id]));
  const releases = new Map<string, AnchorRelease[]>();
  for (const { id: rule, trigger, conditions, effects } of eventRules) {
    for (const { at, members } of effects) {
      const anchor = byCell.get(at.join(','));
      if (anchor === undefined) {
        continue;
      }
      releases.set(anchor, [
        ...(releases.get(anchor) ?? []),
        {
          rule,
          afterGameSeconds: trigger.afterGameHours,
          phases: conditions.flatMap(({ phases }) => phases),
          members: members.reduce((sum, { count }) => sum + count, 0),
        },
      ]);
    }
  }
  for (const list of releases.values()) {
    list.sort((a, b) => a.afterGameSeconds - b.afterGameSeconds);
  }
  return releases;
};

/** An anchor as the map draws it: where its cell's centre stands, and whether waves may arrive there. */
export interface MapAnchor {
  id: string;
  kind: AnchorRecord['kind'];
  x: number;
  z: number;
  /** Named by the wave director's edges or by an authored release, so a horde may arrive there. */
  waveEntry: boolean;
  releases: readonly AnchorRelease[];
}

/** The anchors the scenario names as arrival points: its wave edges and every authored release's choices. */
const waveEntries = (model: Pick<SiteMapModel, 'content' | 'config'>): Set<string> => {
  const scenario = model.content.registry.scenarios.get(model.config.site);
  if (scenario?.kind !== 'composedSite') {
    return new Set();
  }
  return new Set([
    ...(scenario.waves?.edges ?? []),
    ...scenario.eventRules.flatMap(({ effects }) => effects.flatMap(({ at }) => (typeof at === 'string' ? [at] : at))),
  ]);
};

export const mapAnchors = (
  model: Pick<SiteMapModel, 'content' | 'config' | 'composition' | 'inspection'>,
): MapAnchor[] => {
  const anchors = model.composition?.anchors ?? [];
  const releases = releasesByAnchor(anchors, model.inspection?.eventRules ?? []);
  const entries = waveEntries(model);
  return anchors.map(({ id, kind, at: [x, , z] }) => ({
    id,
    kind,
    x: (x + 0.5) * BLOCK_SIZE,
    z: (z + 0.5) * BLOCK_SIZE,
    waveEntry: entries.has(id),
    releases: releases.get(id) ?? [],
  }));
};

/** Releases an anchor's card lists before it sums up the rest, so a busy edge's card stays beside the pointer. */
const CARD_RELEASES = 8;

/** An anchor's hover card: its kind, and the releases arriving there and when, earliest first. */
export const anchorCardLines = ({ id, kind, waveEntry, releases }: MapAnchor): string[] => [
  `Anchor ${id} · ${kind}`,
  waveEntry ? `Wave entry · ${releases.length} releases this seed` : 'No releases arrive here',
  ...releases
    .slice(0, CARD_RELEASES)
    .map(
      ({ rule, afterGameSeconds, phases, members }) =>
        `${Number((gameSecondsToMinutes(afterGameSeconds) / 60).toFixed(1))} h${phases.length > 0 ? ` (${phases.join(', ')})` : ''} · ${members} members · ${rule}`,
    ),
  ...(releases.length > CARD_RELEASES ? [`and ${releases.length - CARD_RELEASES} later`] : []),
];
