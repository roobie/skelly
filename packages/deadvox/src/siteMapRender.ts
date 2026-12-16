import { blockColors, type Registry } from '@skelly/engine/content';
import { graphicsTuningOf, lookDefaultsOf } from '@skelly/engine/look';
import {
  BLOCK_SIZE,
  CHUNK,
  type Chunk,
  TerrainJobs,
  type TerrainWorkerOptions,
  toChunk,
  toLocal,
  WORLD_BOTTOM_M,
} from '@skelly/engine/world';
import {
  browserTerrainWorkerSource,
  createGroundCoverSampler,
  hillshade,
  marchingSquares,
  type SiteMapView,
  siteMapPixels,
  siteMapRasterToWorld,
  siteMapWorldToRaster,
  topSolidAtOrBelow,
} from '@skelly/presentation/siteMap';
import { coverSwatches, type MapCover, onLayout } from './siteMapCover.ts';
import { type SiteMapModel, siteMapGrid } from './siteMapModel.ts';

interface RasterMap {
  topographic: HTMLCanvasElement;
  satellite: HTMLCanvasElement;
}

/** One finished render of a model: its raster and the heights a click reads. */
export interface MapRender {
  raster: RasterMap;
  heights: Float32Array;
}

type Column = readonly [number, number];

interface ColumnRequest {
  model: SiteMapModel;
  /** Nearest the focus first. */
  columns: readonly Column[];
  visit: (chunks: readonly Chunk[], cx: number, cz: number) => void;
  signal: AbortSignal;
  progress: (completed: number) => void;
}

/** How a render generates the game's chunk columns. */
type ColumnGenerator = (request: ColumnRequest) => Promise<void>;

interface RenderOptions {
  model: SiteMapModel;
  /** Cuts the world at this block-grid height; undefined is the surface view. */
  ceilingY: number | undefined;
  /** Where nearer columns are generated first, in metres. */
  focus: { x: number; z: number };
  columns: ColumnGenerator;
  signal: AbortSignal;
  report: (status: string) => void;
}

/** Runs `process` over `count` items in frame-sized batches; aborting rejects at the next batch with the reason. */
const processInFrames = (
  count: number,
  batchSize: number,
  process: (index: number) => void,
  { signal, progress }: { signal: AbortSignal; progress?: (completed: number) => void },
): Promise<void> =>
  new Promise((resolve, reject) => {
    let cursor = 0;
    const runBatch = () => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      try {
        const end = Math.min(count, cursor + batchSize);
        while (cursor < end) {
          process(cursor);
          cursor += 1;
        }
        progress?.(cursor);
        if (cursor < count) {
          requestAnimationFrame(runBatch);
        } else {
          resolve();
        }
      } catch (error) {
        reject(error);
      }
    };
    requestAnimationFrame(runBatch);
  });

/** Folds in the columns that have arrived and returns those still to come. */
const takeArrived = (jobs: TerrainJobs, waiting: readonly Column[], visit: ColumnRequest['visit']): Column[] =>
  waiting.filter(([cx, cz]) => {
    const chunks = jobs.take(cx, cz);
    if (chunks) {
      visit(chunks, cx, cz);
    }
    return !chunks;
  });

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

type CoverFrame = Pick<SiteMapModel, 'width' | 'height' | 'bounds'>;

const markAxis = (low: number, high: number, origin: number, cells: number) => {
  const first = Math.max(0, Math.ceil((low - origin) / BLOCK_SIZE - 0.5));
  const end = Math.min(cells, Math.ceil((high - origin) / BLOCK_SIZE - 0.5));
  const span = end - first;
  const count = span > 0 ? Math.max(1, Math.round((span * BLOCK_SIZE) / 8)) : 0;
  return { first, end, count, centre: (i: number) => first + Math.floor(((i + 0.5) * span) / count) };
};

