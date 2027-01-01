/** What changed the terrain a chunk is remeshed for, named where the change is made. */
export type TerrainEditSource =
  | 'terrainDamage'
  | 'fire'
  | 'supportCascade'
  | 'rubbleClearing'
  | 'felling'
  | 'digging'
  | 'worldPlacement'
  | 'landing'
  | 'debugBuild';

/** Why a chunk's drawn mesh changed: an edit, the stream loading and unloading terrain, or slopes turned on or off. */
export type MeshSource = TerrainEditSource | 'streaming' | 'ramps';

type SourcesByKey = Map<string, Set<MeshSource>>;

const add = (sources: SourcesByKey, key: string, source: MeshSource): void => {
  const held = sources.get(key);
  if (held) {
    held.add(source);
  } else {
    sources.set(key, new Set([source]));
  }
};

/**
 * The edit sources each chunk's next mesh answers, by chunk key. A chunk has at most one mesh job at a time
 * (`packages/engine/src/game/streamer.ts`, `Streamer`), so the key identifies the job and the workers carry nothing.
 * A chunk with no source held is meshed for streaming.
 */
export class MeshSources {
  private readonly pending: SourcesByKey = new Map();
  private readonly inFlight: SourcesByKey = new Map();

  mark(key: string, source: MeshSource): void {
    add(this.pending, key, source);
  }

  /** The key's mesh job starts: what is pending belongs to it, and later edits belong to the next one. */
  start(key: string): void {
    const sources = this.pending.get(key);
    if (sources) {
      this.pending.delete(key);
      this.inFlight.set(key, sources);
    }
  }

  /** The key's mesh job is drawn. */
  finish(key: string): readonly MeshSource[] | undefined {
    const sources = this.inFlight.get(key);
    this.inFlight.delete(key);
    return sources && [...sources];
  }

  /** The key's mesh job was discarded, so its sources wait for the mesh that replaces it. */
  restore(key: string): void {
    for (const source of this.finish(key) ?? []) {
      add(this.pending, key, source);
    }
  }

  drop(key: string): void {
    this.pending.delete(key);
    this.inFlight.delete(key);
  }
}
