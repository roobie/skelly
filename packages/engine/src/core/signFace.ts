import type { FurnitureDef } from './content.ts';

/** The face a piece letters, in its own blocks before it turns: the front of its board, which looks along -z. */
export interface SignFace {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  /** The plane of the face. */
  readonly z: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A wall-mounted readable letters its title on its board, so what the street shows and what the sign reads cannot
 * drift apart (`packages/deadvox/docs/readables.md`, "Sign faces"). Nothing else is lettered.
 */
export const signFace = (def: Pick<FurnitureDef, 'mount' | 'readable' | 'shape'>): SignFace | undefined => {
  const board = def.mount === 'wall' ? def.shape?.[0] : undefined;
  if (!(board && def.readable)) {
    return undefined;
  }
  const [x, y, z] = board.position;
  const [width, height] = board.size;
  return { text: def.readable.title, x, y, z, width, height };
};
