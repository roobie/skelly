// What the look fixtures of Holdout's sites do to the ordinary land they import.

/** The land's asks with the named compound's chance taken off, so the look that reviews it shows it on every seed. */
export const alwaysThere = <A extends { id: string }>(asks: readonly A[], id: string): A[] =>
  asks.map((ask) => {
    if (ask.id !== id) {
      return ask;
    }
    const { chance: _chance, ...always } = ask as A & { chance?: number };
    return always as unknown as A;
  });
