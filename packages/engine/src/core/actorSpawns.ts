import type { ActorSystem } from './actorSystem.ts';
import { SECONDS_PER_DAY, SPAWN_TIME_NAMES, type SpawnTimeWindow, spawnWindowOpen } from './clock.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { type Registry, requireDayCycle } from './content.ts';
import { memberKeysMatch } from './savedParticipation.ts';
import type { ActorSpawn, HordeSpawn, Site } from './site.ts';
import { freezeSnapshot } from './snapshotData.ts';

/** Chunk-driven spawns with session-lifetime de-duplication: killed actors stay gone. */
export interface ActorColumnLoad {
  cx: number;
  cz: number;
  site: Pick<Site, 'actorsIn' | 'hordesIn'>;
  registry: Registry;
  actors: ActorSystem;
}

export interface ActorSpawnAdvance {
  calendar: number;
  registry: Registry;
  actors: ActorSystem;
}

interface PendingSpawn {
  spawn: ActorSpawn & { window: SpawnTimeWindow };
  cx: number;
  cz: number;
}

export interface ActorSpawnEligibility {
  members: string[];
  instances: (PendingSpawn & { key: string })[];
}

export class ActorSpawner {
  private readonly spawned = new Set<string>();
  private readonly pending = new Map<string, PendingSpawn>();
  private readonly eligible = new Map<string, PendingSpawn>();

  snapshotEligibility(): ActorSpawnEligibility {
    const entries = [...this.eligible].sort(([a], [b]) => compareCodeUnits(a, b));
    return freezeSnapshot({
      members: entries.map(([key]) => key),
      instances: entries.map(([key, instance]) => ({ key, ...structuredClone(instance) })),
    });
  }

  restoreEligibility(state: ActorSpawnEligibility, knownActor: (id: string) => boolean): void {
    const instances = new Map(state.instances.map(({ key, ...instance }) => [key, instance]));
    const validTime = (time: unknown): boolean =>
      SPAWN_TIME_NAMES.some((name) => name === time) ||
      (typeof time === 'number' && Number.isFinite(time) && time >= 0 && time < SECONDS_PER_DAY);
    if (
      !memberKeysMatch(
        state.members,
        state.instances.map(({ key }) => key),
      ) ||
      state.instances.some(
        ({ key, spawn, cx, cz }) =>
          this.spawned.has(key) ||
          !Number.isSafeInteger(cx) ||
          !Number.isSafeInteger(cz) ||
          !knownActor(spawn.type) ||
          spawn.pos.length !== 3 ||
          spawn.pos.some((value) => !Number.isFinite(value)) ||
          key !== `${spawn.type}:${spawn.pos.join(',')}` ||
          !validTime(spawn.window.fromGameTimeOfDay) ||
          (spawn.window.toGameTimeOfDay !== undefined && !validTime(spawn.window.toGameTimeOfDay)),
      )
    ) {
      throw new Error('Invalid delayed actor eligibility');
    }
    this.pending.clear();
    this.eligible.clear();
    for (const [key, instance] of instances) {
      this.eligible.set(key, structuredClone(instance));
    }
  }

  snapshotState(): readonly string[] {
    return freezeSnapshot([...this.spawned].sort());
  }

  restoreState(state: readonly string[]): void {
    if (new Set(state).size !== state.length || state.some((key) => typeof key !== 'string')) {
      throw new Error('Invalid actor spawn ledger');
    }
    this.spawned.clear();
    this.pending.clear();
    this.eligible.clear();
    for (const key of state) {
      this.spawned.add(key);
    }
  }

  onColumn({ cx, cz, site, registry, actors }: ActorColumnLoad): void {
    for (const [key, instance] of this.eligible) {
      if (instance.cx === cx && instance.cz === cz) {
        this.pending.set(key, instance);
      }
    }
    for (const spawn of site.actorsIn(cx, cz)) {
      this.consider(spawn, { cx, cz, registry, actors });
    }
    for (const horde of site.hordesIn?.(cx, cz) ?? []) {
      this.spawnHorde(horde, registry, actors);
    }
  }

  private spawnHorde(horde: HordeSpawn, registry: Registry, actors: ActorSystem): void {
    const type = registry.actors.get(horde.type);
    const key = `horde:${horde.id}`;
    if (!type || this.spawned.has(key)) {
      return;
    }
    if (horde.releaseTarget) {
      actors.releaseHorde(key, type, {
        center: horde.pos,
        count: horde.members,
        target: horde.releaseTarget,
        ...(horde.outfitMix === undefined ? {} : { outfitMix: horde.outfitMix }),
      });
    } else {
      actors.addHorde(key, type, horde.pos, horde.members, horde.outfitMix);
    }
    this.spawned.add(key);
  }

  /** Reconsiders only markers in columns already loaded. */
  advance({ calendar, registry, actors }: ActorSpawnAdvance): void {
    // Restore can load columns in another order; preserve marker-to-id and RNG assignment.
    const pending = [...this.pending].sort(([left], [right]) => compareCodeUnits(left, right));
    for (const [key, { spawn }] of pending) {
      if (this.spawned.has(key)) {
        this.pending.delete(key);
      } else if (spawnWindowOpen(calendar, spawn.window, requireDayCycle(registry))) {
        this.spawnOnce(key, spawn, registry, actors);
        this.pending.delete(key);
      }
    }
  }

  /** A closed-window marker is eligible only while the column that contains it stays loaded. */
  unloadColumn(cx: number, cz: number): void {
    for (const [key, pending] of this.pending) {
      if (pending.cx === cx && pending.cz === cz) {
        this.pending.delete(key);
      }
    }
  }

  private consider(
    spawn: ActorSpawn,
    { cx, cz, registry, actors }: Pick<ActorColumnLoad, 'cx' | 'cz' | 'registry' | 'actors'>,
  ): void {
    const key = `${spawn.type}:${spawn.pos.join(',')}`;
    if (this.spawned.has(key)) {
      return;
    }
    if (spawn.window) {
      const instance = this.eligible.get(key) ?? { spawn: structuredClone({ ...spawn, window: spawn.window }), cx, cz };
      this.eligible.set(key, instance);
      this.pending.set(key, instance);
      return;
    }
    this.spawnOnce(key, spawn, registry, actors);
  }

  private spawnOnce(key: string, spawn: ActorSpawn, registry: Registry, actors: ActorSystem): void {
    const type = registry.actors.get(spawn.type);
    if (type) {
      this.spawned.add(key);
      this.eligible.delete(key);
      actors.addOccupant(type, spawn.pos, [1, 0, 0], spawn.outfitMix);
    }
  }
}
