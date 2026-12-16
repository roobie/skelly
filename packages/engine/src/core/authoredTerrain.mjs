// Pure ES6 shared by Tiled 1.11/Qt and the runtime. Metres throughout; no host/editor APIs.
// These types spell out only the fields read here, rather than naming the engine schema: the runtime closure
// check refuses JSDoc module references, and the Tiled program checks this file without engine sources.
/** @typedef {readonly [number, number]} Point */
/** @typedef {{ x0: number; z0: number; x1: number; z1: number }} Rect */
/**
 * @typedef {| { kind: 'ridge'; points: readonly Point[]; rise: number; width: number }
 *   | { kind: 'valley'; points: readonly Point[]; depth: number; width: number }
 *   | { kind: 'hill'; centre: Point; radii: Point; rise: number }
 *   | { kind: 'basin'; centre: Point; radii: Point; depth: number }} TerrainFeature
 */
/** @typedef {{ ground: number; terrain: readonly TerrainFeature[] }} TerrainProfile */
/** @typedef {TerrainProfile & { bounds: Rect }} BoundedProfile */
/** @typedef {{ template: string; position: readonly [number, number, number]; rotation: number }} LayoutBuilding */
/** @typedef {{ rect: Rect; floor: number; key: string }} GroundLot */

export const LOT_APRON_M = 2;
export const LOT_BLEND_M = 4;
/**
 * How far past its rectangle a lot shapes the ground along an axis. The apron is square-cornered and the blend rounds
 * it, so diagonally off a corner the reach is longer; `lotBlendDistance` measures it exactly.
 */
export const LOT_REACH_M = LOT_APRON_M + LOT_BLEND_M;
const SITE_BLEND_M = 16;
/** @param {number} t */
export const smoothstep = (t) => t * t * (3 - 2 * t);
// Coordinates are cell centres; rectangle bounds are exclusive, in the same units.
/**
 * @param {Rect} r
 * @param {number} x
 * @param {number} z
 */
export const rectDistance = (r, x, z, cellSize = 0.5) => {
  const half = cellSize / 2;
  return Math.hypot(Math.max(r.x0 + half - x, 0, x - (r.x1 - half)), Math.max(r.z0 + half - z, 0, z - (r.z1 - half)));
};
/**
 * How far a point lies past a lot's apron: the lot holds its floor at zero and shapes the ground below `LOT_BLEND_M`.
 * @param {Rect} r
 * @param {number} x
 * @param {number} z
 */
export const lotBlendDistance = (r, x, z) =>
  rectDistance(
    { x0: r.x0 - LOT_APRON_M, x1: r.x1 + LOT_APRON_M, z0: r.z0 - LOT_APRON_M, z1: r.z1 + LOT_APRON_M },
    x,
    z,
  );
/** @param {readonly Point[]} points */
export const hasSegment = (points) =>
  points.some((point, i) => {
    const previous = points[i - 1];
    return previous !== undefined && (point[0] !== previous[0] || point[1] !== previous[1]);
  });
/**
 * @param {number} x
 * @param {number} z
 * @param {Point} a
 * @param {Point} b
 */
export const segmentDistanceAt = (x, z, [ax, az], [bx, bz]) => {
  const dx = bx - ax;
  const dz = bz - az;
  const length2 = dx * dx + dz * dz;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length2));
  return Math.hypot(x - ax - t * dx, z - az - t * dz);
};

/**
 * @param {number} x
 * @param {number} z
 * @param {readonly Point[]} points
 */
export const polylineDistanceAt = (x, z, points) => {
  let closest = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i++) {
    closest = Math.min(
      closest,
      segmentDistanceAt(x, z, /** @type {Point} */ (points[i - 1]), /** @type {Point} */ (points[i])),
    );
  }
  return closest;
};

/**
 * @param {Point} point
 * @param {readonly Point[]} points
 */