// A dot stays visible when the map is fitted, but the gaps between dots never claim a class boundary.
const sampleMarks = async (
  model: CoverFrame,
  cover: MapCover,
  signal: AbortSignal,
  paint: (cell: number, profile: string | undefined, alpha: number) => void,
) => {
  const { bounds } = cover;
  const grid = siteMapGrid(model);
  const cols = markAxis(bounds.x0, bounds.x1, grid.originX, model.width);
  const rows = markAxis(bounds.z0, bounds.z1, grid.originZ, model.height);
  const radius = 4;
  await processInFrames(
    cols.count * rows.count,
    1024,
    (index) => {
      const col = cols.centre(index % cols.count);
      const row = rows.centre(Math.floor(index / cols.count));
      const { x, z } = siteMapRasterToWorld(col + 0.5, row + 0.5, grid);
      const profile = cover.classAt(x, z);
      for (let j = Math.max(rows.first, row - radius); j < Math.min(rows.end, row + radius + 1); j++) {
        for (let i = Math.max(cols.first, col - radius); i < Math.min(cols.end, col + radius + 1); i++) {
          if ((i - col) ** 2 + (j - row) ** 2 <= radius ** 2) {
            paint(j * model.width + i, profile, 220);
          }
        }
      }
    },
    { signal },
  );
};

export const renderCover = async (
  model: CoverFrame,
  cover: MapCover,
  signal: AbortSignal,
  progress: (canvas: HTMLCanvasElement, percent: number) => void,
) => {
  const { width, height } = model;
  const grid = siteMapGrid(model);
  const colours = new Map(coverSwatches(cover).map(({ profile, rgb }) => [profile, rgb]));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(width, height);
  const paint = (cell: number, profile: string | undefined, alpha: number) => {
    image.data.set(colours.get(profile)!, cell * 4);
    image.data[cell * 4 + 3] = alpha;
  };
  await sampleMarks(model, cover, signal, paint);
  ctx.putImageData(image, 0, 0, 0, 0, width, height);
  progress(canvas, 0);
  const cells = width * height;
  let published = 0;
  await processInFrames(
    cells,
    1024,
    (cell) => {
      const { x, z } = siteMapRasterToWorld((cell % width) + 0.5, Math.floor(cell / width) + 0.5, grid);
      if (!onLayout(cover, x, z)) {
        return;
      }
      paint(cell, cover.classAt(x, z), 155);
    },
    {
      signal,
      progress: (completed) => {
        const rows = Math.floor(completed / width);
        if (rows === height || rows - published >= height / 100) {
          ctx.putImageData(image, 0, 0, 0, published, width, rows - published);
          published = rows;
          progress(canvas, Math.floor((100 * rows) / height));
        }
      },
    },
  );
  return canvas;
};

/** Folds in what has arrived each frame and asks for the rest, until every column is in or the render is aborted. */
const pumpColumns = async (jobs: TerrainJobs, waiting: readonly Column[], request: ColumnRequest): Promise<void> => {
  const { columns, visit, signal, progress } = request;
  if (signal.aborted) {
    throw signal.reason;
  }
  if (jobs.failure) {
    throw new Error(jobs.failure);
  }
  const rest = takeArrived(jobs, waiting, visit);
  progress(columns.length - rest.length);
  if (rest.length === 0) {
    return;
  }
  jobs.want(rest);
  await nextFrame();
  await pumpColumns(jobs, rest, request);
};

/**
 * Generates columns in the game's terrain workers, as many and as far ahead as graphics tuning gives the streamer.
 * Workers take requests only once ready, so the pump asks again each frame.
 */
const workerColumns =
  (workers: TerrainWorkerOptions): ColumnGenerator =>
  async (request) => {
    const jobs = new TerrainJobs(workers, request.model.terrain.plan, request.model.config.scale);
    try {
      await pumpColumns(jobs, request.columns, request);
    } finally {
      jobs.dispose();
    }
  };

