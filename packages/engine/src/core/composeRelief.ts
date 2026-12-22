import { featureReach, LOT_REACH_M, polylineDistanceAt, profileHeight } from './authoredTerrain.mjs';
import { Rng } from './random.ts';
import type { ReliefDef } from './schema/scenarios.ts';
import type { SiteLayoutDef } from './schema.ts';
import { boundingRect, grow, type Rect, rectContains, rectsOverlap, segmentEntersRect } from './site.ts';

type Feature = SiteLayoutDef['terrain'][number];
type Water = NonNullable<SiteLayoutDef['water']>[number];
type Point = [number, number];
type Basin = Extract<Feature, { kind: 'basin' }>;

/** A smoothstep falloff is steepest midway, at one and a half times its rise over its width. */
const FALLOFF_STEEPNESS = 1.5;
/** Corners of a water body's outline; its edges touch the basin's rim, so the outline holds the whole basin. */
const SHORE_CORNERS = 16;
/** Metres between the rim samples a body's level is read from. */
const RIM_STEP_METRES = 1;
/** Metres between the points along a ridge an overlook may stand on. */
const CREST_STEP_METRES = 4;

/** Which cut or rise a feature adds to: within one, overlapping features take the strongest; the three then add. */
const FEATURE_CLASS: Record<Feature['kind'], 'rise' | 'channel' | 'hollow'> = {
  ridge: 'rise',
  hill: 'rise',
  valley: 'channel',
  basin: 'hollow',
};

/** The steepest slope a feature makes on its own: its rise or cut over the distance it falls off across. */
const featureGrade = (feature: Feature): number =>
  (FALLOFF_STEEPNESS * ('rise' in feature ? feature.rise : feature.depth)) /
  ('width' in feature ? feature.width : Math.min(...feature.radii));

/** A feature's core and how far past it the feature reaches: a line and its width, or a centre and its long radius. */
const featureCore = (feature: Feature): { points: readonly Point[]; reach: number } =>
  feature.kind === 'ridge' || feature.kind === 'valley'
    ? { points: feature.points, reach: feature.width }
    : { points: [feature.centre, feature.centre], reach: Math.max(...feature.radii) };

const cross = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

const segmentsCross = (a: Point, b: Point, c: Point, d: Point): boolean =>
  cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;

const segmentGap = (a: Point, b: Point, c: Point, d: Point): number =>
  segmentsCross(a, b, c, d)
    ? 0
    : Math.min(
        polylineDistanceAt(a[0], a[1], [c, d]),
        polylineDistanceAt(b[0], b[1], [c, d]),
        polylineDistanceAt(c[0], c[1], [a, b]),
        polylineDistanceAt(d[0], d[1], [a, b]),
      );

/** Whether any point lies within the reach of both features. */
const featuresMeet = (a: Feature, b: Feature): boolean => {
  const ca = featureCore(a);
  const cb = featureCore(b);
  for (let i = 1; i < ca.points.length; i++) {
    for (let j = 1; j < cb.points.length; j++) {
      if (segmentGap(ca.points[i - 1]!, ca.points[i]!, cb.points[j - 1]!, cb.points[j]!) < ca.reach + cb.reach) {
        return true;
      }
    }
  }
  return false;
};

/**
 * Whether the land stays within the grade with this feature added. Wherever features overlap, the steepest of each
 * class adds to the others', so the steepness anywhere the candidate reaches is bounded by the sum over its own class
 * and the classes of every feature it meets; anywhere it does not reach is unchanged.
 */
const gradeFits = (candidate: Feature, placed: readonly Feature[], maxGrade: number): boolean => {
  const steepest = { rise: 0, channel: 0, hollow: 0 };
  for (const feature of [candidate, ...placed.filter((other) => featuresMeet(candidate, other))]) {
    const kind = FEATURE_CLASS[feature.kind];
    steepest[kind] = Math.max(steepest[kind], featureGrade(feature));
  }
  return steepest.rise + steepest.channel + steepest.hollow <= maxGrade;
};

