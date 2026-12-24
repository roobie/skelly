import type { StartupContent } from '@skelly/engine/packs';
import { randomSeed } from '@skelly/engine/session';
import { BLOCK_SIZE, CHUNK, compassBearing, GENERATED_SITES } from '@skelly/engine/world';
import { MAP_SEED_ACTIONS, MAP_SLICE_ACTIONS, mapPageKeys } from '@skelly/presentation/input';
import { type SiteMapView, siteMapRasterToWorld, siteMapWorldToRaster } from '@skelly/presentation/siteMap';
import { CONTENT_COMPILE_EVENT } from './contentCompileEvent.ts';
import { inputBindings, keyboardInput } from './product/input.ts';
import { productModIntake } from './product/mods.ts';
import { coverLines, coverSwatches, onLayout } from './siteMapCover.ts';
import { debugGameHref } from './siteMapGameLink.ts';
import {
  anchorCardLines,
  cardLines,
  type Destination,
  destinationAt,
  destinations,
  listedDestinations,
  type MapAnchor,
  mapAnchors,
  type NotPlaced,
  notPlaced,
  whereFromStart,
} from './siteMapInspect.ts';
import { type SiteMapBounds, type SiteMapModel, siteMapContent, siteMapGrid, siteMapModel } from './siteMapModel.ts';
import {
  AXIS_LABEL_COLOUR,
  AXIS_PAD_PX,
  AXIS_TICK_PX,
  axisLabelStep,
  destinationLegend,
  drawAnchors,
  drawBuildings,
  drawCellGrid,
  drawCompounds,
  drawFailures,
  drawFound,
  drawOccupants,
  drawPicked,
  drawRings,
  drawRoaming,
  drawTracks,
  GRID_MAJOR_METRES,
  GRID_MINOR_METRES,
  LABEL_PX,
  LAYER_LEGEND,
  labelFont,
  MARKER_HOVER_PX,
  type OverlayView,
  valueClassColours,
} from './siteMapOverlay.ts';
import { type MapRender, mapColumns, renderCover, renderMap } from './siteMapRender.ts';
import { buildReport } from './siteMapReport.ts';
import { renderReport } from './siteMapReportView.ts';
import { searchPanel } from './siteMapSearchPanel.ts';
import { manifestSections, unavailableSections } from './siteMapStock.ts';
import { sweepPanel } from './siteMapSweepPanel.ts';
import { MAP_LAYERS, type MapLayer, parseSeed, readSiteMapUrl, type SiteMapState, siteMapHref } from './siteMapUrl.ts';

const stage = document.querySelector<HTMLElement>('#stage')!;
const canvas = document.querySelector<HTMLCanvasElement>('#map')!;
const context = canvas.getContext('2d', { alpha: false })!;
const status = document.querySelector<HTMLElement>('#map-status')!;
const coverStatus = document.querySelector<HTMLElement>('#cover-progress')!;
const pointPanel = document.querySelector<HTMLElement>('#point')!;
const label = document.querySelector<HTMLElement>('#map-label')!;
const errorPanel = document.querySelector<HTMLElement>('#error')!;
const sliceReadout = document.querySelector<HTMLElement>('#slice')!;
const surfaceButton = document.querySelector<HTMLButtonElement>('#slice-surface')!;
const seedReadout = document.querySelector<HTMLElement>('#seed')!;
const seedInput = document.querySelector<HTMLInputElement>('#seed-input')!;
const sitePicker = document.querySelector<HTMLSelectElement>('#site')!;
const siteFixed = document.querySelector<HTMLElement>('#site-fixed')!;
const viewButtons = document.querySelectorAll<HTMLButtonElement>('[data-view]');
const legend = document.querySelector<HTMLElement>('#legend')!;
const legendPanel = document.querySelector<HTMLElement>('#legend-panel')!;
const destinationList = document.querySelector<HTMLElement>('#destinations')!;
const card = document.querySelector<HTMLElement>('#card')!;
const layerList = document.querySelector<HTMLElement>('#layers')!;
inputBindings.setDebugRun();

interface Viewport {
  x: number;
  y: number;
  scale: number;
  fitScale: number;
}

/** One model's renders. Its controller aborts them all when another model replaces it. */
interface Generation {
  readonly model: SiteMapModel;
  readonly destinations: readonly Destination[];
  readonly notPlaced: readonly NotPlaced[];
  readonly anchors: readonly MapAnchor[];
  readonly controller: AbortController;
  surface?: MapRender;
  cover?: HTMLCanvasElement;
  sampling?: { controller: AbortController; preview?: HTMLCanvasElement; percent?: number } | undefined;
  /** Block-grid y of the highest ground in the map; stepping starts below it. */
  surfaceTopBlock: number;
  readonly slices: Map<number, MapRender>;
  /** Block-grid ceiling of the shown slice; undefined is the surface. */
  slice: number | undefined;
  shown?: MapRender;
  settling: boolean;
}

let state = readSiteMapUrl(new URLSearchParams(globalThis.location.search));
const { overlay } = state;
let contentCache: { key: string; content: StartupContent } | undefined;
let generation: Generation | undefined;
/** The cut the user asked for; it outlives a seed or site change. */
let wantedSlice: number | undefined;
let view: SiteMapView = state.view;
let viewport: Viewport | undefined;
let selected: { x: number; y: number; z: number } | undefined;
/** The destination the hover card shows, so moving within one footprint keeps its card. */
let hoveredCard: { generation: Generation; key: string } | undefined;
/** The layers switched on, as the URL names them. */
let layers = new Set<MapLayer>(state.layers);
/** The destination whose card is pinned in the selected-ground panel. */
let picked: Destination | undefined;
/** The destinations the last search found, nearest to the start first; the shown map's only. */
let found: readonly Destination[] = [];
let drag:
  | { pointerId: number; startX: number; startY: number; viewX: number; viewY: number; moved: boolean }
  | undefined;
let pixelRatio = 1;
let frameHandle = 0;

/**
 * What stops the map, kept apart because they clear apart: a compile failure until the next compile succeeds, a map
 * the state cannot build only when one builds, so a later compile never hides a map that still fails.
 */
const errors: { compile: string | undefined; build: string | undefined } = { compile: undefined, build: undefined };

const showErrors = () => {
  const lines = [errors.build, errors.compile && `Content compile failed: ${errors.compile}`].filter(
    (line): line is string => line !== undefined,
  );
  errorPanel.hidden = lines.length === 0;
  errorPanel.textContent = lines.join('\n');
};

const logError = (error: unknown) => {
  // biome-ignore lint/suspicious/noConsole: the panel shows only the message; the console keeps the stack and cause.
  console.error(error);
};

const showBuildError = (error: unknown) => {
  logError(error);
  errors.build = error instanceof Error ? error.message : String(error);
  showErrors();
};

