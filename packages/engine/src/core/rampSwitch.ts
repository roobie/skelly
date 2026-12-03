/**
 * Whether a world's ground has its eased slopes, the one switch that both the drawing of terrain and every ground query
 * read, so a slope is walked exactly when it is drawn; see
 * `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`.
 */
export class RampSwitch {
  private value: boolean;
  private readonly watchers = new Set<(on: boolean) => void>();

  constructor(on: boolean) {
    this.value = on;
  }

  get on(): boolean {
    return this.value;
  }

  set(on: boolean): void {
    if (on === this.value) {
      return;
    }
    this.value = on;
    for (const watcher of this.watchers) {
      watcher(on);
    }
  }

  /** Calls `changed` whenever the switch flips. */
  watch(changed: (on: boolean) => void): () => void {
    this.watchers.add(changed);
    return () => this.watchers.delete(changed);
  }
}