const inset = (rect: Rect, by: number): Rect => grow(rect, -by);

/** Whether no part of the feature's reach enters the rectangle. */
const clearOf = (feature: Feature, rect: Rect): boolean => {
  if (feature.kind !== 'ridge' && feature.kind !== 'valley') {
    return !rectsOverlap(featureReach(feature), rect);
  }
  const around = grow(rect, feature.width);
  return feature.points.every((point, i) => i === 0 || !segmentEntersRect(feature.points[i - 1]!, point, around));
};

const hasRoom = (rect: Rect): boolean => rect.x0 < rect.x1 && rect.z0 < rect.z1;

/** A point drawn in the rectangle, or none when it is empty. */
const pointIn = (rng: Rng, rect: Rect): Point | undefined =>
  hasRoom(rect) ? [rng.range(rect.x0, rect.x1), rng.range(rect.z0, rect.z1)] : undefined;

const drawn = (rng: Rng, [least, most]: readonly [number, number]): number => rng.range(least, most);

type FormRow = ReliefDef['forms'][number];
type HillRow = Extract<FormRow, { kind: 'hill' }>;
type WaterRow = ReliefDef['water'][number];

/** A hill's or a basin's radii: the long one is the short times the aspect, laid along x or, turned, along z. */
const roundRadii = (radius: number, aspect: number, turned: boolean): Point => {
  const long = radius * aspect;
  return turned ? [radius, long] : [long, radius];
};

/** A body's outline: a polygon whose edges touch the basin's rim ellipse from outside. */
const shoreline = (basin: Basin): Point[] => {
  const scale = 1 / Math.cos(Math.PI / SHORE_CORNERS);
  return Array.from({ length: SHORE_CORNERS }, (_, i): Point => {
    const angle = (i / SHORE_CORNERS) * Math.PI * 2;
    return [
      basin.centre[0] + Math.cos(angle) * basin.radii[0] * scale,
      basin.centre[1] + Math.sin(angle) * basin.radii[1] * scale,
    ];
  });
};

const outlineRect = (polygon: readonly Point[]): Rect =>
  boundingRect(polygon.map(([x, z]) => ({ x0: x, z0: z, x1: x, z1: z })));

/**
 * The ground a hill or body of water of these radii claims round its centre, all of which stays inside the calm edge:
 * a hill's reach; a body's outline, whose corners stand past its rim, grown by its shore and by the reach of a lot's
 * blend, so no lot's floor reaches the rim. Drawing and validation both read it, so validation admits no hill or water
 * row that has no room.
 */
const roundClaim = (row: HillRow | WaterRow, centre: Point, radii: Point): Rect =>
  'shoreMetres' in row
    ? grow(outlineRect(shoreline({ kind: 'basin', centre, radii, depth: 0 })), row.shoreMetres + LOT_REACH_M)
    : featureReach({ kind: 'hill', centre, radii, rise: 0 });

/** Where a centre may stand so that its claim stays inside the land; empty when the claim cannot fit anywhere. */
const centreRoom = (land: Rect, row: HillRow | WaterRow, radii: Point): Rect => {
  const claim = roundClaim(row, [0, 0], radii);
  return { x0: land.x0 - claim.x0, z0: land.z0 - claim.z0, x1: land.x1 - claim.x1, z1: land.z1 - claim.z1 };
};

/** Where a ridge's or valley's middle may stand: anywhere its width stays inside the land. */
const lineRoom = (land: Rect, width: number): Rect => inset(land, width);

/** Whether the row's smallest draw, at its least aspect, has room on empty land in either turn. */
const roundFits = (land: Rect, row: HillRow | WaterRow): boolean =>
  [false, true].some((turned) =>
    hasRoom(centreRoom(land, row, roundRadii(row.radiusMetres[0], row.aspect[0], turned))),
  );

