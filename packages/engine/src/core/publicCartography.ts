import type { Rect } from './site.ts';

/** Public paths deliberately published by a generation owner, never inferred from generated blocks. */
interface PublicRoad {
  readonly kind: 'road';
  readonly bounds: Rect;
  /** The block the road is paved with. */
  readonly surface: string;
}

/** A public route described by its centre line and its printed width, in metres. */
interface PublicTrack {
  readonly kind: 'track';
  readonly points: readonly (readonly [number, number])[];
  readonly width: number;
  /** The block the track is made of. */
  readonly surface: string;
}

export type PublicCartographicFeature = PublicRoad | PublicTrack;

/** A layout's paving as it publishes it: a road's rectangle, since that is what it is to a traveller. */
export const publicPaving = (
  paving: readonly { readonly rect: Rect; readonly surface: string }[] = [],
): PublicCartographicFeature[] => paving.map(({ rect, surface }) => ({ kind: 'road', bounds: rect, surface }));

/** A layout's tracks as it publishes them. */
export const publicTracks = (
  tracks: readonly Pick<PublicTrack, 'points' | 'width' | 'surface'>[],
): PublicCartographicFeature[] =>
  tracks.map(({ points, width, surface }) => ({ kind: 'track', points, width, surface }));