export const polylineDistance = ([x, z], points) => polylineDistanceAt(x, z, points);

/**
 * How far a point is from a feature in units of its width or radii: the weight is gone at 1.
 * @param {TerrainFeature} feature
 * @param {number} x
 * @param {number} z
 */
const featureDistance = (feature, x, z) =>
  feature.kind === 'ridge' || feature.kind === 'valley'
    ? polylineDistance([x, z], feature.points) / feature.width
    : Math.hypot((x - feature.centre[0]) / feature.radii[0], (z - feature.centre[1]) / feature.radii[1]);

// Overlapping rises take the highest and overlapping cuts of one kind the deepest, so crossing valleys do not dig
// twice. A basin's cut adds to a valley's, so a pond hollows a valley floor, and both cut into a rise, so a basin on a
// hill flank cuts a tarn.
/**
 * @param {TerrainProfile} layout
 * @param {number} x
 * @param {number} z
 */
export const profileHeight = (layout, x, z) => {
  let rise = 0;
  let channel = 0;
  let hollow = 0;
  for (const feature of layout.terrain) {
    const distance = featureDistance(feature, x, z);
    const weight = 1 - smoothstep(Math.min(1, distance));
    if (feature.kind === 'basin') {
      hollow = Math.max(hollow, feature.depth * weight);
    } else if (feature.kind === 'valley') {
      channel = Math.max(channel, feature.depth * weight);
    } else {
      rise = Math.max(rise, feature.rise * weight);
    }
  }
  return layout.ground + rise - channel - hollow;
};

/**
 * A bound on how many metres of height `profileHeight` changes per metre travelled, in any direction, anywhere within
 * `reach` metres of (x, z). A feature's weight falls with a smoothstep of its normalised distance, which changes by at
 * most one unit per width or smaller radius travelled, and steepest in the middle of that fall; the profile adds the
 * highest rise to the ground and takes the deepest valley and the deepest basin from it, so the steepest feature of
 * each kind bounds the sum.
 * @param {readonly TerrainFeature[]} terrain
 * @param {number} x
 * @param {number} z
 * @param {number} reach
 */
export const profileSlopeBound = (terrain, x, z, reach) => {
  let rise = 0;
  let channel = 0;
  let hollow = 0;
  for (const feature of terrain) {
    const unit =
      feature.kind === 'ridge' || feature.kind === 'valley'
        ? feature.width
        : Math.min(feature.radii[0], feature.radii[1]);
    const distance = featureDistance(feature, x, z);
    const near = Math.max(0, distance - reach / unit);
    const far = Math.min(1, distance + reach / unit);
    if (near >= 1) {
      continue;
    }
    const steepest = Math.min(Math.max(0.5, near), far);
    const slope =
      (6 *
        steepest *
        (1 - steepest) *
        Math.abs(feature.kind === 'ridge' || feature.kind === 'hill' ? feature.rise : feature.depth)) /
      unit;
    if (feature.kind === 'ridge' || feature.kind === 'hill') {
      rise = Math.max(rise, slope);
    } else if (feature.kind === 'valley') {
      channel = Math.max(channel, slope);
    } else {
      hollow = Math.max(hollow, slope);
    }
  }
  return rise + channel + hollow;
};

/**
 * The rectangle outside which a feature leaves the profile alone.
 * @param {TerrainFeature} feature
 * @returns {Rect}
 */
export const featureReach = (feature) => {
  if (feature.kind === 'ridge' || feature.kind === 'valley') {
    const xs = feature.points.map((point) => point[0]);
    const zs = feature.points.map((point) => point[1]);
    return {
      x0: Math.min.apply(null, xs) - feature.width,
      z0: Math.min.apply(null, zs) - feature.width,
      x1: Math.max.apply(null, xs) + feature.width,
      z1: Math.max.apply(null, zs) + feature.width,
    };
  }
  return {
    x0: feature.centre[0] - feature.radii[0],
    z0: feature.centre[1] - feature.radii[1],
    x1: feature.centre[0] + feature.radii[0],
    z1: feature.centre[1] + feature.radii[1],
  };
};

