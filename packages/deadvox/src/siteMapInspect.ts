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
  /**
   * What placed it: a place ask's id, a compound ask with its child, a fill ask with its cell, a link, or for a layout
   * drawn as authored its index.
   */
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
    case 'compound': {
      const ask = `${origin.ask} ${origin.child}`;
      return origin.pool === undefined ? { ask } : { ask, valueClass: origin.pool };
    }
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

/** The compass points clockwise from north, as the card and the sweep's sectors name them. */
export const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type CompassPoint = (typeof COMPASS_POINTS)[number];
/** The compass point a bearing falls in: eight sectors of 45°, centred on N, NE and so on. */
export const compassPoint = (bearing: number): CompassPoint =>
  COMPASS_POINTS[Math.round(bearing / 45) % COMPASS_POINTS.length]!;

/**
 * A building a review walks to: every building but a road's transitions and a compound's perimeter, measured from the
 * player's start when the site has one; a refused site's partial layout has none.
 */
export interface Destination extends MapBuilding {
  /** What the list groups it under: its ask, or the layout for one drawn as authored. */
  group: string;
  /** The value class its footprint is coloured by: a fill cell's pool. */
  pool: string | undefined;
  fromStart: { distance: number; bearing: number } | undefined;
}

const centre = ({ x0, z0, x1, z1 }: Rect): [number, number] => [(x0 + x1) / 2, (z0 + z1) / 2];

/**
 * The destinations grouped by ask in the order they were placed, then by value class in the legend's order, nearest
 * first.
 */
export const destinations = (model: Pick<SiteMapModel, 'content' | 'layout' | 'composition'>): Destination[] => {
  const start = model.layout?.player?.position;
  const from: [number, number] | undefined = start && [start[0], start[2]];
  const listed = mapBuildings(model)
    .filter(
      ({ origin }) => origin?.role !== 'transition' && !(origin?.role === 'compound' && origin.part === 'perimeter'),
    )
    .map((building) => {
      const to = centre(building.rect);
      const { origin } = building;
      return {
        ...building,
        group: origin?.role === 'ask' || origin?.role === 'compound' || origin?.role === 'cell' ? origin.ask : 'layout',
        pool: origin?.role === 'cell' ? origin.pool : undefined,
        fromStart: from && {
          distance: Math.hypot(to[0] - from[0], to[1] - from[1]),
          bearing: bearingBetween(from, to),
        },
      };
    });
  const groups = [...new Set(listed.map(({ group }) => group))];
  const classes = [...(model.composition ? valueClasses(model.composition).keys() : [])];
  const classRank = ({ pool }: Destination) => (pool === undefined ? -1 : classes.indexOf(pool));
  return listed.sort(
    (a, b) =>
      groups.indexOf(a.group) - groups.indexOf(b.group) ||
      classRank(a) - classRank(b) ||
      (a.fromStart?.distance ?? 0) - (b.fromStart?.distance ?? 0),
  );
};

/** The destination standing at a ground point, if any. */
export const destinationAt = (list: readonly Destination[], x: number, z: number): Destination | undefined =>
  list.find(({ rect }) => x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < rect.z1);

export const whereFromStart = ({ distance, bearing }: NonNullable<Destination['fromStart']>): string =>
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
  const { kind, ask, valueClass, fromStart, index, origin } = destination;
  const lines = [
    kind,
    valueClass ? `${ask} · ${valueClass}` : ask,
    ...(fromStart ? [`${whereFromStart(fromStart)} (${Math.round(fromStart.bearing)}°) from the start`] : []),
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

/**
 * What the seed asked for and did not get: a place ask the game refuses, a fill cell whose building found no room, or
 * a fill row that placed fewer buildings than it asked for. `rect` is where the map zooms: the refused candidate, or
 * the bounds of a row's cells that stand empty.
 */
export interface NotPlaced {
  kind: 'refused' | 'crowded' | 'short';
  label: string;
  lines: string[];
  rect: Rect | undefined;
}

type FillRecord = SiteComposition['fills'][number];

const boundsOf = (rects: readonly Rect[]): Rect | undefined =>
  rects.length === 0
    ? undefined
    : {
        x0: Math.min(...rects.map(({ x0 }) => x0)),
        z0: Math.min(...rects.map(({ z0 }) => z0)),
        x1: Math.max(...rects.map(({ x1 }) => x1)),
        z1: Math.max(...rects.map(({ z1 }) => z1)),
      };

/** A row that placed fewer than it asked for: its counts, and which of its cells stand empty and why. */
const rowShortfall = ({ ask, cells }: FillRecord, row: FillRecord['rows'][number]): NotPlaced => {
  const empty = cells.filter(
    ({ fillRow, outcome }) => fillRow === row.fillRow && (outcome === 'crowded' || outcome === 'short'),
  );
  const crowded = empty.filter(({ outcome }) => outcome === 'crowded').length;
  return {
    kind: 'short',
    label: `${ask} ${rowName(row.fillRow)} · ${row.pool}`,
    lines: [
      `Asked ${row.asked} · claimed ${row.claimed} · drew ${row.drawn} · placed ${row.placed}`,
      `${crowded} of the ${row.asked - row.placed} missing crowded; ${empty.length - crowded} short, the pool ran out`,
    ],
    rect: boundsOf(empty.map(({ rect }) => rect)),
  };
};

/** The "Not placed" list: the refused ask first, since it stops the site, then each fill's crowded cells and rows. */
export const notPlaced = (model: Pick<SiteMapModel, 'composition' | 'refusal'>): NotPlaced[] => {
  const { refusal } = model;
  const refused: NotPlaced[] = refusal
    ? [
        {
          kind: 'refused',
          label: `${refusal.ask} · refused`,
          lines: [
            refusal.reason ?? 'No attempt named a reason',
            ...(refusal.within
              ? [`Owns x ${refusal.within.x0}..${refusal.within.x1}, z ${refusal.within.z0}..${refusal.within.z1}`]
              : []),
            'The game refuses this site; the map draws what was composed before it.',
          ],
          rect: refusal.rect,
        },
      ]
    : [];
  const fills = (model.composition?.fills ?? []).flatMap((fill) => [
    ...fill.cells
      .filter(({ outcome }) => outcome === 'crowded')
      .map(
        ({ column, row, rect, template, refusal: cellRefusal }): NotPlaced => ({
          kind: 'crowded',
          label: `${fill.ask} ${column},${row} · ${template ?? 'building'} crowded`,
          lines: [cellRefusal?.reason ?? 'No attempt named a reason'],
          rect: cellRefusal?.rect ?? rect,
        }),
      ),
    ...fill.rows.filter(({ asked, placed }) => placed < asked).map((row) => rowShortfall(fill, row)),
  ]);
  return [...refused, ...fills];
};
