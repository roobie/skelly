/**
 * Derived, never saved: the members each step after `from` changed, oldest first, so a cache derived from a
 * collection can redo only those. A reader keeps the `stamp` it last saw and asks `since` for what changed after it.
 */
export class ChangeJournal<T> {
  private readonly changes: T[] = [];
  private from = 0;

  /** Goes up by one with each recorded change, and past every earlier stamp on a restart. */
  get stamp(): number {
    return this.from + this.changes.length;
  }

  /**
   * Records one change. `members` is how many the collection holds: past one step per member, replaying the journal
   * costs a reader more than looking at every member, so the older half is dropped.
   */
  record(member: T, members: number): void {
    this.changes.push(member);
    if (this.changes.length > members) {
      const dropped = Math.ceil(this.changes.length / 2);
      this.changes.splice(0, dropped);
      this.from += dropped;
    }
  }

  /**
   * The members changed since `stamp`, repeats included; undefined when the journal no longer reaches back that far,
   * after a restart or for a reader far behind, so the reader must look at every member.
   */
  since(stamp: number): readonly T[] | undefined {
    return stamp < this.from || stamp > this.stamp ? undefined : this.changes.slice(stamp - this.from);
  }

  /** Every member may have changed, as after a restore: the journal restarts past every stamp a reader could hold. */
  restart(): void {
    this.from = this.stamp + 1;
    this.changes.length = 0;
  }
}