/** Column generation in the terrain workers the content's graphics tuning gives the game. */
export const mapColumns = (registry: Registry): ColumnGenerator =>
  workerColumns({ source: browserTerrainWorkerSource, ...graphicsTuningOf(registry).terrainWorkers });

interface Buffers {
  heights: Float32Array;
  blockIds: Uint16Array;
  groundCover: Float32Array;
}

const sampleGround = async ({ model, signal, report }: RenderOptions, buffers: Buffers) => {
  const { width, height, bounds, terrain } = model;
  const mapGrid = siteMapGrid(model);
  report('Sampling the same ground heights used by world generation…');
  const coverAt = createGroundCoverSampler(
    terrain,
    { x0: bounds.minX, z0: bounds.minZ, x1: bounds.maxX, z1: bounds.maxZ },
    lookDefaultsOf(model.content.registry).mapCover,
  );
  await processInFrames(
    height,
    24,
    (row) => {
      const { z: zm } = siteMapRasterToWorld(0, row + 0.5, mapGrid);
      for (let column = 0; column < width; column += 1) {
        const { x: xm } = siteMapRasterToWorld(column + 0.5, row + 0.5, mapGrid);
        buffers.heights[column + row * width] = terrain.groundAt(xm, zm);
        buffers.groundCover[column + row * width] = coverAt(xm, zm);
      }
    },
    {
      signal,
      progress: (rows) => {
        if (rows === height || rows % 96 === 0) {
          report(`Sampling ground · ${Math.round((rows / height) * 100)}%`);
        }
      },
    },
  );
};

/** The chunk columns the model's bounds cover, nearest the focus first. */
const columnsByDistance = (model: SiteMapModel, focus: { x: number; z: number }): Column[] => {
  const { blocks } = model;
  const columns: Column[] = [];
  for (let cx = toChunk(blocks.minX); cx < Math.ceil(blocks.maxX / CHUNK); cx += 1) {
    for (let cz = toChunk(blocks.minZ); cz < Math.ceil(blocks.maxZ / CHUNK); cz += 1) {
      columns.push([cx, cz]);
    }
  }
  const metres = CHUNK * BLOCK_SIZE;
  const distance = ([cx, cz]: Column) => Math.hypot((cx + 0.5) * metres - focus.x, (cz + 0.5) * metres - focus.z);
  return columns.sort((a, b) => distance(a) - distance(b));
};

const sampleTopBlocks = async (options: RenderOptions, buffers: Buffers): Promise<number> => {
  const { model, ceilingY, signal, report } = options;
  const { blocks, width } = model;
  const blockGrid = { originX: blocks.minX, originZ: blocks.minZ, cellSize: 1 };
  const columns = columnsByDistance(model, options.focus);
  const started = performance.now();
  await options.columns({
    model,
    columns,
    visit: (chunks, cx, cz) => {
      const x0 = Math.max(blocks.minX, cx * CHUNK);
      const x1 = Math.min(blocks.maxX, (cx + 1) * CHUNK);
      const z0 = Math.max(blocks.minZ, cz * CHUNK);
      const z1 = Math.min(blocks.maxZ, (cz + 1) * CHUNK);
      for (let blockZ = z0; blockZ < z1; blockZ += 1) {
        const localZ = toLocal(blockZ);
        for (let blockX = x0; blockX < x1; blockX += 1) {
          const { column, row } = siteMapWorldToRaster(blockX, blockZ, blockGrid);
          const cell = column + row * width;
          const found = topSolidAtOrBelow(chunks, toLocal(blockX), localZ, ceilingY);
          buffers.blockIds[cell] = found?.id ?? 0;
          if (ceilingY !== undefined) {
            buffers.heights[cell] = found ? (found.y + 1) * BLOCK_SIZE : WORLD_BOTTOM_M;
          }
        }
      }
    },
    signal,
    progress: (completed) => {
      if (completed === columns.length || completed % 32 === 0) {
        report(`Generating game chunks · ${completed}/${columns.length} columns`);
      }
    },
  });
  return (performance.now() - started) / 1000;
};

