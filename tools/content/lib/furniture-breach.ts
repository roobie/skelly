// How hard a piece of furniture is to break and what its damage looks like (`packages/deadvox/DESIGN.md`, "Block
// entities"). Every piece yields to enough strength; these kinds give a piece that sets no breach of its own a value its
// kind implies. A door leaf authors its own, because flimsy and burglary-safe leaves must not yield alike. Ladders and
// scenario goals are kept out of reach of every zombie and weapon by strength, not by a flag; a climbable piece with a
// load limit is not, because its condition is what decides whether it holds a climber. A door authors its
// material, because its forcing methods follow from it; any other piece without one takes the material its surface or
// kind implies.
export interface Breach {
  minimumStrength: number;
  durability: number;
}
export type FurnitureMaterial = 'wood' | 'steel' | 'plastic';
export interface Piece {
  id: string;
  size: [number, number, number];
  door?: object;
  shape?: unknown;
  container?: unknown;
  climbable?: { load?: unknown };
  scenarioGoal?: unknown;
  vehicle?: unknown;
  appearance?: { surface: string };
  cover?: unknown;
  shotTarget?: unknown;
  breach?: Breach;
  material?: string;
  massKg?: number;
  moveSounds?: { lift: string; drag: string };
}

export const light: Breach = { minimumStrength: 3.5, durability: 60 };
export const sturdy: Breach = { minimumStrength: 9, durability: 300 };
export const kept: Breach = { minimumStrength: 40, durability: 4000 };

const has = (object: object, key: string): boolean => Object.hasOwn(object, key);
const leaf = (piece: Piece): boolean => has(piece, 'door') && !(has(piece, 'shape') && has(piece, 'container'));

export function kindOf(piece: Piece): Breach {
  const isKept = has(piece, 'climbable') && !has(piece.climbable!, 'load');
  if (isKept || has(piece, 'scenarioGoal')) return kept;
  if (has(piece, 'vehicle')) return sturdy;
  return light;
}

const surfaces: Record<string, FurnitureMaterial> = { wood: 'wood', 'painted-metal': 'steel', plastic: 'plastic' };
export function materialOf(piece: Piece): FurnitureMaterial {
  if (has(piece, 'appearance')) {
    const surface = piece.appearance!.surface;
    if (!has(surfaces, surface)) throw new Error(`Field does not exist: ${surface}`);
    return surfaces[surface];
  }
  if (has(piece, 'vehicle') || has(piece, 'climbable')) return 'steel';
  return 'wood';
}

// Estimated masses label their source as an estimate rather than claiming a measured property; content may override one.
export function estimatedMassKg(piece: Piece): number {
  const volume = piece.size[0] * piece.size[1] * piece.size[2];
  if (has(piece, 'cover')) return volume / 4;
  if (has(piece, 'shotTarget')) return 5;
  if (has(piece, 'vehicle')) return 10 * volume;
  if (materialOf(piece) === 'steel') return 5 * volume;
  if (materialOf(piece) === 'plastic') return volume;
  return 2 * volume;
}

export const breakable = <P extends Piece>(pieces: P[]) =>
  pieces.map((piece) => {
    if (!(has(piece, 'breach') || !leaf(piece))) throw new Error(`door leaf "${piece.id}" needs its own breach`);
    if (!(has(piece, 'material') || !has(piece, 'door'))) throw new Error(`door "${piece.id}" needs its own material`);
    return {
      ...piece,
      ...(has(piece, 'breach') ? {} : { breach: kindOf(piece) }),
      ...(has(piece, 'material') ? {} : { material: materialOf(piece) }),
      ...(has(piece, 'massKg') ? {} : { massKg: estimatedMassKg(piece) }),
      ...(has(piece, 'moveSounds') ? {} : { moveSounds: { lift: 'furniture_scrape', drag: 'furniture_drag' } }),
      ...(has(piece, 'door')
        ? {
            door: {
              openSound: 'door_open',
              closeSound: 'door_close',
              blockedCloseSound: 'door_blocked_close',
              ...piece.door,
            },
          }
        : {}),
    };
  });

export const breaking = <D extends { furniture: Piece[] }>(document: D) => ({
  ...document,
  furniture: breakable(document.furniture),
});
