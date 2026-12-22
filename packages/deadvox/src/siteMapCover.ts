import type { AuthoredSite } from '@skelly/engine/world';

type Layout = AuthoredSite['layout'];
export type MapCover = AuthoredSite['baselineCover'] & {
  bounds: Layout['bounds'];
  profiles: readonly (string | undefined)[];
};

export const mapCover = (
  { bounds, cover, woodlands }: Pick<Layout, 'bounds' | 'cover' | 'woodlands'>,
  baseline: AuthoredSite['baselineCover'],
): MapCover | undefined => {
  if (!(cover || woodlands.length > 0)) {
    return undefined;
  }
  const profiles = new Set<string | undefined>(cover?.rules.flatMap(({ classes }) => classes));
  for (const { profile } of woodlands) {
    profiles.add(profile);
  }
  if (!cover) {
    profiles.add(undefined);
  }
  return { ...baseline, bounds, profiles: [...profiles] };
};

export const onLayout = ({ bounds }: MapCover, x: number, z: number) =>
  x >= bounds.x0 && x < bounds.x1 && z >= bounds.z0 && z < bounds.z1;

export const coverLabel = (profile: string | undefined) => profile ?? 'Open (unclassified)';

export const coverSwatches = ({ profiles }: MapCover) =>
  profiles.map((profile, index) => {
    // Step by the golden angle so successive classes stay distinct even as the layout gains rules.
    const hue = index * Math.PI * (3 - Math.sqrt(5));
    const rgb = [0, -1, 1].map((phase) => Math.round(124 + 108 * Math.cos(hue + (phase * 2 * Math.PI) / 3)));
    return { profile, label: coverLabel(profile), colour: `rgb(${rgb.join(',')})`, rgb };
  });

export const coverLines = (cover: MapCover, x: number, z: number) => {
  const decision = cover.inspectAt(x, z);
  const lines = [`Cover · ${coverLabel(decision.profile)}`];
  if (decision.source === 'region') {
    lines.push(
      `Region ${decision.index + 1}`,
      `Signed edge ${decision.distance.toFixed(2)} m · noise ${decision.noise.toFixed(2)} m`,
    );
  } else if (decision.source === 'relief') {
    const { raw, adjusted, rule, split } = decision;
    const pair = (a: number, b: number) => `${a.toFixed(3)} → ${b.toFixed(3)}`;
    lines.push(
      `Rule · ${rule}`,
      'Relief → rule input',
      `Height above site ground ${pair(raw.height, adjusted.height)} m`,
      `Slope ${pair(raw.slope, adjusted.slope)} m/m`,
      Number.isFinite(raw.water) ? `Water distance ${pair(raw.water, adjusted.water)} m` : 'No standing water',
    );
    if (split !== undefined) {
      lines.push(`Pair split ${split.toPrecision(4)}`);
    }
  }
  return lines;
};