/**
 * What is wrong with a relief's rows: a row whose steepest draw alone breaks the grade could never be placed, and one
 * whose smallest draw has no room inside the calm edge even on empty land, or a line longer than that land holds at
 * any turn, could never fit. Two rows of one id would share a stream, and a shore under a block draws no sand round the
 * water, leaving its bed to read as a hole in the grass.
 */
export const reliefIssues = (
  relief: ReliefDef,
  bounds: Rect,
  blockMetres: number,
): [path: string, message: string][] => {
  const issues: [string, string][] = [];
  const seen = new Set<string>();
  for (const [path, { id }] of [
    ...relief.forms.map((row, index) => [`.relief.forms[${index}].id`, row] as const),
    ...relief.water.map((row, index) => [`.relief.water[${index}].id`, row] as const),
  ]) {
    if (seen.has(id)) {
      issues.push([path, `repeats relief row id "${id}"`]);
    }
    seen.add(id);
  }
  relief.water.forEach(({ shoreMetres }, index) => {
    if (shoreMetres < blockMetres) {
      issues.push([`.relief.water[${index}].shoreMetres`, `must be at least a block, ${blockMetres} m`]);
    }
  });
  const land = inset(bounds, relief.edgeMetres);
  if (!hasRoom(land)) {
    return [...issues, ['.relief.edgeMetres', 'leaves no land inside the calm edge']];
  }
  const wide = 'its smallest draw is wider than the land inside the calm edge';
  const rows = [
    ...relief.forms.map((row, index) => {
      const path = `.relief.forms[${index}]`;
      if (row.kind === 'hill') {
        return { path, amount: row.riseMetres[1], width: row.radiusMetres[0], misfit: !roundFits(land, row) && wide };
      }
      const amount = row.kind === 'ridge' ? row.riseMetres[1] : row.depthMetres[1];
      const [width] = row.widthMetres;
      // The straight draw is the shortest; laid along the diagonal the land leaves past its width on both sides.
      const along = Math.hypot(Math.max(0, land.x1 - land.x0 - width * 2), Math.max(0, land.z1 - land.z0 - width * 2));
      const misfit = hasRoom(lineRoom(land, width))
        ? row.lengthMetres[0] > along && 'its shortest draw is longer than the land inside the calm edge holds'
        : wide;
      return { path, amount, width, misfit };
    }),
    ...relief.water.map((row, index) => ({
      path: `.relief.water[${index}]`,
      amount: row.depthMetres[1],
      width: row.radiusMetres[0],
      misfit: !roundFits(land, row) && wide,
    })),
  ];
  for (const { path, amount, width, misfit } of rows) {
    if ((FALLOFF_STEEPNESS * amount) / width > relief.maxGrade) {
      issues.push([path, `its steepest draw is steeper than maxGrade ${relief.maxGrade}`]);
    }
    if (misfit) {
      issues.push([path, misfit]);
    }
  }
  return issues;
};

/** One try at a form of the row: its size and its place, anywhere its reach stays inside the calm edge. */
const formCandidate = (rng: Rng, row: FormRow, land: Rect): Feature | undefined => {
  if (row.kind === 'hill') {
    const radii = roundRadii(drawn(rng, row.radiusMetres), drawn(rng, row.aspect), rng.next() >= 0.5);
    const centre = pointIn(rng, centreRoom(land, row, radii));
    return centre && { kind: 'hill', centre, radii, rise: drawn(rng, row.riseMetres) };
  }
  const length = drawn(rng, row.lengthMetres);
  const width = drawn(rng, row.widthMetres);
  const amount = drawn(rng, row.kind === 'ridge' ? row.riseMetres : row.depthMetres);
  const angle = rng.next() * Math.PI;
  const bend = rng.range(-row.bendMetres, row.bendMetres);
  const centre = pointIn(rng, lineRoom(land, width));
  if (!centre) {
    return undefined;
  }
  const [dx, dz] = [Math.cos(angle) * (length / 2), Math.sin(angle) * (length / 2)];
  const points: Point[] = [
    [centre[0] - dx, centre[1] - dz],
    [centre[0] - Math.sin(angle) * bend, centre[1] + Math.cos(angle) * bend],
    [centre[0] + dx, centre[1] + dz],
  ];
  return row.kind === 'ridge'
    ? { kind: 'ridge', points, rise: amount, width }
    : { kind: 'valley', points, depth: amount, width };
};

