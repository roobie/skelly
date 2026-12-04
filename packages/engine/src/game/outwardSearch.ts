import type { Vec3 } from '../core/coords.ts';
import type { Rng } from '../core/random.ts';

/** What a probe found at a candidate: its columns are not loaded yet, there is no room there, or there is. */
export type OutwardProbe = 'unready' | 'blocked' | 'clear';

export interface OutwardSearchOptions {
  /** The first spot tried, in metres. */
  readonly origin: Readonly<Vec3>;
  /** The height in metres a pick takes where it lands. */
  readonly heightAt: (x: number, z: number) => number;
  readonly radiusMetres: number;
  readonly rng: Rng;
  /** The candidate a probe is handed for a spot in metres. */
  readonly candidateAt: (metres: Readonly<Vec3>) => Vec3;
}

/**
 * Room near a spot: the spot itself, and while a pick is blocked, a seeded random spot within the radius of that
 * blocked pick. A new character entering the world and a dead character's carried piece both find their place this
 * way; see `packages/deadvox/DESIGN.md`, "Character".
 */
export class OutwardSearch {
  private readonly heightAt: OutwardSearchOptions['heightAt'];
  private readonly radiusMetres: number;
  private readonly rng: Rng;
  private readonly candidateAt: OutwardSearchOptions['candidateAt'];
  private metres: Vec3;

  constructor({ origin, heightAt, radiusMetres, rng, candidateAt }: OutwardSearchOptions) {
    this.heightAt = heightAt;
    this.radiusMetres = radiusMetres;
    this.rng = rng;
    this.candidateAt = candidateAt;
    this.metres = [...origin];
  }

  /** The candidate the search tries next. */
  get candidate(): Vec3 {
    return this.candidateAt(this.metres);
  }

  /**
   * Probes up to `attempts` candidates and returns the first clear one; stops early at a candidate whose columns
   * are not loaded, so the caller can stream them in and ask again.
   */
  advance(probe: (candidate: Vec3) => OutwardProbe, attempts: number): Vec3 | undefined {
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
    this.metres = [x, this.heightAt(x, z), z];
  }
}
