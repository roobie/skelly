// Ladders and scenario goals default to `kept` only when they have no breach profile of their own.
// A climbable piece with a load limit needs damage because its condition decides whether it holds a climber.
export const light = { minimumStrength: 3.5, durability: 60 };
export const sturdy = { minimumStrength: 9, durability: 300 };
export const kept = { minimumStrength: 40, durability: 4000 };

interface Piece {
  id: string;
  size: readonly number[];
  climbable?: object;
  appearance?: { surface: string };
  door?: object;
  material?: string;
  breach?: object;
  massKg?: number;
  moveSounds?: object;
}

export function kindOf(piece: Piece) {
  if ((piece.climbable && !('load' in piece.climbable)) || 'scenarioGoal' in piece) {
    return kept;
  }
  return 'vehicle' in piece ? sturdy : light;
}

const surfaces = new Map([
  ['wood', 'wood'],
  ['painted-metal', 'steel'],
  ['plastic', 'plastic'],
]);

export function materialOf(piece: Piece) {
  if (piece.appearance) {
    const material = surfaces.get(piece.appearance.surface);
    if (material === undefined) {
      throw new Error(`Unknown furniture surface ${piece.appearance.surface}`);
    }
    return material;
  }
  return 'vehicle' in piece || 'climbable' in piece ? 'steel' : 'wood';
}

export function estimatedMassKg(piece: Piece) {
  const [x, y, z] = piece.size;
  if (x === undefined || y === undefined || z === undefined) {
    throw new Error(`No size for ${piece.id}`);
  }
  const volume = x * y * z;
  if ('cover' in piece) {
    return volume / 4;
  }
  if ('shotTarget' in piece) {
    return 5;
  }
  if ('vehicle' in piece) {
    return 10 * volume;
  }
  const material = materialOf(piece);
  if (material === 'steel') {
    return 5 * volume;
  }
  return material === 'plastic' ? volume : 2 * volume;
}

export const breakable = <T extends Piece>(pieces: readonly T[]) =>
  pieces.map((piece) => {
    // Door leaves vary in strength, and a door's material determines its forcing methods.
    if (piece.door && !('shape' in piece && 'container' in piece) && !piece.breach) {
      throw new Error(`door leaf "${piece.id}" needs its own breach`);
    }
    if (piece.door && piece.material === undefined) {
      throw new Error(`door "${piece.id}" needs its own material`);
    }
    return {
      ...piece,
      breach: piece.breach ?? kindOf(piece),
      material: piece.material ?? materialOf(piece),
      massKg: piece.massKg ?? estimatedMassKg(piece),
      moveSounds: piece.moveSounds ?? { lift: 'furniture_scrape', drag: 'furniture_drag' },
      ...(piece.door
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

export const breaking = <T extends { furniture: readonly Piece[] }>(document: T) => ({
  ...document,
  furniture: breakable(document.furniture),
});
