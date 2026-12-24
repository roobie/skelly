// The map's vector layer: the built site's roads, tracks and footprints, labelled and coloured by what placed them.
// Why the map reads the placer's own record: `docs/review-map.md`, "Destinations".
import { BLOCK_SIZE, type SiteComposition } from '@skelly/engine/world';
import { type MapAnchor, type MapBuilding, mapBuildings, valueClasses } from './siteMapInspect.ts';
import type { MapOrigin, SiteMapModel } from './siteMapModel.ts';
import type { MapLayer } from './siteMapUrl.ts';

/** On-map text: grid, building and player labels, sized for reading at a glance over the terrain. */
export const LABEL_PX = 20;
export const labelFont = `${LABEL_PX}px system-ui, sans-serif`;

/** The map's metre grid: a line every minor step, drawn stronger every major step. */
export const GRID_MINOR_METRES = 10;
export const GRID_MAJOR_METRES = 50;

/**
 * The grid's axis labels stand in gutters left of and above the map, beside a tick on their line, so no label covers
 * the map's edges.
 */
export const AXIS_LABEL_COLOUR = '#202822';
export const AXIS_TICK_PX = 6;
export const AXIS_PAD_PX = 6;
/** Label spacings the axes step through as the map zooms out, each a multiple of the major grid step. */
const AXIS_STEPS_METRES = [50, 100, 250, 500, 1000, 2500, 5000];

/** The finest label spacing at which axis labels `labelPx` long clear their neighbours by a label's height. */
export const axisLabelStep = (scale: number, labelPx: number): number =>
  AXIS_STEPS_METRES.find((step) => step * scale >= labelPx + LABEL_PX) ?? AXIS_STEPS_METRES.at(-1)!;

/** Where the map stands on screen: its zoom in pixels per metre, and a metre point's screen point. */
export interface OverlayView {
  scale: number;
  point: (x: number, z: number) => [number, number];
}

/** Colours for value classes, in the order the fill rows name their pools; past the last colour they repeat. Why by
 * order: `docs/review-map.md`, "Destinations". */
const CLASS_COLOURS = ['#e3a36f', '#e6cd63', '#9fcb78', '#6fb6c6', '#a08fd6', '#d690bd', '#c9b48f', '#8fb7a0'];
/** A footprint with no value class: a place ask's, a compound's building, or one of a site with no composition. */
const PLAIN_COLOUR = '#e8dfc4';
/** A compound's perimeter, its outline and its gates. */
const PERIMETER_COLOUR = '#4a4f57';
const GATE_COLOUR = '#f2f2f2';
const TRANSITION_COLOUR = '#a7a39a';

export interface LegendEntry {
  colour: string;
  label: string;
}

/** Each value class's colour, by its place in the order the fill rows name their pools. */
export const valueClassColours = (composition: SiteComposition | undefined): Map<string, string> =>
  new Map(
    [...(composition ? valueClasses(composition).keys() : [])].map((pool, index) => [
      pool,
      CLASS_COLOURS[index % CLASS_COLOURS.length]!,
    ]),
  );

/** What the seed could not place: a crowded cell's outline and footprint, or a refused ask's candidate. */
const FAILURE_COLOUR = '#c62828';

/**
 * The legend for a composed site's footprints, naming the failure colour when the map draws a failure; none for a
 * site with no composition.
 */
export const destinationLegend = (composition: SiteComposition | undefined, failuresDrawn: boolean): LegendEntry[] => {
  if (!composition) {
    return [];
  }
  const colours = valueClassColours(composition);
  const classes = [...valueClasses(composition)].map(([pool, rows]) => ({
    colour: colours.get(pool)!,
    label: `${pool} · ${rows.join(', ')}`,
  }));
  return [
    { colour: PLAIN_COLOUR, label: composition.compounds.length > 0 ? 'Place ask, or compound building' : 'Place ask' },
    ...(composition.compounds.length > 0
      ? [{ colour: PERIMETER_COLOUR, label: 'Compound: its outline and perimeter; its gates in white' }]
      : []),
    ...classes,
    ...(composition.buildings.some(({ role }) => role === 'transition')
      ? [{ colour: TRANSITION_COLOUR, label: 'Road transition' }]
      : []),
    ...(failuresDrawn
      ? [{ colour: FAILURE_COLOUR, label: 'Not placed: a crowded or short cell, dashed, or a refused ask' }]
      : []),
  ];
};

