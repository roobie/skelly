import { type Facing, turnFacing } from '@skelly/engine/world';

interface Pick {
  readonly recipeId: string;
  readonly turns: number;
  /** Fixed at the first turn, so looking around never rotates a chosen orientation underneath it. */
  readonly facing?: Facing;
}

/** The placement recipe whose spot the crosshair picks, with its ghost's turn steps. */
export class PlacementPicking {
  private pick: Pick | undefined;
  private readonly builderFacing: () => Facing;

  /** `builderFacing` is the facing whose front points back along the look. */
  constructor(builderFacing: () => Facing) {
    this.builderFacing = builderFacing;
  }

  get current(): Pick | undefined {
    return this.pick;
  }

  enter(recipeId: string): void {
    this.pick = { recipeId, turns: 0 };
  }

  end(): void {
    this.pick = undefined;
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
      this.pick = { ...this.pick, facing: this.pick.facing ?? this.builderFacing(), turns: this.pick.turns + 1 };
      return true;
    }
    if (action === 'handling.stop') {
      this.end();
    }
    return false;
  }
}
