import type { Vec3 } from '../core/coords.ts';
import type { Rng } from '../core/random.ts';
import { type Scale, standingPosition } from '../core/scale.ts';
import type { WorldSetup } from './worldSetup.ts';

/** What a probe found at a candidate: its columns are not loaded yet, a body cannot stand there, or it can. */
export type ReentrySpawnProbe = 'unready' | 'blocked' | 'clear';

/**
 * Where a new character enters the running world: the start's own spawn, and while a pick is blocked, a seeded
 * random spot within the radius of that blocked pick; see `packages/deadvox/DESIGN.md`, "Character".
 */
export class ReentrySpawnSearch {
  private readonly setup: Pick<WorldSetup, 'spawn' | 'groundAt'>;
  private readonly scale: Scale;
  private readonly radiusMetres: number;
  private readonly rng: Rng;
  private metres: Vec3;

  constructor(setup: Pick<WorldSetup, 'spawn' | 'groundAt'>, scale: Scale, radiusMetres: number, rng: Rng) {
    this.setup = setup;
    this.scale = scale;
    this.radiusMetres = radiusMetres;
    this.rng = rng;
    this.metres = [...setup.spawn.pos];
  }

  /** The spot the search tries next, in blocks. */
  get candidate(): Vec3 {
    return standingPosition(this.metres, this.scale);
  }

  /** The spawn's facing, kept for every pick so the new character looks the way the start was authored. */
  get yaw(): number {
    return this.setup.spawn.yaw;
  }

  /**
   * Probes up to `attempts` candidates and returns the first clear one; stops early at a candidate whose columns
   * are not loaded, so the caller can stream them in and ask again.
   */
  advance(probe: (candidate: Vec3) => ReentrySpawnProbe, attempts: number): Vec3 | undefined {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const { candidate } = this;
      const found = probe(candidate);
      if (found === 'clear') {
        return candidate;
      }
      if (found === 'unready') {
        return undefined;
      }
      this.pickNear();
    }
    return undefined;
  }

  private pickNear(): void {
    const angle = this.rng.range(0, 2 * Math.PI);
    const distance = this.radiusMetres * Math.sqrt(this.rng.next());
    const x = this.metres[0] + Math.cos(angle) * distance;
    const z = this.metres[2] + Math.sin(angle) * distance;
    this.metres = [x, this.setup.groundAt(x, z), z];
  }
}