/** The lowest raw profile along the outline, sampled at most a step apart. */
const lowestRim = (profile: (x: number, z: number) => number, polygon: readonly Point[]): number => {
  let lowest = Number.POSITIVE_INFINITY;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / RIM_STEP_METRES));
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      lowest = Math.min(lowest, profile(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t));
    }
  });
  return lowest;
};

/** A drawn body of water, the row that drew it, and the ground the composer keeps free around it. */
export interface DrawnWater {
  readonly row: string;
  readonly water: Water;
  readonly reserved: Rect;
}

/** How many forms or bodies a row asked for on this seed and how many found a place. */
export interface ReliefRowRecord {
  readonly row: string;
  readonly asked: number;
  readonly drawn: number;
}

export interface Relief {
  readonly terrain: Feature[];
  readonly water: DrawnWater[];
  readonly rows: ReliefRowRecord[];
}

interface ReliefSite {
  readonly seed: number;
  readonly id: string;
  readonly bounds: Rect;
  readonly ground: number;
  /** Rectangles no form reaches: the ground around the asks placed at fixed spots. */
  readonly calm: readonly Rect[];
  /** The most the site's noise moves the ground off its profile, either way. */
  readonly noiseMetres: number;
  /** The edge of one ground block, the step a bed's height is rounded to. */
  readonly blockMetres: number;
}

/** The land drawn so far and the test every new feature on it must pass. */
interface Drawing {
  readonly site: ReliefSite;
  readonly relief: ReliefDef;
  /** The bounds inside the calm edge. */
  readonly land: Rect;
  readonly terrain: Feature[];
  readonly water: DrawnWater[];
  readonly rows: ReliefRowRecord[];
}

const fits = ({ site, relief, land, terrain }: Drawing, feature: Feature): boolean =>
  rectContains(land, featureReach(feature)) &&
  site.calm.every((rect) => clearOf(feature, rect)) &&
  gradeFits(feature, terrain, relief.maxGrade);

const drawForms = (drawing: Drawing): void => {
  const { site, relief, land, terrain, rows } = drawing;
  for (const row of relief.forms) {
    const rng = Rng.stream(site.seed, `site:${site.id}:relief:${row.id}`);
    const asked = rng.int(row.count[0], row.count[1]);
    let placed = 0;
    for (let n = 0; n < asked; n++) {
      for (let attempt = 0; attempt < relief.attempts; attempt++) {
        const candidate = formCandidate(rng, row, land);
        if (candidate && fits(drawing, candidate)) {
          terrain.push(candidate);
          placed += 1;
          break;
        }
      }
    }
    rows.push({ row: row.id, asked, drawn: placed });
  }
};

interface WaterCandidate {
  readonly basin: Basin;
  readonly polygon: Point[];
  readonly reserved: Rect;
  /** The land's height at the centre before the basin cuts it: the lower, the more a hollow it already is. */
  readonly lowness: number;
}

