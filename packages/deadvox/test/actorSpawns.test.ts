import type { ActorDef } from '@skelly/engine/content';
import { ActorSpawner } from '@skelly/engine/internal/core/actorSpawns.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import type { ActorSystem } from '@skelly/engine/sim';
import { CHUNK, makeScale, toChunk, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const scale = makeScale(0.5);
const chunkMetres = CHUNK * scale.blockSize;
const markerType = registry.actors.keys().next().value!;
// Always-spawning markers: two share the first column, one sits in the column east of it.
const layout: SiteLayoutDef = {
  id: 'fixture_spawn_ledger',
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  bounds: { x0: 0, z0: 0, x1: chunkMetres * 2, z1: chunkMetres },
  ground: 0,
  terrain: [],
  buildings: [],
  player: { position: [1, 0.5, 1], bearing: 0 },
  actors: [
    { type: markerType, position: [chunkMetres / 4, 0.5, chunkMetres / 2], chance: 1 },
    { type: markerType, position: [chunkMetres / 2, 0.5, chunkMetres / 2], chance: 1 },
    { type: markerType, position: [chunkMetres * 1.5, 0.5, chunkMetres / 2], chance: 1 },
  ],
  woodlands: [],
  tracks: [],
};
const site = new AuthoredSite(1, registry, scale, layout);
const cz = toChunk(layout.actors[0]!.position[2] / scale.blockSize);
const markerColumns = [...new Set(layout.actors.map(({ position }) => toChunk(position[0] / scale.blockSize)))];

interface Spawned {
  type: string;
  pos: Vec3;
}
const actorSystemFor = (spawned: Spawned[]): ActorSystem =>
  ({
    addOccupant: (type: ActorDef, pos: Vec3) => {
      spawned.push({ type: type.id, pos });
      return spawned.length;
    },
    addHorde: () => undefined,
  }) as unknown as ActorSystem;

const markersIn = (cx: number) => site.actorsIn(cx, cz).map(({ type, pos }) => ({ type, pos }));

const load = (spawner: ActorSpawner, spawned: Spawned[], cx: number) => {
  spawner.onColumn({ cx, cz, site, registry, actors: actorSystemFor(spawned) });
};

describe('authored actor spawn persistence', () => {
  const delayed = () => {
    const spawn = { type: markerType, pos: [1, 1, 1] as Vec3, window: { fromGameTimeOfDay: 'midnight' as const } };
    const source = { actorsIn: () => [spawn] };
    const owner = new ActorSpawner();
    owner.onColumn({ cx: 0, cz: 0, site: source, registry, actors: actorSystemFor([]) });
    return { owner, source };
  };

  it('keeps delayed eligibility through unload and save without making an unloaded actor live', () => {
    const { owner, source } = delayed();
    owner.unloadColumn(0, 0);
    const saved = JSON.parse(JSON.stringify(owner.snapshotEligibility()));
    expect(saved.members.length).toBeGreaterThan(0);
    const restored = new ActorSpawner();
    restored.restoreState(owner.snapshotState());
    restored.restoreEligibility(saved, (id) => registry.actors.has(id));
    const spawned: Spawned[] = [];
    const actors = actorSystemFor(spawned);
    restored.advance({ calendar: 0, registry, actors });
    expect(spawned).toEqual([]);
    expect(restored.snapshotEligibility()).toEqual(saved);
    // The admitted descriptor survives even if the running column no longer proposes it.
    restored.onColumn({ cx: 0, cz: 0, site: { actorsIn: () => [] }, registry, actors });
    restored.advance({ calendar: 0, registry, actors });
    expect(spawned).toEqual(source.actorsIn().map(({ type, pos }) => ({ type, pos })));
    expect(restored.snapshotEligibility().members).toEqual([]);
    restored.onColumn({ cx: 0, cz: 0, site: source, registry, actors });
    restored.advance({ calendar: 0, registry, actors });
    expect(spawned).toHaveLength(1);
  });

  it('refuses a missing participating delayed instance', () => {
    const saved = JSON.parse(JSON.stringify(delayed().owner.snapshotEligibility()));
    saved.instances = [];
    expect(() => new ActorSpawner().restoreEligibility(saved, () => true)).toThrow('eligibility');
  });

  it('refuses duplicate and unknown delayed members and keeps an absent marker absent', () => {
    const saved = JSON.parse(JSON.stringify(delayed().owner.snapshotEligibility()));
    saved.members.push(saved.members[0]);
    expect(() => new ActorSpawner().restoreEligibility(saved, () => true)).toThrow('eligibility');
    const unknown = JSON.parse(JSON.stringify(delayed().owner.snapshotEligibility()));
    expect(() => new ActorSpawner().restoreEligibility(unknown, () => false)).toThrow('eligibility');
    const empty = new ActorSpawner();
    const restored = new ActorSpawner();
    restored.restoreEligibility(JSON.parse(JSON.stringify(empty.snapshotEligibility())), () => true);
    expect(restored.snapshotEligibility()).toEqual(empty.snapshotEligibility());
  });

  it('spawns every authored marker on its first column load only, in either load order', () => {
    expect(markerColumns).toHaveLength(2);
    expect(markerColumns.flatMap(markersIn)).toHaveLength(layout.actors.length);
    const [west, east] = markerColumns as [number, number];
    for (const order of [
      [east, west, east],
      [west, east, west],
    ]) {
      const spawner = new ActorSpawner();
      const spawned: Spawned[] = [];
      for (const column of order) {
        load(spawner, spawned, column);
      }
      expect(spawned).toEqual([...new Set(order)].flatMap(markersIn));
    }
  });

  it('restores the spawn ledger without duplicating or losing a marker', () => {
    for (const cx of markerColumns) {
      const expected = markersIn(cx);
      expect(expected.length).toBeGreaterThan(0);
      const beforeSave = new ActorSpawner();
      const savedActors: Spawned[] = [];
      load(beforeSave, savedActors, cx);
      expect(savedActors).toEqual(expected);
      const savedLedger = JSON.parse(JSON.stringify(beforeSave.snapshotState())) as readonly string[];

      const afterLoad = new ActorSpawner();
      afterLoad.restoreState(savedLedger);
      const restoredActors = [...savedActors];
      load(afterLoad, restoredActors, cx);

      expect(afterLoad.snapshotState()).toEqual(savedLedger);
      expect(restoredActors).toEqual(expected);
    }
  });
});
