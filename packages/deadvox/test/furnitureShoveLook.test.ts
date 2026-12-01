import { soundTier } from '@skelly/engine/internal/core/agentPerception.ts';
import { placementOf } from '@skelly/engine/internal/core/authoredPlacement.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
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

// The hits look wakes one actor at a time only while no actor hears another arena's fight through the walls, which
// the engine's hearing rule decides and the layout's spacing has to keep true.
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
  const arenas = layout.buildings.map((building) => {
    const placement = placementOf(registry, building, layout.lootContext);
    const [width, depth] = footprint(placement);
    const size: Vec3 = [width, placement.template.size[1], depth];
    const cells = cellsWithin(placement.origin, size);
    const actor = layout.actors.find(({ position }) => {
      const [x, y, z] = position.map((metres) => Math.floor(metres / BLOCK_SIZE));
      return placedBlockAt(placement, [x!, y!, z!]) !== undefined;
    });
    const blocks = cells.flatMap((cell) => registry.blocks[placedBlockAt(placement, cell) ?? 0] ?? []);
    const pieces = placedPieces(placement).map((piece) => ({ piece, def: registry.furniture.get(piece.furniture)! }));
    // A blow can land on any wall or piece of the arena it is fought in.
    const loudestBlowMetres = Math.max(
      ...blocks
        .filter(({ solid }) => solid)
        .map(
          ({ material }) => registry.sounds.get(registry.blockMaterials.get(material)!.blowSound)!.noise!.radiusMetres,
        ),
      ...pieces.map(
        ({ def }) => registry.sounds.get(registry.furnitureMaterials.get(def.material)!.blowSound)!.noise!.radiusMetres,
      ),
    );
    const pieceCells = (door: boolean) =>
      pieces
        .filter(({ def }) => (def.door !== undefined) === door && def.solid !== false)
        .flatMap(({ piece }) => cellsWithin(piece.pos, piece.size));
    return { placement, cells, actor, loudestBlowMetres, doorCells: pieceCells(true), otherCells: pieceCells(false) };
  });
  const key = ([x, y, z]: Vec3) => `${x},${y},${z}`;

  let pairs = 0;
  for (const fight of arenas) {
    for (const listener of arenas) {
      if (listener === fight || !listener.actor) {
        continue;
      }
      // The fight's own door stands open; every other arena's door is shut.
      const solidPieces = new Set(
        arenas.flatMap((arena) => [...arena.otherCells, ...(arena === fight ? [] : arena.doorCells)]).map(key),
      );
      const isSolid = (x: number, y: number, z: number): boolean => {
        const cell: Vec3 = [Math.floor(x), Math.floor(y), Math.floor(z)];
        return (
          solidPieces.has(key(cell)) ||
          arenas.some(({ placement }) => registry.blocks[placedBlockAt(placement, cell) ?? 0]?.solid === true)
        );
      };
      const open = (cells: Vec3[]) => cells.filter(([x, y, z]) => !isSolid(x, y, z));
      const def = registry.actors.get(listener.actor.type)!;
      const heard = open(listener.cells)
        .filter(([x, y, z]) => isSolid(x, y - 1, z))
        .flatMap(([x, y, z]) =>
          open(fight.cells).flatMap((source) => {
            const tier = soundTier({
              def,
              from: [x + 0.5, y, z + 0.5],
              source: { pos: [source[0] + 0.5, source[1], source[2] + 0.5], radiusMetres: fight.loudestBlowMetres },
              blockSize: BLOCK_SIZE,
              isSolid,
              tuning,
            });
            return tier ? [{ listener: def.id, at: [x, y, z], from: source, tier }] : [];
          }),
        );
      expect(heard).toEqual([]);
      pairs += 1;
    }
  }
  expect(pairs).toBeGreaterThan(0);
});
