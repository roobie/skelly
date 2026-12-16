import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import { fixture } from '../../../../tools/content/lib/start-kit.ts';
import kinds from '../../../mods/skelly.melee-classes/damage-kinds.json' with { type: 'json' };
import materials from '../../../mods/skelly.natural-world/block-materials.json' with { type: 'json' };
import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };
import strikes from '../skelly.deadvox.actors/enemy-strikes.json' with { type: 'json' };
import { site, wallCells } from './layouts.content.ts';

const masonry = materials.blockMaterials.find((material) => material.id === 'masonry');
if (!masonry) {
  throw new Error('Missing masonry');
}
const brute = enemies.actors.find((actor) => actor.id === 'brute_shambler');
if (!brute?.bashStrike) {
  throw new Error('Missing brute shambler bash strike');
}
const slam = strikes.meleeClasses.find((strike) => strike.id === brute.bashStrike);
if (!slam) {
  throw new Error(`Missing strike ${brute.bashStrike}`);
}
const slamKind = kinds.damageKinds.find((kind) => kind.id === slam.body.damageKind);
const resistances: Record<string, number> = masonry.resistance;
const resistance = resistances[slam.body.damageKind];
if (!slamKind?.attributes || resistance === undefined) {
  throw new Error(`Missing impulse scaling or masonry resistance for ${slam.body.damageKind}`);
}

// The strike resolver's strength scaling, at the brute's innate strength against the average of 100.
const strength = brute.attributes?.strength ?? 100;
const blow = slam.body.impulse * (strength / 100) ** slamKind.attributes.impulse.strength.exponent * (1 - resistance);
// Cells need differing numbers of blows, so breaks spread over the recording instead of coming all at once.
const blowsLeft = ([x, y, z]: Vec3) => 1 + (Math.abs(5 * x + 3 * y + 7 * z) % 3);

export default {
  starts: [
    fixture({
      id: 'shadowredrawlook',
      site,
      startTimeGameTimeOfDay: '09:00',
      blockDamage: wallCells.map((cell) => ({ cell, damage: masonry.durability - blow * (blowsLeft(cell) - 0.5) })),
    }),
  ],
};
