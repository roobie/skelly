// Window bays: a slot that hangs one shared window in a wall, its glass whole or gone, or boarded
// over from the street. A building defines only the pieces that place the window in its wall, since
// a piece carries the building's style and loot context, while the window itself stays shared. Why:
// `packages/deadvox/docs/building-pathway.md`, "Shared pieces".
//
// The windows' source is not migrated yet, so this reads its compiled output.
import windows from '../../../packages/mods/skelly.structures/windows.json' with { type: 'json' };
import type { Boarding, Face, MapPiece, PieceBase, Slot, Vec3 } from './map-types.ts';

export type WindowKind = 'casement' | 'hinged';

interface Pane {
  id: string;
  furniture: string;
  weight: number;
  aftermath?: string[];
  boarding?: Boarding;
}

export interface WindowBays {
  mapPieces: MapPiece[];
  // A bay in the wall facing `face`, whose lowest corner is `at`.
  slot: (id: string, at: Vec3, face: Face) => Slot;
}

const broken = { aftermath: ['broken'] };
const boarded: Pick<Pane, 'boarding' | 'aftermath'> = {
  boarding: { type: 'wood_window_boarding', side: 'front' },
  aftermath: ['boarded'],
};
const panes: Record<WindowKind, Pane[]> = {
  casement: [
    { id: 'clear', furniture: 'clear_casement_window', weight: 3 },
    { ...broken, id: 'broken', furniture: 'broken_casement_window', weight: 2 },
    { ...boarded, id: 'boarded', furniture: 'broken_casement_window', weight: 1 },
  ],
  hinged: [
    { id: 'clear', furniture: 'clear_hinged_window', weight: 3 },
    { ...broken, id: 'broken', furniture: 'broken_hinged_window', weight: 2 },
    { ...boarded, id: 'boarded', furniture: 'broken_hinged_window', weight: 1 },
  ],
};

function sizeOf(id: string): Vec3 {
  const window = windows.furniture.find((candidate) => candidate.id === id);
  if (window === undefined) {
    throw new Error(`no window furniture "${id}"`);
  }
  const [x, y, z] = window.size;
  if (x === undefined || y === undefined || z === undefined) {
    throw new Error(`window furniture "${id}" has no size`);
  }
  return [x, y, z];
}

const across = (face: Face): boolean => face === 'e' || face === 'w';

const cells = (size: Vec3, mark: string): string[][] =>
  Array.from({ length: size[1] }, () => Array.from({ length: size[2] }, () => mark.repeat(size[0])));

// `prefix` names the building's window pieces, `base` carries their style and loot context, `faces`
// lists the wall sides the building's bays face, and `kind` picks the window.
export function windowSlots(prefix: string, base: PieceBase, faces: Face[], kind: WindowKind = 'casement'): WindowBays {
  const [first] = panes[kind];
  if (first === undefined) {
    throw new Error(`no ${kind} pane`);
  }
  const window = sizeOf(first.furniture);
  const size = (face: Face): Vec3 => (across(face) ? [window[2], window[1], window[0]] : window);
  const pieceId = (face: Face, pane: Pane): string => `${prefix}_${face}_${pane.id}`;
  return {
    mapPieces: faces.flatMap((face) =>
      panes[kind].map(
        (pane): MapPiece => ({
          ...base,
          id: pieceId(face, pane),
          size: size(face),
          palette: {
            W: {
              furniture: pane.furniture,
              facing: face,
              fixed: true,
              ...(pane.boarding === undefined ? {} : { boarding: pane.boarding }),
            },
          },
          layers: cells(size(face), 'W'),
          ownership: { layers: cells(size(face), 'S') },
          anchors: {},
          ports: [],
          ...(pane.aftermath === undefined ? {} : { aftermath: pane.aftermath }),
        }),
      ),
    ),
    slot: (id, at, face) => ({
      id,
      at,
      size: size(face),
      turn: 0,
      choices: panes[kind].map((pane) => ({ ref: { kind: 'piece', id: pieceId(face, pane) }, weight: pane.weight })),
    }),
  };
}