const fillOf = (origin: MapOrigin | undefined, colours: ReadonlyMap<string, string>): string => {
  switch (origin?.role) {
    case 'cell':
      return colours.get(origin.pool) ?? PLAIN_COLOUR;
    case 'transition':
      return TRANSITION_COLOUR;
    case 'compound':
      return origin.part === 'perimeter' || origin.part === 'gate' ? PERIMETER_COLOUR : PLAIN_COLOUR;
    default:
      return PLAIN_COLOUR;
  }
};

/** A published road's or track's colour by the block it is made of: any asphalt dark, anything else earthen. */
const surfaceColour = (surface: string): string => (surface.endsWith('asphalt') ? '#303735d9' : '#735f3dd9');

/** The roads and tracks the site publishes: a road's rectangle paved, a track along its centre line. */
export const drawTracks = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  const cartography = model.layout?.cartography ?? [];
  // One path per surface, so crossing roads pave their crossing once rather than darken it.
  const roads = new Map<string, Path2D>();
  for (const feature of cartography) {
    if (feature.kind === 'road') {
      const { x0, z0, x1, z1 } = feature.bounds;
      const [sx, sy] = view.point(x0, z0);
      const path = roads.get(feature.surface) ?? new Path2D();
      path.rect(sx, sy, (x1 - x0) * view.scale, (z1 - z0) * view.scale);
      roads.set(feature.surface, path);
    }
  }
  for (const [surface, path] of roads) {
    ctx.fillStyle = surfaceColour(surface);
    ctx.fill(path);
  }
  for (const track of cartography) {
    if (track.kind !== 'track') {
      continue;
    }
    ctx.beginPath();
    track.points.forEach(([x, z], index) => {
      const [sx, sy] = view.point(x, z);
      if (index === 0) {
        ctx.moveTo(sx, sy);
      } else {
        ctx.lineTo(sx, sy);
      }
    });
    ctx.strokeStyle = surfaceColour(track.surface);
    ctx.lineWidth = Math.max(1, track.width * view.scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#f4f1e777';
    ctx.lineWidth = Math.max(0.6, Math.min(1.2, track.width * view.scale * 0.08));
    ctx.stroke();
  }
};

const LINE_PX = LABEL_PX * 1.4;
/** How many label lines a footprint this many pixels tall has room for. */
const linesFitting = (h: number): number => Math.floor((h - 4) / LINE_PX);

/** Writes as many of the label's lines as the footprint has room for, one dark band per line. */
const drawLabel = (
  ctx: CanvasRenderingContext2D,
  lines: readonly string[],
  [x, y]: [number, number],
  [w, h]: [number, number],
) => {
  ctx.font = labelFont;
  lines.slice(0, linesFitting(h)).forEach((line, index) => {
    const top = y + 2 + index * LINE_PX;
    const textWidth = ctx.measureText(line).width;
    ctx.fillStyle = '#18211de8';
    ctx.fillRect(x + 2, top, Math.min(w - 4, textWidth + 16), LINE_PX);
    ctx.fillStyle = '#fbf8ed';
    ctx.fillText(line, x + 10, top + LABEL_PX * 1.15, Math.max(0, w - 16));
  });
};

/** Each footprint filled with its value class's colour, labelled once the zoom leaves room for words. */
export const drawBuildings = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  const colours = valueClassColours(model.composition);
  for (const { rect, origin, ask, kind, valueClass } of mapBuildings(model)) {
    const [x, y] = view.point(rect.x0, rect.z0);
    const w = (rect.x1 - rect.x0) * view.scale;
    const h = (rect.z1 - rect.z0) * view.scale;
    ctx.fillStyle = `${fillOf(origin, colours)}d9`;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#252d2b';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x, y, w, h);
    const perimeter = origin?.role === 'compound' && origin.part !== 'building';
    if (!perimeter && view.scale >= 0.7 && w > LABEL_PX * 2.4 && linesFitting(h) > 0) {
      drawLabel(
        ctx,
        [ask, kind, valueClass].filter((line): line is string => Boolean(line)),
        [x, y],
        [w, h],
      );
    }
  }
};