/** One try at a body of the row, or none when it leaves the land, the calm ground or the grade, or crowds another. */
const waterPlace = (drawing: Drawing, rng: Rng, row: WaterRow): WaterCandidate | undefined => {
  const { site, land, terrain, water } = drawing;
  const radii = roundRadii(drawn(rng, row.radiusMetres), drawn(rng, row.aspect), rng.next() >= 0.5);
  const depth = drawn(rng, row.depthMetres);
  const centre = pointIn(rng, centreRoom(land, row, radii));
  if (!centre) {
    return undefined;
  }
  const basin: Basin = { kind: 'basin', centre, radii, depth };
  const polygon = shoreline(basin);
  const reserved = roundClaim(row, centre, radii);
  const crowded =
    site.calm.some((rect) => rectsOverlap(rect, reserved)) ||
    water.some((other) => rectsOverlap(other.reserved, reserved));
  if (crowded || !fits(drawing, basin)) {
    return undefined;
  }
  return { basin, polygon, reserved, lowness: profileHeight({ ground: site.ground, terrain }, centre[0], centre[1]) };
};

/**
 * The body's level: below the lowest of its rim by the ground's noise and its freeboard, so no edge stands as a wall;
 * none when that leaves less than its least depth over its deepest bed past the noise.
 */
const waterLevel = (drawing: Drawing, row: WaterRow, { basin, polygon }: WaterCandidate): number | undefined => {
  const { site, relief, terrain } = drawing;
  const cut = { ground: site.ground, terrain: [...terrain, basin] };
  const profile = (x: number, z: number) => profileHeight(cut, x, z);
  // Between samples the rim can dip by at most the grade over half a step.
  const rim = lowestRim(profile, polygon) - (relief.maxGrade * RIM_STEP_METRES) / 2;
  const level = Math.floor((rim - site.noiseMetres - row.freeboardMetres) * 2) / 2;
  // A bed rounds up to the half-block it stands in, and its top face is a block above that.
  const bed = profile(basin.centre[0], basin.centre[1]) + site.noiseMetres + site.blockMetres * 1.5;
  return bed + row.leastDepthMetres <= level ? level : undefined;
};

/** The lowest of a body's tries that holds water, so water gathers where the land already dips. */
const lowestBody = (drawing: Drawing, rng: Rng, row: WaterRow): (WaterCandidate & { level: number }) | undefined => {
  let best: (WaterCandidate & { level: number }) | undefined;
  for (let attempt = 0; attempt < drawing.relief.attempts; attempt++) {
    const candidate = waterPlace(drawing, rng, row);
    if (!candidate || (best && candidate.lowness >= best.lowness)) {
      continue;
    }
    const level = waterLevel(drawing, row, candidate);
    if (level !== undefined) {
      best = { ...candidate, level };
    }
  }
  return best;
};

const drawWater = (drawing: Drawing): void => {
  const { site, relief, terrain, water, rows } = drawing;
  for (const row of relief.water) {
    const rng = Rng.stream(site.seed, `site:${site.id}:relief:${row.id}`);
    const asked = rng.int(row.count[0], row.count[1]);
    let placed = 0;
    for (let n = 0; n < asked; n++) {
      const body = lowestBody(drawing, rng, row);
      if (body) {
        terrain.push(body.basin);
        water.push({
          row: row.id,
          water: { level: body.level, polygon: body.polygon, shore: row.shoreMetres },
          reserved: body.reserved,
        });
        placed += 1;
      }
    }
    rows.push({ row: row.id, asked, drawn: placed });
  }
};

/**
 * Draws the land's forms, then its water, each row from a seeded stream named by its id. A form or body that finds no
 * place where it keeps to the calm edge, the calm ground and the grade is left out and counted in its row's record:
 * relief shapes the land, and no ask or count depends on it.
 */
export const composeRelief = (relief: ReliefDef, site: ReliefSite): Relief => {
  const drawing: Drawing = {
    site,
    relief,
    land: inset(site.bounds, relief.edgeMetres),
    terrain: [],
    water: [],
    rows: [],
  };
  drawForms(drawing);
  drawWater(drawing);
  return { terrain: drawing.terrain, water: drawing.water, rows: drawing.rows };
};