/** A new seed reuses the selected content; only a new selection, or new content, selects again. */
const contentFor = (next: SiteMapState): StartupContent => {
  const key = JSON.stringify([next.mods, next.startMod]);
  if (contentCache?.key !== key) {
    contentCache = { key, content: siteMapContent(productModIntake, next) };
  }
  return contentCache.content;
};

const boundsSize = (bounds: SiteMapBounds) => ({ width: bounds.maxX - bounds.minX, height: bounds.maxZ - bounds.minZ });

const eastingText = (x: number) => `E ${x} m`;
const northingText = (z: number) => `N ${-z} m`;

/** The widest label an axis can show; the longest numbers stand at the major lines nearest its ends. */
const widestLabel = (text: (metres: number) => string, min: number, max: number): number => {
  context.font = labelFont;
  const ends = [Math.ceil(min / GRID_MAJOR_METRES), Math.floor(max / GRID_MAJOR_METRES)];
  return Math.max(...ends.map((line) => context.measureText(text(line * GRID_MAJOR_METRES)).width));
};

/** The canvas area the map is drawn in, in CSS pixels: right of and below the gutters its axis labels stand in. */
interface Plot {
  left: number;
  top: number;
  width: number;
  height: number;
}

const plotArea = (model: SiteMapModel): Plot => {
  const rect = canvas.getBoundingClientRect();
  const { minZ, maxZ } = model.bounds;
  const left = Math.ceil(widestLabel(northingText, minZ, maxZ)) + AXIS_PAD_PX * 2 + AXIS_TICK_PX;
  const top = Math.ceil(LABEL_PX * 1.2) + AXIS_PAD_PX * 2 + AXIS_TICK_PX;
  return { left, top, width: Math.max(1, rect.width - left), height: Math.max(1, rect.height - top) };
};

const inPlot = (plot: Plot, x: number, y: number) =>
  x >= plot.left && x < plot.left + plot.width && y >= plot.top && y < plot.top + plot.height;

const sliceLabel = (slice: number | undefined): string =>
  slice === undefined ? 'SURFACE' : `SLICE · y ${((slice + 1) * BLOCK_SIZE).toFixed(1)} m`;

const updateLabel = () => {
  if (!generation) {
    return;
  }
  const { model, slice } = generation;
  const site = model.config.site.toUpperCase();
  if (overlay) {
    label.textContent = `${site} · REVIEW MAP`;
  } else {
    const viewName = view === 'topographic' ? 'TOPOGRAPHIC' : 'BLOCK COLOURS';
    label.textContent = `${site} · ${viewName} · ${sliceLabel(slice)}`;
  }
  sliceReadout.textContent =
    slice === undefined
      ? 'Surface view'
      : `Cut at y ${((slice + 1) * BLOCK_SIZE).toFixed(1)} m · everything above is left out`;
  surfaceButton.disabled = slice === undefined;
};

const siteOption = (site: string) => {
  const option = document.createElement('option');
  option.value = site;
  option.textContent = site;
  return option;
};

const siteGroup = (name: string, sites: Iterable<string>) => {
  const group = document.createElement('optgroup');
  group.label = name;
  group.append(...[...sites].sort().map(siteOption));
  return group;
};

const cardElements = (lines: readonly string[]): HTMLElement[] =>
  lines.map((line, index) => {
    const element = document.createElement(index === 0 ? 'strong' : 'div');
    element.textContent = line;
    return element;
  });

/** A value class's sub-heading in the destination list, with the swatch its footprints are filled with. */
const classHeading = (pool: string, colour: string | undefined): HTMLElement => {
  const heading = document.createElement('h4');
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = colour ?? 'transparent';
  heading.append(swatch, pool);
  return heading;
};

const destinationRow = (destination: Destination): HTMLElement => {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'destination';
  row.dataset.ask = destination.ask;
  row.dataset.template = destination.template;
  row.textContent = destination.fromStart
    ? `${destination.template} · ${whereFromStart(destination.fromStart)}`
    : destination.template;
  row.title = destination.ask;
  row.addEventListener('click', () => {
    selected = undefined;
    zoomTo(destination.rect);
    pin(destination, []);
  });
  return row;
};

/** A "Not placed" row: it zooms to the footprint that was refused, when there is one, and pins what went wrong. */
const notPlacedRow = (entry: NotPlaced): HTMLElement => {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = `destination not-placed ${entry.kind}`;
  row.dataset.notPlaced = entry.kind;
  row.textContent = entry.label;
  row.addEventListener('click', () => {
    selected = undefined;
    if (entry.rect) {
      zoomTo(entry.rect);
    }
    pin(undefined, cardElements([entry.label, ...entry.lines]));
  });
  return row;
};

/**
 * The asks the seed does not stand, last in the list so nothing is silently missing: the refusal that stops the
 * site, then crowded cells and short rows as warnings, since the game still builds a site with those, then the
 * compounds the seed did not draw.
 */
const notPlacedGroup = (entries: readonly NotPlaced[]): HTMLElement[] => {
  if (entries.length === 0) {
    return [];
  }
  const heading = document.createElement('h3');
  heading.textContent = 'Not placed';
  const refusals = entries.filter(({ kind }) => kind === 'refused');
  const absent = entries.filter(({ kind }) => kind === 'absent');
  const warnings = entries.filter(({ kind }) => kind === 'crowded' || kind === 'short');
  const subheading = (text: string) => {
    const element = document.createElement('h4');
    element.textContent = text;
    return element;
  };
  return [
    heading,
    ...(refusals.length > 0 ? [subheading('Refused'), ...refusals.map(notPlacedRow)] : []),
    ...(warnings.length > 0 ? [subheading('Warnings'), ...warnings.map(notPlacedRow)] : []),
    ...(absent.length > 0 ? [subheading('Absent this run'), ...absent.map(notPlacedRow)] : []),
  ];
};

/**
 * Lists the shown site's destinations under their asks and, within a fill, under each value class, then what was not
 * placed; a row zooms to its footprint and pins its card.
 */
const showDestinations = (model: SiteMapModel, all: readonly Destination[], missing: readonly NotPlaced[]) => {
  const list = listedDestinations(all);
  document.documentElement.dataset.destinations = String(list.length);
  document.documentElement.dataset.notPlaced = String(missing.length);
  const colours = valueClassColours(model.composition);
  let previous: Destination | undefined;
  destinationList.replaceChildren(
    ...list.flatMap((destination) => {
      const { group, pool } = destination;
      const newGroup = group !== previous?.group;
      const headings: HTMLElement[] = [];
      if (newGroup) {
        headings.push(document.createElement('h3'));
        headings[0]!.textContent = group;
      }
      if (pool !== undefined && (newGroup || pool !== previous?.pool)) {
        headings.push(classHeading(pool, colours.get(pool)));
      }
      previous = destination;
      return [...headings, destinationRow(destination)];
    }),
    ...notPlacedGroup(missing),
  );
};