/**
 * Each compound's outline, dashed beneath its footprints, and each of its gates as a white bar across its opening, so
 * the review sees where the perimeter lets the player in.
 */
export const drawCompounds = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  for (const { rect, gates } of model.composition?.compounds ?? []) {
    ctx.strokeStyle = PERIMETER_COLOUR;
    ctx.lineWidth = 2;
    dashedRect(ctx, view, rect, [8, 6]);
    for (const gate of gates) {
      drawGate(ctx, view, gate);
    }
  }
};

/** A compound's gate as a white bar across its opening, along the edge it faces out of. */
const drawGate = (
  ctx: CanvasRenderingContext2D,
  view: OverlayView,
  { at, side, widthMetres }: SiteComposition['compounds'][number]['gates'][number],
) => {
  const half = widthMetres / 2;
  const [dx, dz] = side === 'n' || side === 's' ? [half, 0] : [0, half];
  const [ax, ay] = view.point(at[0] - dx, at[1] - dz);
  const [bx, by] = view.point(at[0] + dx, at[1] + dz);
  ctx.strokeStyle = GATE_COLOUR;
  ctx.lineWidth = Math.max(3, view.scale);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
};

/** Rings a destination the review picked, so the card beside the map points at one footprint. */
export const drawPicked = (ctx: CanvasRenderingContext2D, rect: MapBuilding['rect'], view: OverlayView) => {
  const [x, y] = view.point(rect.x0, rect.z0);
  ctx.strokeStyle = '#d52f26';
  ctx.lineWidth = 3;
  ctx.strokeRect(x - 3, y - 3, (rect.x1 - rect.x0) * view.scale + 6, (rect.z1 - rect.z0) * view.scale + 6);
};

const FOUND_COLOUR = '#e8a317';

/** Rings every destination a search found and numbers it by its rank from the start, nearest first. */
export const drawFound = (ctx: CanvasRenderingContext2D, rects: readonly MapBuilding['rect'][], view: OverlayView) => {
  ctx.lineWidth = 3;
  rects.forEach((rect, rank) => {
    const [x, y] = view.point(rect.x0, rect.z0);
    ctx.strokeStyle = FOUND_COLOUR;
    ctx.strokeRect(x - 2, y - 2, (rect.x1 - rect.x0) * view.scale + 4, (rect.z1 - rect.z0) * view.scale + 4);
    ctx.font = labelFont;
    ctx.fillStyle = '#17201d';
    ctx.fillText(String(rank + 1), x + 4, y + 14);
  });
};

type FillOutcome = SiteComposition['fills'][number]['cells'][number]['outcome'];

const OUTCOME_COLOURS: Record<FillOutcome, string> = {
  placed: '#3f8f4a',
  held: '#6f62b8',
  open: '#b5ad93',
  crowded: '#d0402c',
  short: '#d98a26',
};
const RING_COLOUR = '#1d3b52';
const ANCHOR_COLOUR = '#1f4e79';
const WAVE_ENTRY_COLOUR = '#c2185b';
const ROAMING_COLOUR = '#7b2d9b';
const LAYOUT_ACTOR_COLOUR = '#0d47a1';
const MARKER_COLOUR = '#e65100';
/** Metres between distance rings. */
const RING_METRES = 100;

