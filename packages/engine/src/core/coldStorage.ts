import { FOOD_EXPOSURE_DENOMINATOR } from './food.ts';
import type { PowerWork } from './power.ts';

interface ColdPiece {
  readonly uid: () => number | undefined;
  readonly rate: number;
}

/**
 * The cold stores' share of the network's work. At the end of every stretch a served store's contents are settled at its
 * rate, so they are never behind the network's time, and a change of service needs no history: the stretch that first
 * differs finds them settled to its start. Nothing about it is saved: a save copies the contents as they stand.
 */
export class ColdStorage implements PowerWork {
  private readonly pieces = new Map<string, ColdPiece>();
  /** By device id, the pieces whose contents age cold. */
  private readonly cold = new Map<string, { readonly uid: number; readonly rate: number }>();
  private readonly age: (uid: number, beforeGameMilliseconds: number, rate: number) => void;

  /** `age` settles what a piece holds up to this long before the network's time, at this rate. */
  constructor(age: (uid: number, beforeGameMilliseconds: number, rate: number) => void) {
    this.age = age;
  }

  /** `rate` is in parts of `FOOD_EXPOSURE_DENOMINATOR`; `uid` answers only while the piece is in the world. */
  bind(consumerId: string, uid: () => number | undefined, rate: number): void {
    this.pieces.set(consumerId, { uid, rate });
  }

  unbind(consumerId: string): void {
    this.pieces.delete(consumerId);
    this.cold.delete(consumerId);
  }

  /** The rate food in this piece ages at. */
  rate(uid: number): number {
    for (const piece of this.cold.values()) {
      if (piece.uid === uid) {
        return piece.rate;
      }
    }
    return FOOD_EXPOSURE_DENOMINATOR;
  }

  /** A cold store asks for power whether or not it holds anything, so it never sets a stretch's length. */
  readonly remainingGameMilliseconds: PowerWork['remainingGameMilliseconds'] = () => undefined;

  settle(elapsedGameMilliseconds: number, served: readonly string[]): void {
    if (elapsedGameMilliseconds === 0) {
      return;
    }
    for (const [id, piece] of this.pieces) {
      // A piece whose column has not arrived cools nothing, so food furnished into it has aged at the usual rate.
      const uid = served.includes(id) ? piece.uid() : undefined;
      if (uid === undefined) {
        this.cold.delete(id);
        continue;
      }
      if (this.cold.get(id)?.uid !== uid) {
        this.age(uid, elapsedGameMilliseconds, FOOD_EXPOSURE_DENOMINATOR);
        this.cold.set(id, { uid, rate: piece.rate });
      }
      this.age(uid, 0, piece.rate);
    }
  }
}