/** Names each footprint colour of the shown site and lists its destinations; hidden for a site with neither. */
const showLegend = (model: SiteMapModel, list: readonly Destination[], missing: readonly NotPlaced[]) => {
  const entries = destinationLegend(
    model.composition,
    missing.some(({ rect }) => rect !== undefined),
  );
  legendPanel.hidden = entries.length === 0 && list.length === 0 && missing.length === 0;
  showDestinations(model, list, missing);
  legend.replaceChildren(
    ...entries.map(({ colour, label: text }) => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = colour;
      item.append(swatch, text);
      return item;
    }),
  );
};

/** Lists the sites the shown content defines; a start mod fixes the site, so the list is shown but not offered. */
const updateWorldControls = (model: SiteMapModel) => {
  const { registry } = model.content;
  seedReadout.textContent = `${model.config.seed} · ${model.config.site}`;
  seedInput.value = String(model.config.seed);
  document.documentElement.dataset.seed = String(model.config.seed);
  document.documentElement.dataset.site = model.config.site;
  sitePicker.replaceChildren(
    siteGroup('Scenarios', registry.scenarios.keys()),
    siteGroup('Layouts', registry.layouts.keys()),
    siteGroup('Generated', GENERATED_SITES),
  );
  sitePicker.value = model.config.site;
  const fixed = state.startMod !== undefined;
  sitePicker.disabled = fixed;
  siteFixed.hidden = !fixed;
};

const fitToBounds = () => {
  if (!generation) {
    return;
  }
  const plot = plotArea(generation.model);
  const { width, height } = boundsSize(generation.model.bounds);
  const fitScale = Math.min(plot.width / width, plot.height / height);
  viewport = {
    fitScale,
    scale: fitScale,
    x: plot.left + (plot.width - width * fitScale) / 2,
    y: plot.top + (plot.height - height * fitScale) / 2,
  };
  draw();
};

/** Margin around a destination the list zooms to, so its yard and neighbours show. */
const ZOOM_MARGIN_METRES = 12;

/** The zoom range from a quarter of the fitted scale to 24 times it. */
const clampScale = ({ fitScale }: Viewport, scale: number): number =>
  Math.max(fitScale * 0.25, Math.min(fitScale * 24, scale));

function zoomTo(footprint: Destination['rect']) {
  if (!(generation && viewport)) {
    return;
  }
  const { model } = generation;
  const plot = plotArea(model);
  const width = footprint.x1 - footprint.x0 + ZOOM_MARGIN_METRES * 2;
  const height = footprint.z1 - footprint.z0 + ZOOM_MARGIN_METRES * 2;
  const scale = clampScale(viewport, Math.min(plot.width / width, plot.height / height));
  viewport.scale = scale;
  viewport.x = plot.left + plot.width / 2 - ((footprint.x0 + footprint.x1) / 2 - model.bounds.minX) * scale;
  viewport.y = plot.top + plot.height / 2 - ((footprint.z0 + footprint.z1) / 2 - model.bounds.minZ) * scale;
  rememberViewport();
  draw();
}

/**
 * Keeps the view on the same ground when the next model's bounds differ, so stepping seeds of a composed site compares
 * the same place; equal bounds leave the viewport untouched.
 */
const rebaseViewport = (previous: SiteMapBounds, next: SiteMapModel) => {
  if (!viewport) {
    return;
  }
  const plot = plotArea(next);
  const { bounds } = next;
  const { width, height } = boundsSize(bounds);
  viewport.x += (bounds.minX - previous.minX) * viewport.scale;
  viewport.y += (bounds.minZ - previous.minZ) * viewport.scale;
  viewport.fitScale = Math.min(plot.width / width, plot.height / height);
};

const resize = () => {
  const rect = canvas.getBoundingClientRect();
  pixelRatio = Math.min(2, globalThis.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(rect.width * pixelRatio));
  canvas.height = Math.max(1, Math.round(rect.height * pixelRatio));
  if (generation && !viewport) {
    fitToBounds();
  } else {
    draw();
  }
};

const screenPoint = (model: SiteMapModel, x: number, z: number): [number, number] => {
  const rasterPoint = siteMapWorldToRaster(x, z, siteMapGrid(model));
  return [
    viewport!.x + rasterPoint.column * BLOCK_SIZE * viewport!.scale,
    viewport!.y + rasterPoint.row * BLOCK_SIZE * viewport!.scale,
  ];
};

/** The ground the plot shows, within the map's bounds. */
const visibleBounds = (model: SiteMapModel, plot: Plot): SiteMapBounds => {
  const v = viewport!;
  const { bounds } = model;
  return {
    minX: Math.max(bounds.minX, bounds.minX + (plot.left - v.x) / v.scale),
    maxX: Math.min(bounds.maxX, bounds.minX + (plot.left + plot.width - v.x) / v.scale),
    minZ: Math.max(bounds.minZ, bounds.minZ + (plot.top - v.y) / v.scale),
    maxZ: Math.min(bounds.maxZ, bounds.minZ + (plot.top + plot.height - v.y) / v.scale),
  };
};

const gridLine = (ctx: CanvasRenderingContext2D, major: boolean, from: [number, number], to: [number, number]) => {
  ctx.strokeStyle = major ? '#27332d75' : '#27332d36';
  ctx.lineWidth = major ? 0.8 : 0.45;
  ctx.beginPath();
  ctx.moveTo(...from);
  ctx.lineTo(...to);
  ctx.stroke();
};

const drawGrid = (ctx: CanvasRenderingContext2D, model: SiteMapModel, area: SiteMapBounds) => {
  const [left, top] = screenPoint(model, area.minX, area.minZ);
  const [right, bottom] = screenPoint(model, area.maxX, area.maxZ);
  for (let x = Math.ceil(area.minX / GRID_MINOR_METRES) * GRID_MINOR_METRES; x <= area.maxX; x += GRID_MINOR_METRES) {
    const [sx] = screenPoint(model, x, area.minZ);
    gridLine(ctx, x % GRID_MAJOR_METRES === 0, [sx, top], [sx, bottom]);
  }
  for (let z = Math.ceil(area.minZ / GRID_MINOR_METRES) * GRID_MINOR_METRES; z <= area.maxZ; z += GRID_MINOR_METRES) {
    const [, sy] = screenPoint(model, area.minX, z);
    gridLine(ctx, z % GRID_MAJOR_METRES === 0, [left, sy], [right, sy]);
  }
};

/**
 * Labels grid lines beside the map's left and top edges, or the gutters' edges once the map is panned under them,
 * spaced so neighbours clear each other. An easting label may overhang into the corner, which no northing label
 * reaches; a label that would overhang its axis's far end is left out, not shifted off its line.
 */
