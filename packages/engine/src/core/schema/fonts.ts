import { integer, minValue, number, pipe, regex, strictObject, string } from 'valibot';
import { capabilityField } from './capability.ts';
import { Color, Id, NonNegative, Positive } from './primitives.ts';

/** A font the world letters its faces in (`packages/deadvox/docs/readables.md`, "Sign faces"). */
export const FontSchema = strictObject({
  id: Id,
  capability: capabilityField('fonts'),
  file: pipe(
    string(),
    regex(
      /^assets\/fonts\/[a-z0-9_.-]+\.(?:ttf|otf|woff2?)$/,
      'expected assets/fonts/<name>.ttf, .otf, .woff or .woff2',
    ),
  ),
  /** The font's em in its own design pixels, so the letter atlas draws whole design pixels and a pixel font stays crisp. */
  emPixels: Positive,
  /** Atlas texels per design pixel. */
  rasterScale: pipe(number(), integer(), minValue(1)),
  /** Blocks kept clear between the lettering and the edge of the face. */
  marginBlocks: NonNegative,
  /** Light ink letters a dark face, dark ink a light one. */
  ink: strictObject({ light: Color, dark: Color }),
});
