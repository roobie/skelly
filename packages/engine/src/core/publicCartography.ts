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

/** What a layout publishes. Paving is published as road: that is what it is to a traveller. */
export const layoutCartography = ({
  paving = [],
  tracks,
}: {
  readonly paving?: readonly { readonly rect: Rect; readonly surface: string }[] | undefined;
  readonly tracks: readonly Pick<PublicTrack, 'points' | 'width' | 'surface'>[];
}): PublicCartographicFeature[] => [
  ...paving.map(({ rect, surface }): PublicRoad => ({ kind: 'road', bounds: rect, surface })),
  ...tracks.map(({ points, width, surface }): PublicTrack => ({ kind: 'track', points, width, surface })),
];