const drawAxes = (ctx: CanvasRenderingContext2D, model: SiteMapModel, plot: Plot, area: SiteMapBounds) => {
  const v = viewport!;
  const { bounds } = model;
  const step = axisLabelStep(v.scale, widestLabel(eastingText, bounds.minX, bounds.maxX));
  const mapLeft = Math.max(plot.left, v.x);
  const mapTop = Math.max(plot.top, v.y);
  ctx.font = labelFont;
  ctx.fillStyle = AXIS_LABEL_COLOUR;
  ctx.strokeStyle = AXIS_LABEL_COLOUR;
  ctx.lineWidth = 1;
  ctx.textBaseline = 'middle';
  const tick = (from: [number, number], to: [number, number]) => {
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...to);
    ctx.stroke();
  };
  ctx.textAlign = 'center';
  const eastingY = mapTop - AXIS_TICK_PX - (plot.top - AXIS_TICK_PX) / 2;
  for (let x = Math.ceil(area.minX / step) * step; x <= area.maxX; x += step) {
    const [sx] = screenPoint(model, x, area.minZ);
    const text = eastingText(x);
    if (sx + ctx.measureText(text).width / 2 <= plot.left + plot.width) {
      tick([sx, mapTop - AXIS_TICK_PX], [sx, mapTop]);
      ctx.fillText(text, sx, eastingY);
    }
  }
  ctx.textAlign = 'right';
  const northingX = mapLeft - AXIS_TICK_PX - AXIS_PAD_PX;
  const halfHeight = LABEL_PX * 0.6;
  for (let z = Math.ceil(area.minZ / step) * step; z <= area.maxZ; z += step) {
    const [, sy] = screenPoint(model, area.minX, z);
    if (sy - halfHeight >= mapTop && sy + halfHeight <= plot.top + plot.height) {
      tick([mapLeft - AXIS_TICK_PX, sy], [mapLeft, sy]);
      ctx.fillText(northingText(z), northingX, sy);
    }
  }
};

const drawLayout = (ctx: CanvasRenderingContext2D, model: SiteMapModel, anchors: readonly MapAnchor[]) => {
  const { layout } = model;
  if (!layout) {
    return;
  }
  const v = viewport!;
  const { width, height } = boundsSize(model.bounds);
  ctx.save();
  ctx.beginPath();
  ctx.rect(v.x, v.y, width * v.scale, height * v.scale);
  ctx.clip();
  const overlayView: OverlayView = { scale: v.scale, point: (x, z) => screenPoint(model, x, z) };
  if (layers.has('grid')) {
    drawCellGrid(ctx, model, overlayView);
  }
  drawTracks(ctx, model, overlayView);
  drawCompounds(ctx, model, overlayView);
  drawBuildings(ctx, model, overlayView);
  if (layers.has('rings')) {
    drawRings(ctx, model, overlayView);
  }
  if (layers.has('occupants')) {
    drawOccupants(ctx, model, overlayView);
  }
  if (layers.has('roaming')) {
    drawRoaming(ctx, model, overlayView);
  }
  if (layers.has('anchors')) {
    drawAnchors(ctx, anchors, overlayView);
  }
  drawFailures(ctx, model, overlayView);
  ctx.strokeStyle = '#15201b';
  ctx.lineWidth = 1.5;
  const [left, top] = screenPoint(model, layout.bounds.x0, layout.bounds.z0);
  ctx.strokeRect(
    left,
    top,
    (layout.bounds.x1 - layout.bounds.x0) * v.scale,
    (layout.bounds.z1 - layout.bounds.z0) * v.scale,
  );
  ctx.restore();
};

const drawPlayer = (ctx: CanvasRenderingContext2D, model: SiteMapModel) => {
  const player = overlay?.player;
  if (!(player && Number.isFinite(player.x) && Number.isFinite(player.z))) {
    return;
  }
  const [x, y] = screenPoint(model, player.x, player.z);
  const yaw = Number.isFinite(player.yaw) ? player.yaw : 0;
  const bearing = compassBearing(yaw) * (Math.PI / 180);
  const dx = Math.sin(bearing);
  const dy = -Math.cos(bearing);
  ctx.beginPath();
  ctx.moveTo(x + dx * 14, y + dy * 14);
  ctx.lineTo(x - dx * 9 - dy * 7, y - dy * 9 + dx * 7);
  ctx.lineTo(x - dx * 9 + dy * 7, y - dy * 9 - dx * 7);
  ctx.closePath();
  ctx.fillStyle = '#d52f26';
  ctx.fill();
  ctx.strokeStyle = '#fff8e7';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#fff8e7';
  ctx.font = labelFont;
  ctx.fillText(`Player · ${Math.round(compassBearing(yaw))}°`, x + 16, y - 16);
};

const drawCover = (current: Generation, v: Viewport, width: number, height: number) => {
  const { sampling, cover, model } = current;
  delete canvas.dataset.coverSeed;
  delete canvas.dataset.coverPreview;
  coverStatus.textContent = '';
  if (!layers.has('cover') || current.slice !== undefined) {
    return;
  }
  const raster = cover ?? sampling?.preview;
  if (sampling) {
    coverStatus.textContent = raster ? `Dots: cover samples · Exact cover ${sampling.percent}%` : 'Sampling cover…';
  }
  if (!raster) {
    return;
  }
  context.imageSmoothingEnabled = false;
  context.drawImage(raster, v.x, v.y, width * v.scale, height * v.scale);
  if (cover) {
    canvas.dataset.coverSeed = String(model.config.seed);
  } else {
    canvas.dataset.coverPreview = String(model.config.seed);
  }
};

/** Draws the layout at once and the terrain when its render lands, so a new seed's footprints show before its ground. */
const draw = () => {
  if (!(generation && viewport)) {
    return;
  }
  cancelAnimationFrame(frameHandle);
  frameHandle = requestAnimationFrame(() => {
    const { model, shown, anchors } = generation!;
    const v = viewport!;
    const rect = canvas.getBoundingClientRect();
    const plot = plotArea(model);
    const area = visibleBounds(model, plot);
    const { width, height } = boundsSize(model.bounds);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.fillStyle = '#c6cec3';
    context.fillRect(0, 0, rect.width, rect.height);
    context.save();
    drawAxes(context, model, plot, area);
    context.restore();
    context.save();
    context.beginPath();
    context.rect(plot.left, plot.top, plot.width, plot.height);
    context.clip();
    if (shown) {
      context.imageSmoothingEnabled = view === 'topographic';
      context.drawImage(shown.raster[view], v.x, v.y, width * v.scale, height * v.scale);
    }
    drawCover(generation!, v, width, height);
    drawGrid(context, model, area);
    drawLayout(context, model, anchors);
    if (found.length > 0) {
      drawFound(
        context,
        found.map((hit) => hit.rect),
        { scale: v.scale, point: (x, z) => screenPoint(model, x, z) },
      );
    }
    if (picked) {
      drawPicked(context, picked.rect, { scale: v.scale, point: (x, z) => screenPoint(model, x, z) });
    }
    drawPlayer(context, model);
    if (selected) {
      const [x, y] = screenPoint(model, selected.x, selected.z);
      context.strokeStyle = '#fef8e5';
      context.lineWidth = 2;
      context.beginPath();
      context.arc(x, y, 7, 0, Math.PI * 2);
      context.moveTo(x - 12, y);
      context.lineTo(x + 12, y);
      context.moveTo(x, y - 12);
      context.lineTo(x, y + 12);
      context.stroke();
    }
    context.restore();
  });
};

