import { expect, it } from 'vitest';
import type { Vec3 } from '../src/core/coords.ts';
import { emptyGlassMemory, type GlassPulse, heardGlass } from '../src/core/glassHearing.ts';

const pulse = (id: number, x: number, nowSimSeconds: number): GlassPulse => ({
  id,
  pos: [x, 1, 0],
  radiusMetres: 10,
  expiresAt: nowSimSeconds + 0.5,
  quietUntilSimSeconds: nowSimSeconds + 2,
  emitter: 1000,
  group: null,
});

it('traffic between two remembered crossings keeps both quiet', () => {
  const memory = emptyGlassMemory();
  memory.places = [0, 2].map((x) => ({ pos: [x, 1, 0] as Vec3, quietUntilSimSeconds: 2 }));
  const hear = (id: number, x: number, now: number) =>
    heardGlass(memory, [pulse(id, x, now)], { nowSimSeconds: now, listener: 1 }, () => ({
      tier: 'near',
      distanceMetres: 1,
    }));
  expect(hear(1, 1, 1)).toHaveLength(0);
  expect(hear(2, 2, 2.5)).toHaveLength(0);
});
