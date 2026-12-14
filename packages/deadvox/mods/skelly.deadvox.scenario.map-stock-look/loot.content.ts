import { DESK_TABLE, PILE_TABLE } from './templates.content.ts';

// The desk's table rolls twenty one-cell items into a pocket of fifteen cells, so every seed rejects most of them. The
// pile's table is small because a ground pile that cannot take an item stops the game, not only the map.
const rows = (...items: readonly string[]) => items.map((item) => ({ id: item, item, weight: 1 }));

export default {
  loot: [
    { id: DESK_TABLE, rolls: [20, 20], entries: rows('matches', 'lighter') },
    { id: PILE_TABLE, rolls: [2, 2], entries: rows('matches', 'lighter') },
  ],
};