const clearSelection = () => {
  selected = undefined;
  picked = undefined;
  const prompt = Object.assign(document.createElement('div'), { textContent: 'Click a point on the map.' });
  pointPanel.replaceChildren(prompt, ...(generation ? manifestElements(generation, undefined) : []));
};

/**
 * Opens the report in a tab of its own: the tab first, while the click still counts as a user's, and only then the
 * report, whose first read of a whole site's stock can take a while. The tab holds a snapshot, so it outlives the map.
 */
const openReport = (current: Generation, covered: readonly Destination[], note: HTMLElement) => {
  const tab = window.open('', '_blank');
  if (tab === null) {
    note.textContent = 'The browser blocked the new tab.';
    return;
  }
  note.textContent = '';
  const { seed, site } = current.model.config;
  renderReport(tab.document, buildReport(current.model, covered, { seed, site }));
};

const reportButton = (current: Generation, destination: Destination | undefined): HTMLElement => {
  const wrap = document.createElement('div');
  const button = Object.assign(document.createElement('button'), {
    type: 'button',
    id: 'open-report',
    textContent: destination === undefined ? 'Open site loot report' : 'Open loot report',
  });
  const note = document.createElement('div');
  button.addEventListener('click', () =>
    openReport(current, destination === undefined ? current.destinations : [destination], note),
  );
  wrap.append(button, note);
  return wrap;
};

/** A pinned destination's stock and possible actor loot, read when it is pinned and never on hover. */
const manifestElements = (current: Generation, destination: Destination | undefined): HTMLElement[] => [
  reportButton(current, destination),
  ...(destination === undefined
    ? unavailableSections(current.model.stock)
    : manifestSections(current.model, destination)
  ).map(({ heading, lines }) => {
    const section = document.createElement('section');
    section.className = 'manifest';
    const title = document.createElement('h4');
    title.textContent = heading;
    section.append(title, ...lines.map((line) => Object.assign(document.createElement('div'), { textContent: line })));
    return section;
  }),
];

/**
 * Pins a destination's card and manifest above what else the panel shows of the clicked ground. With no destination
 * the ground leads, and only the reason a site shows no stock follows it.
 */
function pin(destination: Destination | undefined, ground: readonly HTMLElement[]) {
  picked = destination;
  const manifest = generation ? manifestElements(generation, destination) : [];
  const pinnedCard = generation && destination ? cardElements(cardLines(generation.model, destination)) : [];
  pointPanel.replaceChildren(...(destination ? [...pinnedCard, ...manifest, ...ground] : [...ground, ...manifest]));
  draw();
}

/** Where the user is looking, so the columns there are generated first. */
const focusOf = (model: SiteMapModel): { x: number; z: number } => {
  if (!viewport) {
    const { bounds } = model;
    return overlay?.player ?? { x: (bounds.minX + bounds.maxX) / 2, z: (bounds.minZ + bounds.maxZ) / 2 };
  }
  const plot = plotArea(model);
  return {
    x: model.bounds.minX + (plot.left + plot.width / 2 - viewport.x) / viewport.scale,
    z: model.bounds.minZ + (plot.top + plot.height / 2 - viewport.y) / viewport.scale,
  };
};

const render = (current: Generation, ceilingY: number | undefined): Promise<MapRender> =>
  renderMap({
    model: current.model,
    ceilingY,
    focus: focusOf(current.model),
    columns: mapColumns(current.model.content.registry),
    signal: current.controller.signal,
    report: (text) => {
      if (current === generation) {
        status.textContent = text;
      }
    },
  });

/** Shows the wanted cut, then any cut asked for while it rendered. */
const settleNextSlice = async (current: Generation): Promise<void> => {
  if (current.slice === wantedSlice) {
    return;
  }
  const next = wantedSlice;
  let shown = next === undefined ? current.surface : current.slices.get(next);
  if (!shown) {
    shown = await render(current, next);
    current.slices.set(next!, shown);
  }
  current.shown = shown;
  current.slice = next;
  card.hidden = true;
  syncCover(current);
  clearSelection();
  updateLabel();
  draw();
  await settleNextSlice(current);
};

/** Settles one cut at a time; a step asked for while one renders is picked up when it lands. */
const settleSlice = async (current: Generation): Promise<void> => {
  if (current.settling || !current.surface) {
    return;
  }
  current.settling = true;
  try {
    await settleNextSlice(current);
  } finally {
    current.settling = false;
  }
};

/** The abort that replaced a map is no failure; any other error is, though only the current map's reaches the panel. */
const settleFailed = (current: Generation, error: unknown) => {
  if (error === current.controller.signal.reason) {
    return;
  }
  if (current.controller.signal.aborted) {
    logError(error);
    return;
  }
  showBuildError(error);
  status.textContent = 'Map generation failed';
};

const syncCover = (current: Generation) => {
  const cover = current.model.inspection?.cover;
  if (!(cover && layers.has('cover')) || current.slice !== undefined) {
    current.sampling?.controller.abort();
    current.sampling = undefined;
    return;
  }
  if (current.cover || current.sampling) {
    return;
  }
  const sampling: NonNullable<Generation['sampling']> = { controller: new AbortController() };
  current.sampling = sampling;
  const signal = AbortSignal.any([current.controller.signal, sampling.controller.signal]);
  renderCover(current.model, cover, signal, (preview, percent) => {
    sampling.preview = preview;
    sampling.percent = percent;
    draw();
  })
    .then((raster) => {
      if (signal.aborted) {
        return;
      }
      current.cover = raster;
      current.sampling = undefined;
      draw();
    })
    .catch((error: unknown) => {
      if (signal.aborted) {
        return;
      }
      current.sampling = undefined;
      draw();
      settleFailed(current, error);
    });
};

/** Steps the cut height; stepping up past the highest ground, or the surface key, returns to the surface. */
const showSlice = (target: number | undefined) => {
  const top = generation?.surfaceTopBlock ?? Number.POSITIVE_INFINITY;
  wantedSlice = target !== undefined && target >= top ? undefined : target;
  const current = generation;
  if (current) {
    settleSlice(current).catch((error: unknown) => settleFailed(current, error));
  }
};