/** The kinds of landform an overlook may stand on the crest of. */
export type CrestKind = 'ridge' | 'hill';

/** Where the land crests: along each ridge's line, a few metres apart, and at each hill's top, of the `only` kind if given. */
const crestPoints = (terrain: readonly Feature[], only: CrestKind | undefined): Point[] => {
  const crests: Point[] = [];
  for (const feature of terrain) {
    if (feature.kind === 'hill' && only !== 'ridge') {
      crests.push(feature.centre);
    }
    if (feature.kind !== 'ridge' || only === 'hill') {
      continue;
    }
    feature.points.forEach((b, i) => {
      const a = feature.points[i - 1];
      const steps = a ? Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / CREST_STEP_METRES) : 0;
      for (let step = 0; a && step <= steps; step++) {
        crests.push([a[0] + ((b[0] - a[0]) * step) / steps, a[1] + ((b[1] - a[1]) * step) / steps]);
      }
    });
  }
  return crests;
};

/** Whether a point lies in any of the rectangles. */
const reservedAt = (reserved: readonly Rect[], [x, z]: Point): boolean =>
  reserved.some((rect) => x >= rect.x0 && x < rect.x1 && z >= rect.z0 && z < rect.z1);

/** Points over the land a few metres apart, for an overlook when no crest is open. */
const landPoints = (land: Rect): Point[] => {
  const points: Point[] = [];
  for (let x = land.x0; x <= land.x1; x += CREST_STEP_METRES) {
    for (let z = land.z0; z <= land.z1; z += CREST_STEP_METRES) {
      points.push([x, z]);
    }
  }
  return points;
};

/**
 * Where an overlook start stands, clear of every reserved rectangle: the open crest point nearest any body of water.
 * Without water, or with every crest reserved, it takes the highest open crest point, or the highest open point of the
 * land, so the look still opens over the land. It faces the nearest water, or the land's middle without any. None only
 * when the reservations cover the land. A start may name one crest kind, so a look can compare a ridge with a hilltop.
 */
export const overlookStand = (
  relief: Relief,
  reserved: readonly Rect[],
  { land, profile, only }: { land: Rect; profile: (x: number, z: number) => number; only?: CrestKind | undefined },
): { at: Point; bearing: number } | undefined => {
  const crests = crestPoints(relief.terrain, only).filter((at) => !reservedAt(reserved, at));
  const centres = relief.water.map(({ water }): Point => {
    const rect = outlineRect(water.polygon);
    return [(rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2];
  });
  const distance = (from: Point, to: Point) => Math.hypot(to[0] - from[0], to[1] - from[1]);
  const nearestWater = (at: Point): { towards: Point; distance: number } | undefined =>
    centres.reduce<{ towards: Point; distance: number } | undefined>((nearest, towards) => {
      const away = distance(at, towards);
      return !nearest || away < nearest.distance ? { towards, distance: away } : nearest;
    }, undefined);
  const highest = (points: readonly Point[]): Point | undefined =>
    points.reduce<Point | undefined>(
      (top, at) => (!top || profile(at[0], at[1]) > profile(top[0], top[1]) ? at : top),
      undefined,
    );
  const stand =
    centres.length > 0 && crests.length > 0
      ? crests.reduce((nearest, point) =>
          nearestWater(point)!.distance < nearestWater(nearest)!.distance ? point : nearest,
        )
      : highest(crests.length > 0 ? crests : landPoints(land).filter((point) => !reservedAt(reserved, point)));
  if (!stand) {
    return undefined;
  }
  const facing = nearestWater(stand)?.towards ?? ([(land.x0 + land.x1) / 2, (land.z0 + land.z1) / 2] as Point);
  // A bearing is clockwise from north, which is towards negative z.
  const bearing = (Math.atan2(facing[0] - stand[0], -(facing[1] - stand[1])) * 180) / Math.PI;
  return { at: stand, bearing: (bearing + 360) % 360 };
};
