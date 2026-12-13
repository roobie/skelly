type Range = [number, number];

// Only a table that drops one thing twice needs to name its rows.
// biome-ignore lint/complexity/useMaxParams: the paired libraries take the same positional arguments for the optional ranges and row overrides.
export const item = (
  id: string,
  weight: number,
  count: Range | null = null,
  condition: Range | null = null,
  fill: Range | null = null,
  loose = false,
  row = id,
) => ({
  id: row,
  item: id,
  weight,
  ...(count === null ? {} : { count }),
  ...(condition === null ? {} : { condition }),
  ...(fill === null ? {} : { fill }),
  ...(loose ? { loose: true as const } : {}),
});

export const table = (id: string, weight: number, row = id) => ({ id: row, table: id, weight });
export const nothing = (weight: number, row = 'nothing') => ({ id: row, nothing: true, weight });