const stepSlice = (blocks: number) => {
  if (!generation) {
    return;
  }
  const { model, surfaceTopBlock } = generation;
  showSlice(Math.max(model.config.scale.minCy * CHUNK, (wantedSlice ?? surfaceTopBlock) + blocks));
};

const renderSurface = async (current: Generation) => {
  try {
    const surface = await render(current, undefined);
    current.surface = surface;
    current.shown = surface;
    current.surfaceTopBlock = Math.floor(
      surface.heights.reduce((top, value) => Math.max(top, value), Number.NEGATIVE_INFINITY) / BLOCK_SIZE,
    );
    draw();
    if (wantedSlice !== undefined && wantedSlice >= current.surfaceTopBlock) {
      wantedSlice = undefined;
    }
    await settleSlice(current);
    document.documentElement.dataset.ready = 'true';
  } catch (error) {
    settleFailed(current, error);
  }
};

/** Where the view is, kept in each history entry, so Back and a reload come back to the same ground. */
interface SavedViewport {
  x: number;
  y: number;
  scale: number;
}

const savedViewport = (entry: unknown): SavedViewport | undefined => {
  const saved = (entry as { viewport?: Partial<SavedViewport> } | null)?.viewport;
  return saved && [saved.x, saved.y, saved.scale].every(Number.isFinite) ? (saved as SavedViewport) : undefined;
};

const historyEntry = () => (viewport ? { viewport: { x: viewport.x, y: viewport.y, scale: viewport.scale } } : null);

let rememberHandle: ReturnType<typeof setTimeout> | undefined;
/** Saves the view into the current history entry once panning or zooming pauses; browsers throttle history writes. */
const rememberViewport = () => {
  clearTimeout(rememberHandle);
  rememberHandle = setTimeout(() => globalThis.history.replaceState(historyEntry(), ''), 300);
};

/**
 * How the next map is placed: fitted, as for another site; kept on the same ground, as for another seed of the same
 * site; or restored from a history entry.
 */
type Placement = 'fit' | 'rebase' | SavedViewport;

const place = (placement: Placement, previous: SiteMapBounds | undefined, next: SiteMapModel) => {
  if (placement === 'rebase' && previous && viewport) {
    rebaseViewport(previous, next);
    draw();
    return;
  }
  viewport = undefined;
  resize();
  if (typeof placement === 'object' && viewport) {
    Object.assign(viewport, placement);
    draw();
  }
};

/**
 * Shows `next`, aborting the renders of what it replaces. A state the content cannot build is reported and leaves the
 * last good map in place, so a mistyped site or a broken content edit costs nothing already drawn. Returns whether
 * `next` is now shown.
 */
/** Builds `next`; `nextLayers` are the layers it opens with, so cover it does not ask for is never started. */
const show = (next: SiteMapState, placement: Placement, nextLayers: readonly MapLayer[] = [...layers]): boolean => {
  let model: SiteMapModel;
  try {
    model = siteMapModel(contentFor(next), next);
  } catch (error) {
    showBuildError(error);
    return false;
  }
  // A refused site still draws, as far as it was composed, under the reason the game refuses it.
  errors.build = model.refusal?.message;
  showErrors();
  const previous = generation;
  previous?.controller.abort(new DOMException('Replaced by another map', 'AbortError'));
  state = next;
  layers = new Set(nextLayers);
  generation = {
    model,
    destinations: destinations(model),
    notPlaced: notPlaced(model),
    anchors: mapAnchors(model),
    controller: new AbortController(),
    surfaceTopBlock: Number.POSITIVE_INFINITY,
    slices: new Map(),
    slice: undefined,
    settling: false,
  };
  delete document.documentElement.dataset.ready;
  // A card for the last seed's building would describe ground that has changed under the pointer.
  card.hidden = true;
  hoveredCard = undefined;
  place(placement, previous?.model.bounds, model);
  clearSelection();
  updateWorldControls(model);
  sweep.shown({
    state: next,
    composed: model.composition !== undefined,
    site: model,
    colours: valueClassColours(model.composition),
  });
  showLegend(model, generation.destinations, generation.notPlaced);
  const cover = model.inspection?.cover;
  coverLegend.replaceChildren(...(cover ? coverSwatches(cover).map(layerSwatch) : []));
  syncCover(generation);
  search.shown(next.needs);
  updateLabel();
  void renderSurface(generation);
  return true;
};

/** Moves to another seed or site as a new history entry, so Back returns to the last one. */
const navigate = (change: { seed?: number; site?: string }) => {
  const next = { ...state, ...change };
  const href = siteMapHref(globalThis.location.href, change);
  // The entry left behind keeps its view as it is now, even mid-pause, so Back returns to it.
  clearTimeout(rememberHandle);
  globalThis.history.replaceState(historyEntry(), '');
  if (show(next, next.site === state.site ? 'rebase' : 'fit')) {
    globalThis.history.pushState(historyEntry(), '', href);
  }
};

const stepSeed = (delta: number) => navigate({ seed: (state.seed + delta) | 0 });

const search = searchPanel({
  current: () => generation,
  highlight: (list) => {
    found = list;
    draw();
  },
  open: (destination) => {
    selected = undefined;
    zoomTo(destination.rect);
    pin(destination, []);
  },
});

const sweep = sweepPanel({
  openSeed: (seed) => navigate({ seed }),
  seedHref: (seed) => siteMapHref(globalThis.location.href, { seed }),
  rememberRange: (range) => {
    state = { ...state, sweep: range };
    globalThis.history.replaceState(historyEntry(), '', siteMapHref(globalThis.location.href, { sweep: range }));
  },
});

/** Switches on the given layers, with their boxes checked to match; a card it showed may describe a hidden layer. */
const showLayers = (next: readonly MapLayer[]) => {
  layers = new Set(next);
  if (generation) {
    syncCover(generation);
  }
  for (const box of layerBoxes) {
    box.checked = layers.has(box.value as MapLayer);
  }
  card.hidden = true;
  hoveredCard = undefined;
  draw();
};

