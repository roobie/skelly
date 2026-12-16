const brass = '#c6b98e';
const steel = '#a9adb0';

export const panelled = {
  hardware: brass,
  relief: 0.012,
  frame: 0.1,
  seam: 0.12,
  fields: [1, 2],
  hinges: { count: 3, length: 0.16, width: 0.05 },
  handle: { kind: 'lever', fromFreeEdge: 0.1, along: 0.5, length: 0.12, thickness: 0.02 },
} as const;

export const flush = {
  hardware: steel,
  relief: 0.008,
  frame: 0.05,
  seam: 0.05,
  fields: [1, 1],
  hinges: { count: 3, length: 0.1, width: 0.06 },
  handle: { kind: 'lever', fromFreeEdge: 0.1, along: 0.5, length: 0.14, thickness: 0.025 },
} as const;

export const ribbed = {
  hardware: steel,
  relief: 0.015,
  frame: 0.06,
  seam: 0.05,
  fields: [5, 1],
  hinges: { count: 4, length: 0.08, width: 0.06 },
  handle: { kind: 'pull', fromFreeEdge: 0.12, along: 0.45, length: 0.5, thickness: 0.03 },
} as const;

export const slatted = {
  hardware: steel,
  relief: 0.012,
  frame: 0,
  seam: 0.03,
  fields: [1, 10],
  hinges: { count: 0, length: 0.1, width: 0.06 },
  handle: { kind: 'bar', fromFreeEdge: 1.5, along: 0.08, length: 0.3, thickness: 0.03 },
} as const;

// Dark hardware stands out against galvanised steel.
export const hatch = {
  hardware: '#4a5053',
  relief: 0.008,
  frame: 0.06,
  seam: 0.06,
  fields: [1, 1],
  hinges: { count: 2, length: 0.2, width: 0.05 },
  handle: { kind: 'ring', fromFreeEdge: 0.14, along: 0.5, length: 0.14, thickness: 0.018 },
} as const;
