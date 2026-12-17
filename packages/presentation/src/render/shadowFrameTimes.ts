/** What the shadow passes cost in one frame, summed over every draw the frame made: the world's and the optic zoom's. */
export interface ShadowFrameTimes {
  /** The whole of every shadow-map pass, the item-lamp passes included. */
  readonly shadowMapsRealMs: number;
  /** The item-lamp passes alone, which the map passes contain. */
  readonly itemShadowRealMs: number;
  readonly itemShadowRedraws: number;
}

/** The part of an item-lamp pass the frame total needs. */
interface ItemPass {
  readonly cpuRealMs: number;
  readonly redraws: readonly number[];
}

/** Sums the shadow passes of the draws a frame makes, since each draw overwrites the last one's stats. */
export class ShadowFrameAccumulator {
  private shadowMapsRealMs = 0;
  private itemShadowRealMs = 0;
  private itemShadowRedraws = 0;

  /** Starts a frame's sums afresh. */
  reset(): void {
    this.shadowMapsRealMs = 0;
    this.itemShadowRealMs = 0;
    this.itemShadowRedraws = 0;
  }

  addMaps(realMs: number): void {
    this.shadowMapsRealMs += realMs;
  }

  addItems({ cpuRealMs, redraws }: ItemPass): void {
    this.itemShadowRealMs += cpuRealMs;
    this.itemShadowRedraws += redraws.reduce((sum, count) => sum + count, 0);
  }

  get times(): ShadowFrameTimes {
    return {
      shadowMapsRealMs: this.shadowMapsRealMs,
      itemShadowRealMs: this.itemShadowRealMs,
      itemShadowRedraws: this.itemShadowRedraws,
    };
  }
}

/** The times of a frame that drew no shadow passes, or whose engine has no shadows. */
export const NO_SHADOW_FRAME_TIMES: ShadowFrameTimes = {
  shadowMapsRealMs: 0,
  itemShadowRealMs: 0,
  itemShadowRedraws: 0,
};