/** Shows `next` as the view, with its button pressed and the label naming it. */
const showView = (next: SiteMapView) => {
  view = next;
  for (const button of viewButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  updateLabel();
  draw();
};

/** The ground point under a pointer on the canvas; none in the axis gutters, where the map is not drawn. */
const worldAt = (model: SiteMapModel, v: Viewport, clientX: number, clientY: number) => {
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  if (!inPlot(plotArea(model), x, y)) {
    return;
  }
  return { x: model.bounds.minX + (x - v.x) / v.scale, z: model.bounds.minZ + (y - v.y) / v.scale };
};

const cellAt = (model: SiteMapModel, worldX: number, worldZ: number) => {
  const { bounds, width, height } = model;
  if (worldX < bounds.minX || worldX >= bounds.maxX || worldZ < bounds.minZ || worldZ >= bounds.maxZ) {
    return;
  }
  const grid = siteMapGrid(model);
  const rasterPoint = siteMapWorldToRaster(worldX, worldZ, grid);
  const column = Math.min(width - 1, Math.floor(rasterPoint.column));
  const row = Math.min(height - 1, Math.floor(rasterPoint.row));
  return { ...siteMapRasterToWorld(column + 0.5, row + 0.5, grid), index: column + row * width };
};

const selectAt = (clientX: number, clientY: number) => {
  const shown = generation?.shown;
  if (!(generation && viewport && shown)) {
    return;
  }
  const { model } = generation;
  const point = worldAt(model, viewport, clientX, clientY);
  const cell = point && cellAt(model, point.x, point.z);
  if (!cell) {
    return;
  }
  const { x, z } = cell;
  const y = shown.heights[cell.index]!;
  selected = { x, y, z };
  const position = document.createElement('div');
  position.textContent = `x ${x.toFixed(1)} m · y ${y.toFixed(1)} m · z ${z.toFixed(1)} m`;
  const ground: HTMLElement[] = [position];
  if (!overlay && model.start) {
    const link = document.createElement('a');
    link.href = debugGameHref(globalThis.location.href, { start: model.start, seed: model.config.seed }, { x, z });
    link.textContent = 'Open a fresh debug game here';
    link.target = '_blank';
    link.rel = 'noopener';
    ground.push(link);
  }
  pin(destinationAt(generation.destinations, point.x, point.z), ground);
};

/** The shown anchor whose marker is under the pointer, when the anchors layer is on. */
const anchorAt = (current: Generation, clientX: number, clientY: number): MapAnchor | undefined => {
  if (!(layers.has('anchors') && viewport && worldAt(current.model, viewport, clientX, clientY))) {
    return undefined;
  }
  const rect = canvas.getBoundingClientRect();
  return current.anchors.find(({ x, z }) => {
    const [px, py] = screenPoint(current.model, x, z);
    return Math.hypot(px - (clientX - rect.left), py - (clientY - rect.top)) <= MARKER_HOVER_PX;
  });
};

/** What the pointer hovers: an anchor's marker before the footprint beneath it. */
const hoveredAt = (current: Generation, clientX: number, clientY: number) => {
  const anchor = anchorAt(current, clientX, clientY);
  if (anchor) {
    return { key: `anchor:${anchor.id}`, lines: () => anchorCardLines(anchor) };
  }
  const ground = viewport && worldAt(current.model, viewport, clientX, clientY);
  const destination = ground && destinationAt(current.destinations, ground.x, ground.z);
  if (destination) {
    return { key: `building:${destination.index}`, lines: () => cardLines(current.model, destination) };
  }
  const cover = current.model.inspection?.cover;
  if (!(ground && cover) || current.slice !== undefined) {
    return;
  }
  const cell = cellAt(current.model, ground.x, ground.z);
  if (!(cell && onLayout(cover, cell.x, cell.z))) {
    return;
  }
  return { key: `cover:${cell.index}`, lines: () => coverLines(cover, cell.x, cell.z) };
};

/** Shows the card of what is under the pointer beside it; a click pins a destination's. */
const hoverAt = (clientX: number, clientY: number) => {
  const current = generation;
  const hovered = current && hoveredAt(current, clientX, clientY);
  card.hidden = !hovered;
  if (!(current && hovered)) {
    return;
  }
  // A destination's card reads the site's loot, so a card is built once per thing hovered, not on every move.
  if (hoveredCard?.generation !== current || hoveredCard.key !== hovered.key) {
    card.replaceChildren(...cardElements(hovered.lines()));
    hoveredCard = { generation: current, key: hovered.key };
  }
  const area = stage.getBoundingClientRect();
  const left = clientX - area.left + 16;
  card.style.left = `${Math.min(left, area.width - card.offsetWidth - 8)}px`;
  card.style.top = `${Math.min(clientY - area.top + 16, area.height - card.offsetHeight - 8)}px`;
};

type KeyEventLike = Parameters<NonNullable<typeof globalThis.onkeydown>>[0];

const pageActions: Record<(typeof MAP_SLICE_ACTIONS)[number] | (typeof MAP_SEED_ACTIONS)[number], () => void> = {
  'debug.map-slice-surface': () => showSlice(undefined),
  'debug.map-slice-down': () => stepSlice(-1),
  'debug.map-slice-up': () => stepSlice(1),
  'debug.map-seed-previous': () => stepSeed(-1),
  'debug.map-seed-next': () => stepSeed(1),
};

/** Over the game the seed is the run's, so the overlay owns only the slice keys and the rest go to the game. */
const pageKeys = mapPageKeys(
  keyboardInput,
  overlay ? MAP_SLICE_ACTIONS : [...MAP_SLICE_ACTIONS, ...MAP_SEED_ACTIONS],
  (action) => pageActions[action](),
);

globalThis.onblur = () => pageKeys.blurred();
document.onvisibilitychange = () => pageKeys.visibilityChanged();

/** The map owns its keys, so a taken key is not forwarded to the game. */
const pageKey = (event: KeyEventLike): boolean => {
  const taken = pageKeys.down(event);
  if (taken) {
    event.preventDefault();
  }
  return taken;
};

/** Keys typed into a field are text, not map commands. */
const isTyping = (event: KeyEventLike) =>
  event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;

const [downLabel, upLabel, surfaceLabel] = MAP_SLICE_ACTIONS.map((action) => inputBindings.label(action));
document.querySelector('#slice-keys')!.textContent =
  `${downLabel} and ${upLabel} step the cut; ${surfaceLabel} returns to the surface.`;

if (overlay) {
  document.body.classList.add('map-overlay');
  const requestClose = () =>
    globalThis.parent.postMessage({ type: 'skelly-review-map-close' }, globalThis.location.origin);
  const forwardKey = (event: KeyEventLike, phase: 'down' | 'up') => {
    event.preventDefault();
    globalThis.parent.postMessage(
      {
        type: 'skelly-review-map-key',
        phase,
        code: event.code,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        repeat: event.repeat,
        isComposing: event.isComposing,
      },
      globalThis.location.origin,
    );
  };
  document.querySelector<HTMLButtonElement>('#close')!.addEventListener('click', requestClose);
  document.querySelector<HTMLElement>('#hint')!.textContent =
    'Drag to pan · wheel to zoom · hover a footprint for its card · click to pin it · Esc to close';
  globalThis.onkeydown = (event) => {
    if (!pageKey(event)) {
      forwardKey(event, 'down');
    }
  };
  globalThis.onkeyup = (event) => {
    if (!pageKeys.up(event)) {
      forwardKey(event, 'up');
    }
  };
} else {
  const [previousLabel, nextLabel] = MAP_SEED_ACTIONS.map((action) => inputBindings.label(action));
  document.querySelector('#seed-keys')!.textContent = `${previousLabel} and ${nextLabel} step the seed.`;
  globalThis.onkeydown = (event) => {
    if (!isTyping(event)) {
      pageKey(event);
    }
  };
  globalThis.onkeyup = (event) => {
    pageKeys.up(event);
  };
  document.querySelector('#seed-previous')!.addEventListener('click', () => stepSeed(-1));
  document.querySelector('#seed-next')!.addEventListener('click', () => stepSeed(1));
  document.querySelector('#seed-random')!.addEventListener('click', () => navigate({ seed: randomSeed() }));
  document.querySelector<HTMLFormElement>('#seed-form')!.addEventListener('submit', (event) => {
    event.preventDefault();
    const seed = parseSeed(seedInput.value);
    if (seed === undefined) {
      errors.build = `A seed is a whole number from ${-(2 ** 31)} to ${2 ** 31 - 1}`;
      showErrors();
      return;
    }
    navigate({ seed });
  });
  sitePicker.addEventListener('change', () => navigate({ site: sitePicker.value }));
  globalThis.addEventListener('popstate', (event) => {
    const next = readSiteMapUrl(new URLSearchParams(globalThis.location.search));
    const shownHref = siteMapHref(globalThis.location.href, {
      seed: state.seed,
      site: state.site,
      view,
      layers: [...layers],
      sweep: state.sweep && 'refused' in state.sweep ? undefined : state.sweep,
    });
    if (show(next, savedViewport(event.state) ?? (next.site === state.site ? 'rebase' : 'fit'), next.layers)) {
      showView(next.view);
      showLayers(next.layers);
    } else {
      // The entry cannot be built, so the address goes back to the map still shown.
      globalThis.history.replaceState(historyEntry(), '', shownHref);
    }
  });
}

canvas.addEventListener('pointerdown', (event) => {
  if (!viewport || event.button !== 0) {
    return;
  }
  canvas.setPointerCapture(event.pointerId);
  drag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    viewX: viewport.x,
    viewY: viewport.y,
    moved: false,
  };
});
canvas.addEventListener('pointermove', (event) => {
  if (!drag) {
    hoverAt(event.clientX, event.clientY);
  }
  if (!(drag && viewport) || drag.pointerId !== event.pointerId) {
    return;
  }
  card.hidden = true;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  drag.moved ||= Math.hypot(dx, dy) > 4;
  if (drag.moved) {
    viewport.x = drag.viewX + dx;
    viewport.y = drag.viewY + dy;
    canvas.classList.add('dragging');
    draw();
  }
});
canvas.addEventListener('pointerup', (event) => {
  if (!drag || drag.pointerId !== event.pointerId) {
    return;
  }
  if (drag.moved) {
    rememberViewport();
  } else {
    selectAt(event.clientX, event.clientY);
  }
  drag = undefined;
  canvas.classList.remove('dragging');
});
canvas.addEventListener('pointerleave', () => {
  card.hidden = true;
});
canvas.addEventListener('pointercancel', () => {
  drag = undefined;
  canvas.classList.remove('dragging');
});
canvas.addEventListener(
  'wheel',
  (event) => {
    if (!(viewport && generation)) {
      return;
    }
    event.preventDefault();
    const { bounds } = generation.model;
    const rect = canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const anchor = siteMapRasterToWorld(
      (sx - viewport.x) / (viewport.scale * BLOCK_SIZE),
      (sy - viewport.y) / (viewport.scale * BLOCK_SIZE),
      siteMapGrid(generation.model),
    );
    const nextScale = clampScale(viewport, viewport.scale * Math.exp(-event.deltaY * 0.001));
    viewport.scale = nextScale;
    viewport.x = sx - (anchor.x - bounds.minX) * nextScale;
    viewport.y = sy - (anchor.z - bounds.minZ) * nextScale;
    rememberViewport();
    draw();
  },
  { passive: false },
);

