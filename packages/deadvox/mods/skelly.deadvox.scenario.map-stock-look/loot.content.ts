import { DESK_TABLE, PILE_TABLE, POCKETS_TABLE } from './templates.content.ts';

// The desk's table deliberately rolls more than its pocket holds, so the look shows rejected rolls. The pile's table
// stays small because a ground pile that cannot take an item stops the game, not only the map.
const rows = (...items: readonly string[]) => items.map((item) => ({ id: item, item, weight: 1 }));

export default {
  loot: [
    { id: DESK_TABLE, rolls: [20, 20], entries: rows('matches', 'lighter') },
    { id: PILE_TABLE, rolls: [2, 2], entries: rows('matches', 'lighter') },
    { id: POCKETS_TABLE, rolls: [1, 1], entries: rows('matches') },
  ],
};
