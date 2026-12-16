import type { MapCover } from './siteMapCover.ts';

const SAMPLE_METRES = 8;

export const sampleCover = ({ bounds, profiles, classAt }: Pick<MapCover, 'bounds' | 'profiles' | 'classAt'>) => {
  const width = bounds.x1 - bounds.x0;
  const depth = bounds.z1 - bounds.z0;
  const columns = Math.ceil(width / SAMPLE_METRES);
  const rows = Math.ceil(depth / SAMPLE_METRES);
  const counts = new Map(profiles.map((profile) => [profile, 0]));
  for (let row = 0; row < rows; row++) {
    const z = bounds.z0 + ((row + 0.5) * depth) / rows;
    for (let column = 0; column < columns; column++) {
      const x = bounds.x0 + ((column + 0.5) * width) / columns;
      const profile = classAt(x, z);
      counts.set(profile, counts.get(profile)! + 1);
    }
  }
  return { total: columns * rows, counts: Array.from(counts, ([profile, count]) => ({ profile, count })) };
};

export const coverPercent = (count: number, total: number) => {
  const hundredths = Math.round((count * 10_000) / total);
  if (count > 0 && hundredths === 0) {
    return '<0.01%';
  }
  if (count < total && hundredths === 10_000) {
    return '>99.99%';
  }
  return `${(hundredths / 100).toFixed(2)}%`;
};