const coverLegend = document.createElement('ul');
const layerSwatch = ({ colour, label: swatchLabel }: { colour: string; label: string }) => {
  const item = document.createElement('li');
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = colour;
  item.append(swatch, swatchLabel);
  return item;
};

const rememberDisplay = (change: Partial<Pick<SiteMapState, 'view' | 'layers'>>) => {
  globalThis.history.replaceState(historyEntry(), '', siteMapHref(globalThis.location.href, change));
  sweep.refreshLinks();
};

/** One switch per layer, with the swatches its legend names. */
const layerBoxes = MAP_LAYERS.map((layer) => {
  const { label: text, swatches } = LAYER_LEGEND[layer];
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = layer;
  box.checked = layers.has(layer);
  box.addEventListener('change', () => {
    showLayers(layerBoxes.filter(({ checked }) => checked).map(({ value }) => value as MapLayer));
    rememberDisplay({ layers: [...layers] });
  });
  const name = document.createElement('label');
  name.append(box, ` ${text}`);
  const legendItems = layer === 'cover' ? coverLegend : document.createElement('ul');
  legendItems.className = 'layer-legend';
  legendItems.append(...swatches.map(layerSwatch));
  layerList.append(name, legendItems);
  return box;
});

for (const button of viewButtons) {
  button.setAttribute('aria-pressed', String(button.dataset.view === view));
  button.addEventListener('click', () => {
    showView(button.dataset.view as SiteMapView);
    rememberDisplay({ view });
  });
}
document.querySelector<HTMLButtonElement>('#fit')!.addEventListener('click', () => {
  fitToBounds();
  rememberViewport();
});
document.querySelector<HTMLButtonElement>('#slice-down')!.addEventListener('click', () => stepSlice(-1));
document.querySelector<HTMLButtonElement>('#slice-up')!.addEventListener('click', () => stepSlice(1));
surfaceButton.addEventListener('click', () => showSlice(undefined));
globalThis.addEventListener('resize', resize);

// A reload, such as the one a content recompile brings, keeps the view the entry saved.
if (!show(state, savedViewport(globalThis.history.state) ?? 'fit')) {
  status.textContent = 'Map generation failed';
}

if (import.meta.hot) {
  // Rewritten content restarts the dev server, which reloads this page; a reload keeps the seed, site and view.
  import.meta.hot.on(CONTENT_COMPILE_EVENT, (event) => {
    if (event.phase === 'started') {
      status.textContent = 'Recompiling content…';
    } else if (event.phase === 'failed') {
      // biome-ignore lint/suspicious/noConsole: a compile failure belongs beside the page's other errors in the console.
      console.error(`Content compile failed: ${event.message}`);
      errors.compile = event.message;
      showErrors();
      status.textContent = 'Content compile failed · showing the last good map';
    } else {
      errors.compile = undefined;
      showErrors();
      status.textContent = `Content recompiled · ${event.changed} output(s) changed`;
    }
  });
}