/** What both views of one render share: its hillshade, the block colours and whether woodland is shaded. */
interface RasterShading {
  shades: Float32Array;
  colors: Uint8Array;
  liquids: readonly boolean[];
  baseline: boolean;
}

const makeRaster = (
  model: SiteMapModel,
  buffers: Buffers,
  view: SiteMapView,
  { shades, colors, liquids, baseline }: RasterShading,
): HTMLCanvasElement => {
  const { width, height } = model;
  const rasterCanvas = document.createElement('canvas');
  rasterCanvas.width = width;
  rasterCanvas.height = height;
  const ctx = rasterCanvas.getContext('2d')!;
  const image = ctx.createImageData(width, height);
  image.data.set(
    siteMapPixels({
      heights: buffers.heights,
      blockIds: buffers.blockIds,
      blockColors: colors,
      shades,
      width,
      height,
      view,
      liquidBlocks: liquids,
      ...(baseline && {
        groundCover: buffers.groundCover,
        coverTone: lookDefaultsOf(model.content.registry).mapCover,
      }),
    }),
  );
  ctx.putImageData(image, 0, 0);
  return rasterCanvas;
};

const traceContourLevel = (
  ctx: CanvasRenderingContext2D,
  model: SiteMapModel,
  heights: Float32Array,
  level: number,
) => {
  const segments = marchingSquares(heights, model.width, model.height, level);
  ctx.beginPath();
  for (let i = 0; i < segments.length; i += 4) {
    ctx.moveTo(segments[i]! + 0.5, segments[i + 1]! + 0.5);
    ctx.lineTo(segments[i + 2]! + 0.5, segments[i + 3]! + 0.5);
  }
  ctx.strokeStyle = level % 5 === 0 ? '#27332d' : '#435145';
  ctx.lineWidth = level % 5 === 0 ? 1.3 : 0.7;
  ctx.globalAlpha = level % 5 === 0 ? 0.78 : 0.52;
  ctx.stroke();
  ctx.globalAlpha = 1;
};

const addContours = async (
  { model, signal, report }: RenderOptions,
  heights: Float32Array,
  topographic: HTMLCanvasElement,
) => {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of heights) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const first = Math.ceil(min);
  const count = Math.floor(max) - first + 1;
  const ctx = topographic.getContext('2d')!;
  report('Tracing one-metre contours…');
  await processInFrames(count, 1, (index) => traceContourLevel(ctx, model, heights, first + index), {
    signal,
    progress: (completed) => {
      if (completed === count || completed % 4 === 0) {
        report(`Tracing contours · ${first + completed - 1} m`);
      }
    },
  });
};

/**
 * Renders the model's ground, or a cut through it at `ceilingY`, into fresh buffers, so an aborted render never writes
 * into what the page shows.
 */
export const renderMap = async (options: RenderOptions): Promise<MapRender> => {
  const { model, ceilingY } = options;
  const cells = model.width * model.height;
  const buffers: Buffers = {
    heights: new Float32Array(cells),
    blockIds: new Uint16Array(cells),
    groundCover: new Float32Array(cells),
  };
  if (ceilingY === undefined) {
    await sampleGround(options, buffers);
  }
  const columnSeconds = await sampleTopBlocks(options, buffers);
  const shading = {
    shades: hillshade(buffers.heights, model.width, model.height, BLOCK_SIZE),
    colors: blockColors(model.content.registry),
    liquids: model.content.registry.blocks.map((block) => block.liquid === true),
  };
  const topographic = makeRaster(model, buffers, 'topographic', { ...shading, baseline: ceilingY === undefined });
  const satellite = makeRaster(model, buffers, 'satellite', { ...shading, baseline: false });
  await addContours(options, buffers.heights, topographic);
  options.report(`Ready · generated game chunks in ${columnSeconds.toFixed(1)} s`);
  return { raster: { topographic, satellite }, heights: buffers.heights };
};