/** What each layer draws, named once for its switch and its legend swatches. */
export const LAYER_LEGEND: Record<MapLayer, { label: string; swatches: LegendEntry[] }> = {
  cover: { label: 'Baseline cover', swatches: [] },
  grid: {
    label: 'Fill cells',
    swatches: [
      { colour: OUTCOME_COLOURS.placed, label: 'placed' },
      { colour: OUTCOME_COLOURS.held, label: 'held by a place or compound ask' },
      { colour: OUTCOME_COLOURS.open, label: 'left open' },
      { colour: OUTCOME_COLOURS.crowded, label: 'crowded' },
      { colour: OUTCOME_COLOURS.short, label: 'short: its pool ran out' },
    ],
  },
  rings: {
    label: 'Distance rings',
    swatches: [{ colour: RING_COLOUR, label: `every ${RING_METRES} m from the start` }],
  },
  anchors: {
    label: 'Anchors',
    swatches: [
      { colour: ANCHOR_COLOUR, label: 'anchor, by kind' },
      { colour: WAVE_ENTRY_COLOUR, label: 'wave entry; hover for its releases' },
    ],
  },
  roaming: {
    label: 'Roaming groups',
    swatches: [{ colour: ROAMING_COLOUR, label: 'start, with its member count or fewest–most' }],
  },
  occupants: {
    label: 'Occupants',
    swatches: [
      {
        colour: LAYOUT_ACTOR_COLOUR,
        label: "layout actors: a fill row's or a compound yard's occupants, or a city's street actors",
      },
      { colour: MARKER_COLOUR, label: 'building spawn markers' },
    ],
  },
};

const fillRect = (ctx: CanvasRenderingContext2D, view: OverlayView, rect: MapBuilding['rect'], colour: string) => {
  const [x, y] = view.point(rect.x0, rect.z0);
  const w = (rect.x1 - rect.x0) * view.scale;
  const h = (rect.z1 - rect.z0) * view.scale;
  ctx.fillStyle = `${colour}55`;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = `${colour}cc`;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
};

/** Each fill cell shaded by what became of it, beneath the footprints. */
export const drawCellGrid = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  for (const fill of model.composition?.fills ?? []) {
    for (const { rect, outcome } of fill.cells) {
      fillRect(ctx, view, rect, OUTCOME_COLOURS[outcome]);
    }
  }
};

const smallLabel = (ctx: CanvasRenderingContext2D, text: string, [x, y]: [number, number], colour: string) => {
  ctx.font = labelFont;
  const { width } = ctx.measureText(text);
  ctx.fillStyle = '#f4f1e7e0';
  ctx.fillRect(x - 4, y - LABEL_PX, width + 8, LABEL_PX * 1.3);
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y);
};

/** Rings around the player's start every hundred metres, out to the map's farthest corner. */
export const drawRings = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  const start = model.layout?.player?.position;
  if (!start) {
    return;
  }
  const [sx, , sz] = start;
  const { minX, maxX, minZ, maxZ } = model.bounds;
  const reach = Math.max(...[minX, maxX].flatMap((x) => [minZ, maxZ].map((z) => Math.hypot(x - sx, z - sz))));
  const [cx, cy] = view.point(sx, sz);
  ctx.strokeStyle = `${RING_COLOUR}b0`;
  ctx.lineWidth = 1.5;
  for (let radius = RING_METRES; radius <= reach; radius += RING_METRES) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * view.scale, 0, Math.PI * 2);
    ctx.stroke();
    smallLabel(ctx, `${radius} m`, [cx + 4, cy - radius * view.scale - 4], RING_COLOUR);
  }
};

/** How near, in screen pixels, a pointer must come to a point marker to hover it. */
export const MARKER_HOVER_PX = 10;

/** Anchors by kind, a wave entry ringed in its own colour. */
export const drawAnchors = (ctx: CanvasRenderingContext2D, anchors: readonly MapAnchor[], view: OverlayView) => {
  for (const { id, kind, x, z, waveEntry } of anchors) {
    const [px, py] = view.point(x, z);
    const colour = waveEntry ? WAVE_ENTRY_COLOUR : ANCHOR_COLOUR;
    ctx.beginPath();
    ctx.moveTo(px, py - 9);
    ctx.lineTo(px + 9, py);
    ctx.lineTo(px, py + 9);
    ctx.lineTo(px - 9, py);
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.strokeStyle = '#fff8e7';
    ctx.lineWidth = 2;
    ctx.stroke();
    smallLabel(ctx, `${id} · ${kind}`, [px + 12, py + 6], colour);
  }
};

