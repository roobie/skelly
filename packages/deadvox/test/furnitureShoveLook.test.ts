import { soundTier } from '@skelly/engine/internal/core/agentPerception.ts';
import { placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { boxCentre, type Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { TEMPLATE_BLOCK_SIZE as BLOCK_SIZE } from '@skelly/engine/internal/core/settlementSpawns.ts';
import { footprint, placedBlockAt, placedPieces } from '@skelly/engine/internal/core/templates.ts';
import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { expect, it } from 'vitest';
import hitsLookLayouts from '../mods/skelly.deadvox.scenario.test-house.enemy-hits-look/layouts.json' with {
  type: 'json',
};
import hitsLookManifest from '../mods/skelly.deadvox.scenario.test-house.enemy-hits-look/pack/manifest.json' with {
  type: 'json',
};
import shoveLookLayouts from '../mods/skelly.deadvox.scenario.test-house.furniture-shove-look/layouts.json' with {
  type: 'json',
};
import shoveLookManifest from '../mods/skelly.deadvox.scenario.test-house.furniture-shove-look/pack/manifest.json' with {
  type: 'json',
};
import { productModIntake } from '../src/product/mods.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

// A bash strike is optional on an actor, so validate passes an actor that cannot bash; the look would then show a
// pen or a door that never opens instead of the rule it is built to show.
it.each([
  { look: 'furniture shove look', id: shoveLookManifest.id, layouts: shoveLookLayouts.layouts },
  { look: 'enemy hits look', id: hitsLookManifest.id, layouts: hitsLookLayouts.layouts },
])('places only actors whose bash resolves to a body strike in the $look', ({ id, layouts }) => {
  const query = new URLSearchParams({ 'start-mod': id });
  const { content } = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], { startMod: { form: 'id', id } }),
  );
  expect(content.issues).toEqual([]);
  const { actors, meleeClasses } = content.registry;
  const types = [...new Set(layouts.flatMap((layout) => layout.actors.map(({ type }) => type)))];

  expect(types).not.toEqual([]);
  expect(types.filter((type) => !meleeClasses.get(actors.get(type)?.bashStrike ?? '')?.body)).toEqual([]);
});

const cellsWithin = ([x0, y0, z0]: Vec3, [sx, sy, sz]: Vec3): Vec3[] =>
  Array.from(
    { length: sx * sy * sz },
    (_, i): Vec3 => [x0 + (i % sx), y0 + Math.floor(i / (sx * sz)), z0 + (Math.floor(i / sx) % sz)],
  );

const key = ([x, y, z]: Vec3) => `${x},${y},${z}`;
const faces: Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

// The hits look wakes one actor at a time only while no actor hears a blow struck in another arena's fight through
// the walls, as the engine's hearing rule ranks it from where the engine sounds that blow.
it("keeps every enemy hits look actor out of earshot of another arena's fight", () => {
  const { id } = hitsLookManifest;
  const { content } = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(new URLSearchParams({ 'start-mod': id })), [], {
      startMod: { form: 'id', id },
    }),
  );
  const { registry } = content;
  const layout = registry.layouts.get(hitsLookLayouts.layouts[0]!.id)!;
  const tuning = [...registry.senses.values()].find(({ capability }) => capability === 'player')!;
  /** The loudest blow a material can sound, whether or not the blow records damage. */
  const noiseMetres = (blowSounds: Readonly<Record<string, string>>) => {
    const radii = Object.values(blowSounds).flatMap((sound) => {
      const noise = registry.sounds.get(sound)?.noise;
      return noise?.enabled ? [noise.radiusMetres] : [];
    });
    return radii.length === 0 ? undefined : Math.max(...radii);
  };
  const arenas = layout.buildings.map((building) => {
    const placement = placementOf(registry, building, layout.lootContext);
    const [width, depth] = footprint(placement);
    const pieces = placedPieces(placement).map((piece) => ({
      ...piece,
      def: registry.furniture.get(piece.furniture)!,
    }));
    const blockAt = (cell: Vec3) => registry.blocks[placedBlockAt(placement, cell) ?? 0];
    return {
      placement,
      cells: cellsWithin(placement.origin, [width, placement.template.size[1], depth]),
      pieces,
      blockAt,
    };
  });
  const arenaAt = (cell: Vec3) => arenas.find(({ placement }) => placedBlockAt(placement, cell) !== undefined);
  const listeners = layout.actors.map(({ type, position }) => ({
    def: registry.actors.get(type)!,
    arena: arenaAt(position.map((metres) => Math.floor(metres / BLOCK_SIZE)) as Vec3),
  }));
  expect(listeners.filter(({ arena }) => !arena).map(({ def }) => def.id)).toEqual([]);
  expect(arenas.flatMap((arena, i) => (listeners.some((listener) => listener.arena === arena) ? [] : [i]))).toEqual([]);

  const checked: { fight: number; listener: string; evaluated: number }[] = [];
  for (const [index, fight] of arenas.entries()) {
    // The fight's own door stands open; every other arena's door is shut.
    const solidPieces = new Set(
      arenas
        .flatMap((arena) => arena.pieces.filter(({ def }) => def.solid !== false && !(arena === fight && def.door)))
        .flatMap(({ pos, size }) => cellsWithin(pos, size))
        .map(key),
    );
    const isSolid = (x: number, y: number, z: number): boolean => {
      const cell: Vec3 = [Math.floor(x), Math.floor(y), Math.floor(z)];
      return solidPieces.has(key(cell)) || arenas.some(({ blockAt }) => blockAt(cell)?.solid === true);
    };
    const inside = new Set(fight.cells.filter((cell) => !isSolid(...cell)).map(key));
    // A blow lands on any block face or piece a fighter inside the arena can reach, and sounds where the engine sounds it.
    const sources = [
      ...fight.cells
        .filter(
          (cell) =>
            fight.blockAt(cell)?.solid &&
            faces.some((face) => inside.has(key([0, 1, 2].map((i) => cell[i]! + face[i]!) as Vec3))),
        )
        .map((cell) => ({
          pos: boxCentre(cell, [1, 1, 1]),
          radiusMetres: noiseMetres(registry.blockMaterials.get(fight.blockAt(cell)!.material)!.blowSounds),
        })),
      ...fight.pieces.map(({ pos, size, def }) => ({
        pos: boxCentre(pos, size),
        radiusMetres: noiseMetres(registry.furnitureMaterials.get(def.material)!.blowSounds),
      })),
    ].flatMap(({ pos, radiusMetres }) => (radiusMetres === undefined ? [] : [{ pos, radiusMetres }]));
    for (const listener of listeners.filter(({ arena }) => arena !== fight)) {
      let evaluated = 0;
      const heard = listener
        .arena!.cells.filter(([x, y, z]) => !isSolid(x, y, z) && isSolid(x, y - 1, z))
        .flatMap(([x, y, z]) =>
          sources.flatMap((source) => {
            evaluated += 1;
            const from: Vec3 = [x + 0.5, y, z + 0.5];
            const tier = soundTier({ def: listener.def, from, source, blockSize: BLOCK_SIZE, isSolid, tuning });
            return tier ? [{ listener: listener.def.id, from, source, tier }] : [];
          }),
        );
      expect(heard).toEqual([]);
      checked.push({ fight: index, listener: listener.def.id, evaluated });
    }
  }
  expect(checked).not.toEqual([]);
  expect(checked.filter(({ evaluated }) => evaluated === 0)).toEqual([]);
});
