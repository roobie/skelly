import type { Motion } from '@skelly/motion/motion';

type Vec3 = readonly [number, number, number];

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The middle of the pivots `parts` turn about, which a view aims at; none for no part that turns. */
export const pivotsCentre = (parts: readonly { readonly motion: Motion }[]): Vec3 | undefined => {
  const pivots = parts.flatMap(({ motion }) =>
    motion.stages.flatMap((stage) => (stage.kind === 'slide' ? [] : [stage.axis.from])).slice(0, 1),
  );
  return pivots.length === 0
    ? undefined
    : [mean(pivots.map(([x]) => x)), mean(pivots.map(([, y]) => y)), mean(pivots.map(([, , z]) => z))];
};
