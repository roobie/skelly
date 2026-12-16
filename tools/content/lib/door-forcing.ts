import { between } from './skill-curve.ts';

// The expert time is an authoring input, not a second time for the game to read.
export function forcing<T extends { timeSimSeconds: number; fastestTimeSimSeconds: number }>(method: T) {
  const { fastestTimeSimSeconds, ...fields } = method;
  return { ...fields, skills: { mechanics: between(method.timeSimSeconds, fastestTimeSimSeconds, 4) } };
}
