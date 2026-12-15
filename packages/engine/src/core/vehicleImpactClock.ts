/**
 * The simulation step up to which a body has moved. At any step a body's place and its movement clock have one owner:
 * the active or background actor tick, the player step or a vehicle world. Each owner advances the body only from this
 * step, so no interval is moved twice or lost, whatever rate it runs at, and a handover moves nothing.
 */
export class MovementClock {
  /** The step the body's place is current to; the next owner moves it from here. */
  movedUntil: number;

  constructor(movedUntil: number) {
    this.movedUntil = movedUntil;
  }

  /**
   * Moves the body from where its last owner left it to `to`, by the owner's own `move` over that interval, and records
   * that it has. A body already at or past `to` is left alone.
   */
  advanceTo(to: number, move: (from: number, to: number) => void): void {
    const from = this.movedUntil;
    if (to > from) {
      move(from, to);
      this.movedUntil = to;
    }
  }
}
