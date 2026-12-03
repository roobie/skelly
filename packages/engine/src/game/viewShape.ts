/** True when a column `dx, dz` columns from the centre column lies within `radius` of it, centre to centre. */
export const withinRadius = (dx: number, dz: number, radius: number): boolean => dx * dx + dz * dz <= radius * radius;

/**
 * The chunk columns around the view's column that the view meshes, reveals and keeps drawn. Simulation residency
 * follows the avatar on its own disc whatever the view's shape, so a shape decides only what is drawn.
 */
export interface ViewShape {
  /**
   * True when the column `dx, dz` columns from the view's column lies within the shape grown by `slack` chunks. Slack
   * keeps a drawn or generated column a little past the shape, so a column on its edge does not churn.
   */
  readonly includes: (dx: number, dz: number, slack: number) => boolean;
  /**
   * No column included at a slack lies farther than this many columns plus the slack from the view's column along
   * either axis.
   */
  readonly extent: number;
}

/** The view's default shape: every column within `radius` of the view's column, centre to centre. */
export const discShape = (radius: number): ViewShape => ({
  includes: (dx, dz, slack) => withinRadius(dx, dz, radius + slack),
  extent: radius,
});

/** Column offsets that `shape` includes at `slack`, nearest first, so the view's own surroundings come first. */
export const shapeOffsets = (shape: ViewShape, slack: number): [number, number][] => {
  const offsets: [number, number][] = [];
  const r = Math.floor(shape.extent + slack);
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      if (shape.includes(dx, dz, slack)) {
        offsets.push([dx, dz]);
      }
    }
  }
  return offsets.sort((a, b) => a[0] ** 2 + a[1] ** 2 - (b[0] ** 2 + b[1] ** 2));
};
