import type { SiteLayoutDef } from './schema.ts';
import type { Rect } from './site.ts';

/** Public paths deliberately published by a generation owner, never inferred from generated blocks. */
interface PublicRoad {
  readonly kind: 'road';
  readonly bounds: Rect;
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

/** A layout's tracks as it publishes them. */
export const publicTracks = (tracks: SiteLayoutDef['tracks']): PublicCartographicFeature[] =>
  tracks.map(({ points, width, surface }) => ({ kind: 'track', points, width, surface }));
