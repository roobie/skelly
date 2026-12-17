import { CONTACT_SKIN } from '@skelly/engine/internal/core/physics.ts';
import { compileAssembly, placedBlockAt } from '@skelly/engine/internal/core/templates.ts';
import { steer } from '@skelly/engine/internal/game/player.ts';
import { createPlayerBody, physicsFor } from '@skelly/engine/sim';
import { BLOCK_SIZE, makeScale, type SolidAt, stepBody, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { site, style } from '../mods/skelly.deadvox.work-sites/site-kit.ts';
import { baseRegistryWith } from './baseRegistry.ts';
import { spec } from './fixtures/work-sites/deck-stair.ts';

const { assembly, mapAssemblies, mapPieces } = site(spec);
const registry = baseRegistryWith([
  { source: spec.id, data: { mapAssemblies, mapPieces, mapStyles: [style(spec.styles[0]!, 'concrete')] } },
]);
const template = compileAssembly(registry, registry.mapAssemblies.get(assembly.id)!, { seed: 0, siteId: spec.id });
const placement = { template, origin: [0, 0, 0] as Vec3, turn: 0 as const };
const solid: SolidAt = (x, y, z) => {
  const block = placedBlockAt(placement, [x, y, z]);
  return block !== undefined && registry.blocks[block]!.solid;
};
const player = registry.player.get('player')!;
const scale = makeScale(BLOCK_SIZE);
const params = physicsFor(scale, player);
const tick = 1 / 60;
const foot = { x: 2, floor: 1 };
const deck = { x: 14, floor: 9 };

it.each([
  { route: 'up onto the deck', from: foot, to: deck },
  { route: 'back down to the foot', from: deck, to: foot },
])('walks standing through the stair hut $route', ({ from, to }) => {
  const body = createPlayerBody(scale, [from.x, from.floor + CONTACT_SKIN, 4], player);
  const direction = Math.sign(to.x - from.x);
  const yaw = (-direction * Math.PI) / 2;
  const intent = { forward: 1, right: 0, jump: false, sprint: false, walk: false };
  for (let i = 0; i < 4 / tick; i++) {
    steer(body, scale, { yaw, intent }, player);
    stepBody(body, tick, solid, params);
    if ((body.pos[0] - to.x) * direction >= 0 && body.onGround) {
      break;
    }
  }
  expect((body.pos[0] - to.x) * direction, `stopped at ${body.pos}`).toBeGreaterThanOrEqual(0);
  expect(body.onGround).toBe(true);
  expect(body.pos[1]).toBeCloseTo(to.floor + CONTACT_SKIN);
  expect(body.height).toBeCloseTo(player.height / BLOCK_SIZE);
});

it('refuses a stair hut too low for the step onto its deck', () => {
  const [ground, upper] = spec.storeys;
  expect(() => site({ ...spec, storeys: [ground!, { ...upper!, height: 4 }] })).toThrow('deck gap');
});