/**
 * @param {Pick<LayoutBuilding, 'position' | 'rotation'>} building
 * @param {readonly [number, number, number]} size
 * @returns {Rect}
 */
export const buildingBounds = (building, size) => {
  const [x, , z] = building.position;
  const [w, d] = building.rotation % 180 === 0 ? [size[0], size[2]] : [size[2], size[0]];
  return { x0: x, z0: z, x1: x + w * 0.5, z1: z + d * 0.5 };
};

// Seam for accepted cellar metadata: the surface foundation need not be the lowest storey's origin.
/** @param {LayoutBuilding} building */
export const surfaceFoundation = (building) => building.position[1];
/**
 * @param {LayoutBuilding} building
 * @param {Rect} rect
 * @returns {GroundLot}
 */
export const lotOf = (building, rect) => ({
  rect,
  floor: surfaceFoundation(building),
  key: `${building.template}:${building.position.join(',')}:${building.rotation}`,
});
/**
 * @param {TerrainProfile} layout
 * @param {Rect} rect
 */
export const defaultFoundation = (layout, rect) =>
  Math.round(profileHeight(layout, (rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2) * 2) / 2;

/**
 * The ground the lots shape at a point, or none past every lot's reach. A lot's apron holds its floor; past it each lot
 * within its blend pulls the ground toward its floor with a weight that grows without bound at the apron, so a lot
 * alone blends as `floor + (profile - floor) * smoothstep`, and lots on different floors meet in a slope rather than a
 * seam where the nearest lot changes. Within aprons the nearest lot wins, ties by key; a weight that rounds to one holds
 * like an apron, so the pull never divides by zero.
 * @param {number} profile
 * @param {readonly GroundLot[]} lots
 * @param {Point} point
 * @returns {number | undefined}
 */
export const lotHeight = (profile, lots, [x, z]) => {
  /** @type {GroundLot | undefined} */
  let holding;
  let nearest = Number.POSITIVE_INFINITY;
  let pull = 0;
  let pulled = 0;
  for (const lot of lots) {
    const apron = lotBlendDistance(lot.rect, x, z);
    if (apron >= LOT_BLEND_M) {
      continue;
    }
    const weight = 1 - smoothstep(apron / LOT_BLEND_M);
    if (weight >= 1) {
      const distance = rectDistance(lot.rect, x, z);
      if (!holding || distance < nearest || (distance === nearest && lot.key < holding.key)) {
        holding = lot;
        nearest = distance;
      }
    } else {
      const odds = weight / (1 - weight);
      pull += odds;
      pulled += odds * lot.floor;
    }
  }
  if (holding) {
    return holding.floor;
  }
  return pull > 0 ? (profile + pulled) / (1 + pull) : undefined;
};

/**
 * @param {BoundedProfile} layout
 * @param {readonly GroundLot[]} lots
 * @param {Point} point
 * @param {number} natural
 */
export const layoutHeight = (layout, lots, point, natural) => {
  const profile = profileHeight(layout, point[0], point[1]);
  const shaped = lotHeight(profile, lots, point);
  if (shaped !== undefined) {
    return shaped;
  }
  const boundary = rectDistance(layout.bounds, point[0], point[1]);
  return profile + (natural - profile) * smoothstep(Math.min(1, boundary / SITE_BLEND_M));
};

/**
 * @param {number} x
 * @param {number} z
 * @returns {Point}
 */
const voxelCentre = (x, z) => [(Math.floor(x * 2) + 0.5) / 2, (Math.floor(z * 2) + 0.5) / 2];

// Standing surface of the actual half-metre voxel at this point, including neighbouring lot transitions.
/**
 * @param {BoundedProfile} layout
 * @param {readonly GroundLot[]} lots
 * @param {number} x
 * @param {number} z
 */
export const standingHeight = (layout, lots, x, z) =>
  Math.round(layoutHeight(layout, lots, voxelCentre(x, z), layout.ground) * 2) / 2 + 0.5;

/** @typedef {{ bounds: Rect; ground: number; terrain: TerrainFeature[]; lots: GroundLot[]; yards: Rect[] }} GroundColumn */

/**
 * The profile and layout height of a site, each column reading only the features and lots that reach it, so a sample
 * costs what is near it rather than every landform and lot of the site. Columns are squares of `span` metres. Lots are
 * read in key order, so the answer does not depend on the order buildings were listed in.
 * @param {BoundedProfile & { yards?: readonly Rect[] | undefined }} layout
 * @param {readonly GroundLot[]} lots
 * @param {number} span
 */
export const groundIndex = (layout, lots, span) => {
  /** @type {Map<number, Map<number, GroundColumn>>} */
  const columns = new Map();
  /** @type {GroundColumn} */
  const open = { bounds: layout.bounds, ground: layout.ground, terrain: [], lots: [], yards: [] };
  /**
   * @param {Rect} reach
   * @param {(column: GroundColumn) => void} add
   */
  const each = (reach, add) => {
    for (let cx = Math.floor(reach.x0 / span); cx <= Math.floor(reach.x1 / span); cx++) {
      let row = columns.get(cx);
      if (!row) {
        row = new Map();
        columns.set(cx, row);
      }
      for (let cz = Math.floor(reach.z0 / span); cz <= Math.floor(reach.z1 / span); cz++) {
        let column = row.get(cz);
        if (!column) {
          column = { bounds: layout.bounds, ground: layout.ground, terrain: [], lots: [], yards: [] };
          row.set(cz, column);
        }
        add(column);
      }
    }
  };
  for (const feature of layout.terrain) {
    each(featureReach(feature), (column) => column.terrain.push(feature));
  }
  for (const yard of layout.yards || []) {
    each(yard, (column) => column.yards.push(yard));
  }
  // A cell-centre distance reaches a quarter metre past the rectangle, so the reach keeps a margin.
  const lotReach = LOT_REACH_M + 1;
  const ordered = lots.slice().sort((a, b) => (a.key < b.key ? -1 : Number(a.key > b.key)));
  for (const lot of ordered) {
    const r = lot.rect;
    each({ x0: r.x0 - lotReach, z0: r.z0 - lotReach, x1: r.x1 + lotReach, z1: r.z1 + lotReach }, (column) =>
      column.lots.push(lot),
    );
  }
  /**
   * @param {number} x
   * @param {number} z
   */
  const at = (x, z) => {
    const row = columns.get(Math.floor(x / span));
    if (!row) {
      return open;
    }
    return row.get(Math.floor(z / span)) || open;
  };
  return {
    /**
     * @param {number} x
     * @param {number} z
     */
    profile: (x, z) => profileHeight(at(x, z), x, z),
    /**
     * @param {number} x
     * @param {number} z
     */
    onPlot: (x, z) => {
      const column = at(x, z);
      return (
        column.yards.some((r) => x >= r.x0 && x < r.x1 && z >= r.z0 && z < r.z1) ||
        column.lots.some((lot) => lotBlendDistance(lot.rect, x, z) === 0)
      );
    },
    /**
     * @param {Point} point
     * @param {number} natural
     */
    height: (point, natural) => {
      const column = at(point[0], point[1]);
      return layoutHeight(column, column.lots, point, natural);
    },
    /**
     * @param {number} x
     * @param {number} z
     */
    standing: (x, z) => {
      const centre = voxelCentre(x, z);
      const column = at(centre[0], centre[1]);
      return Math.round(layoutHeight(column, column.lots, centre, layout.ground) * 2) / 2 + 0.5;
    },
  };
};
