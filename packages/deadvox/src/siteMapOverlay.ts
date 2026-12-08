// The map's vector layer: the built layout's tracks and footprints, labelled and coloured by what placed them. Why the
// map reads the composer's own record: `docs/review-map.md`, "Destinations".
import { buildingBounds } from '@skelly/engine/terrain';
import { type BuildingOrigin, buildingSource, type FillRowId, type SiteComposition } from '@skelly/engine/world';
import type { SiteMapModel } from './siteMapModel.ts';

/** On-map text: grid, building and player labels, sized for reading at a glance over the terrain. */
export const LABEL_PX = 20;
export const labelFont = `${LABEL_PX}px system-ui, sans-serif`;

/** Where the map stands on screen: its zoom in pixels per metre, and a metre point's screen point. */
export interface OverlayView {
  scale: number;
  point: (x: number, z: number) => [number, number];
}

/** Colours for value classes, in the order the fill rows name their pools; past the last colour they repeat. Why by
 * order: `docs/review-map.md`, "Destinations". */
const CLASS_COLOURS = ['#e3a36f', '#e6cd63', '#9fcb78', '#6fb6c6', '#a08fd6', '#d690bd', '#c9b48f', '#8fb7a0'];
/** A footprint with no value class: a place ask's, or one of a layout drawn as authored. */
const PLAIN_COLOUR = '#e8dfc4';
const TRANSITION_COLOUR = '#a7a39a';

interface LegendEntry {
  colour: string;
  label: string;
}

const rowName = (fillRow: FillRowId): string => (fillRow === 'rest' ? 'rest' : `mix[${fillRow}]`);

/** Each value class once, in the order the fills' rows first name it, with every row that draws from it. */
const valueClasses = (composition: SiteComposition): Map<string, { colour: string; rows: string[] }> => {
  const classes = new Map<string, { colour: string; rows: string[] }>();
  for (const fill of composition.fills) {
    for (const { fillRow, pool } of fill.rows) {
      const known = classes.get(pool);
      const row = `${fill.ask} ${rowName(fillRow)}`;
      if (known) {
        known.rows.push(row);
      } else {
        classes.set(pool, { colour: CLASS_COLOURS[classes.size % CLASS_COLOURS.length]!, rows: [row] });
      }
    }
  }
  return classes;
};

/** The legend for a composed site's footprints; none for a layout drawn as authored. */
export const destinationLegend = (composition: SiteComposition | undefined): LegendEntry[] => {
  if (!composition) {
    return [];
  }
  const classes = [...valueClasses(composition)].map(([pool, { colour, rows }]) => ({
    colour,
    label: `${pool} · ${rows.join(', ')}`,
  }));
  return [
    { colour: PLAIN_COLOUR, label: 'Place ask' },
    ...classes,
    ...(composition.buildings.some(({ role }) => role === 'transition')
      ? [{ colour: TRANSITION_COLOUR, label: 'Road transition' }]
      : []),
  ];
};

/** What placed a footprint, which heads its label, and its value class when it has one. */
const originLines = (origin: BuildingOrigin | undefined): { ask: string; valueClass?: string } => {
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

const fillOf = (origin: BuildingOrigin | undefined, classes: ReturnType<typeof valueClasses> | undefined): string => {
  switch (origin?.role) {
    case 'cell':
      return classes?.get(origin.pool)?.colour ?? PLAIN_COLOUR;
    case 'transition':
      return TRANSITION_COLOUR;
    default:
      return PLAIN_COLOUR;
  }
};

export const drawTracks = (ctx: CanvasRenderingContext2D, model: SiteMapModel, view: OverlayView) => {
  for (const track of model.layout?.tracks ?? []) {
    ctx.beginPath();
    track.points.forEach(([x, z], index) => {
      const [sx, sy] = view.point(x, z);
      if (index === 0) {
        ctx.moveTo(sx, sy);
      } else {
        ctx.lineTo(sx, sy);
      }
    });
    ctx.strokeStyle = track.surface === 'asphalt' ? '#303735d9' : '#735f3dd9';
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
  const { registry } = model.content;
  const classes = model.composition && valueClasses(model.composition);
  model.layout?.buildings.forEach((building, index) => {
    const source = buildingSource(registry, building);
    if (!source) {
      return;
    }
    const origin = model.composition?.buildings[index];
    const rect = buildingBounds(building, source.definition.size);
    const [x, y] = view.point(rect.x0, rect.z0);
    const w = (rect.x1 - rect.x0) * view.scale;
    const h = (rect.z1 - rect.z0) * view.scale;
    ctx.fillStyle = `${fillOf(origin, classes)}d9`;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#252d2b';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x, y, w, h);
    if (view.scale >= 0.7 && w > LABEL_PX * 2.4 && linesFitting(h) > 0) {
      const { ask, valueClass } = originLines(origin);
      const brief = source.kind === 'assembly' ? source.definition.brief : undefined;
      const kind = [building.template, building.style, brief && `brief ${brief}`].filter(Boolean).join(' · ');
      drawLabel(
        ctx,
        [ask, kind, valueClass].filter((line): line is string => Boolean(line)),
        [x, y],
        [w, h],
      );
    }
  });
};
