/** A set that counts its own changes, so a reader keeping an answer drawn from it knows when to drop it. */
export class VersionedSet<T> extends Set<T> {
  private changes = 0;

  get version(): number {
    return this.changes;
  }

  override add(value: T): this {
    if (!this.has(value)) {
      this.changes += 1;
    }
    return super.add(value);
  }

  override delete(value: T): boolean {
    const removed = super.delete(value);
    if (removed) {
      this.changes += 1;
    }
    return removed;
  }

  override clear(): void {
    if (this.size > 0) {
      this.changes += 1;
    }
    super.clear();
  }
}