/** The roaming groups at their starts, with the member range they draw from. */
export const drawRoaming = (
  ctx: CanvasRenderingContext2D,
  model: Pick<SiteMapModel, 'layout' | 'bounds'>,
  view: OverlayView,
) => {
  // The map is clipped to its own bounds, which end before the canvas does when the whole site is in view.
  const rightEdge = Math.min(ctx.canvas.clientWidth, view.point(model.bounds.maxX, model.bounds.minZ)[0]);
  for (const { id, position, members } of model.layout?.hordes ?? []) {
    const [px, py] = view.point(position[0], position[2]);
    ctx.beginPath();
    ctx.arc(px, py, 8, 0, Math.PI * 2);
    ctx.fillStyle = ROAMING_COLOUR;
    ctx.fill();
    ctx.strokeStyle = '#fff8e7';
    ctx.lineWidth = 2;
    ctx.stroke();
    const size =
      members === undefined
        ? 'settlement horde size'
        : `${typeof members === 'number' ? members : `${members[0]}–${members[1]}`} members`;
    const text = `${id} · ${size}`;
    ctx.font = labelFont;
    const { width } = ctx.measureText(text);
    // A label that would run off the map goes left of its dot, or the member count at its end is lost.
    const x = px + 12 + width > rightEdge ? px - 12 - width : px + 12;
    smallLabel(ctx, text, [x, py + 6], ROAMING_COLOUR);
  }
};

/** The actors the site starts with: a layout's own as dots, building markers as squares. */
export const drawOccupants = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  for (const { spawn, building } of model.inspection?.actorSpawns ?? []) {
    const [px, py] = view.point(spawn.pos[0] * BLOCK_SIZE, spawn.pos[2] * BLOCK_SIZE);
    ctx.beginPath();
    if (building === undefined) {
      ctx.arc(px, py, 4, 0, Math.PI * 2);
    } else {
      ctx.rect(px - 3.5, py - 3.5, 7, 7);
    }
    ctx.fillStyle = building === undefined ? LAYOUT_ACTOR_COLOUR : MARKER_COLOUR;
    ctx.fill();
    ctx.strokeStyle = '#fff8e7';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
};

const dashedRect = (ctx: CanvasRenderingContext2D, view: OverlayView, rect: MapBuilding['rect'], dash: number[]) => {
  const [x, y] = view.point(rect.x0, rect.z0);
  ctx.setLineDash(dash);
  ctx.strokeRect(x, y, (rect.x1 - rect.x0) * view.scale, (rect.z1 - rect.z0) * view.scale);
  ctx.setLineDash([]);
};

/**
 * What the seed did not place, always drawn so nothing is silently missing: each crowded cell outlined with the
 * footprint it last refused, each short cell outlined, and a refused ask's rectangle with its last candidate filled,
 * when it had one, under its label.
 */
export const drawFailures = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  ctx.strokeStyle = FAILURE_COLOUR;
  ctx.lineWidth = 2;
  for (const fill of model.composition?.fills ?? []) {
    for (const { rect, outcome, refusal } of fill.cells) {
      if (outcome === 'crowded' || outcome === 'short') {
        dashedRect(ctx, view, rect, [6, 4]);
      }
      if (outcome === 'crowded' && refusal) {
        dashedRect(ctx, view, refusal.rect, [2, 3]);
      }
    }
  }
  if (model.refusal) {
    drawRefusal(ctx, model.refusal, model.layout?.bounds, view);
  }
};

/** A refused ask: its rectangle dashed, its last candidate filled when it had one, and its label. */
const drawRefusal = (
  ctx: CanvasRenderingContext2D,
  refusal: NonNullable<SiteMapModel['refusal']>,
  bounds: MapBuilding['rect'] | undefined,
  view: OverlayView,
) => {
  ctx.lineWidth = 2.5;
  if (refusal.within) {
    dashedRect(ctx, view, refusal.within, [10, 5]);
  }
  if (refusal.rect) {
    fillRect(ctx, view, refusal.rect, FAILURE_COLOUR);
  }
  // A compound that found no free cell had no candidate, so its label stands at the site's corner, over no footprint.
  const corner = refusal.rect ?? refusal.within ?? bounds;
  if (corner) {
    const [x, y] = view.point(corner.x0, corner.z0);
    smallLabel(ctx, `${refusal.ask} refused`, [x, y - 6], FAILURE_COLOUR);
  }
};
