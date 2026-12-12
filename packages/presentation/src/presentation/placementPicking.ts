import { type Facing, turnFacing } from '@skelly/engine/world';

export type PlacementSubject =
  | { readonly kind: 'recipe'; readonly recipeId: string; readonly chosenUid?: number }
  | { readonly kind: 'item'; readonly itemUid: number };

interface Admission {
  refusal: { reason: string } | undefined;
}

type Pick = PlacementSubject & {
  readonly turns: number;
  /** Fixed at the first turn, so looking around never rotates a chosen orientation underneath it. */
  readonly facing?: Facing;
};

/** The placement recipe whose spot the crosshair picks, with its ghost's turn steps. */
export class PlacementPicking {
  private pick: Pick | undefined;
  private readonly builderFacing: () => Facing;
  private readonly showRefusal: (reason: string) => void;
  canTurn = false;

  /** `builderFacing` is the facing whose front points back along the look. */
  constructor(builderFacing: () => Facing, showRefusal: (reason: string) => void) {
    this.builderFacing = builderFacing;
    this.showRefusal = showRefusal;
  }

  get current(): Pick | undefined {
    return this.pick;
  }

  enter(subject: PlacementSubject, admission: Admission): boolean {
    if (!this.admit(admission)) {
      return false;
    }
    this.canTurn = false;
    this.pick = { ...subject, turns: 0 };
    return true;
  }

  /** Entry and live revalidation share the denial path, so a refused action never owns input. */
  admit({ refusal }: Admission): boolean {
    if (refusal !== undefined) {
      this.end();
      this.showRefusal(refusal.reason);
      return false;
    }
    return true;
  }

  end(): void {
    this.pick = undefined;
    this.canTurn = false;
  }

  /** The facing the ghost's turn steps stand it on, a quarter clockwise per step from its builder-facing front. */
  facing(): Facing {
    let facing = this.pick?.facing ?? this.builderFacing();
    for (let turn = 0; turn < (this.pick?.turns ?? 0) % 4; turn += 1) {
      facing = turnFacing(facing, 1);
    }
    return facing;
  }

  /**
   * Picking's own keys: the turn key turns the ghost, and the stop key ends any picking while still stopping whatever
   * handling is under way. True when the command needs nothing further.
   */
  command(action: string): boolean {
    if (!this.pick) {
      return false;
    }
    if (action === 'carry.turn') {
      if (!this.canTurn) {
        return true;
      }
      this.pick = { ...this.pick, facing: this.pick.facing ?? this.builderFacing(), turns: this.pick.turns + 1 };
      return true;
    }
    if (action === 'handling.stop') {
      this.end();
    }
    return false;
  }
}
