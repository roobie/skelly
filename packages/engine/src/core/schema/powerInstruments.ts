import {
  array,
  check,
  finite,
  literal,
  minLength,
  minValue,
  nonEmpty,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  tuple,
  union,
  variant,
} from 'valibot';
import { Color, Count, Id, Name, NonNegative, Positive, PositiveSimSeconds } from './primitives.ts';

const Coordinate = pipe(number(), finite());
const Position = tuple([Coordinate, Coordinate, Coordinate]);
const Dimensions = tuple([Positive, Positive, Positive]);
const Box = strictObject({ position: Position, size: Dimensions, color: Color });
const Boxes = pipe(array(Box), nonEmpty());
/**
 * A round part: its outline, as radii at places along `axis` in rising order, turned about that axis. The axis runs up
 * for y, to the piece's right for x and out of its front for z, and the places count from `position`.
 */
const Turned = strictObject({
  position: Position,
  axis: picklist(['x', 'y', 'z']),
  outline: pipe(
    array(strictObject({ at: Coordinate, radius: NonNegative })),
    minLength(2),
    check(
      (points) => points.every(({ at }, index) => index === 0 || at >= points[index - 1]!.at),
      'a falling outline turns the part inside out',
    ),
    check((points) => points.some(({ radius }) => radius > 0), 'an outline without a radius draws nothing'),
  ),
  sides: pipe(Count, minValue(3)),
  color: Color,
});
const TurretParts = pipe(array(union([Box, Turned])), nonEmpty());

/** The piece axis an instrument face looks out of; the face's own -Z is the axis it looks out of by default. */
export const FACES = ['-z', '+z', '-x', '+x', '-y', '+y'] as const;
export type InstrumentFace = (typeof FACES)[number];

/** The emitting lamp of an instrument: a lens that glows while its reading holds, and casts a light of its own. */
const LampSchema = strictObject({
  position: Position,
  size: Dimensions,
  color: Color,
  emissive: Positive,
  intensity: Positive,
  radius: Positive,
});

/** The power switch, posed by its switch intent; a housing with one is switched only there. */
const SwitchSchema = strictObject({ on: Boxes, off: Boxes });

/** A needle on a plate: it turns from `emptyDegrees` to `fullDegrees`, and each mark stands at its angle. */
const needle = {
  plate: Boxes,
  pivot: Position,
  emptyDegrees: Coordinate,
  fullDegrees: Coordinate,
  markRadius: Positive,
  marks: array(strictObject({ degrees: Coordinate, size: Dimensions, color: Color })),
  pin: Boxes,
};

/** Positions are blocks from the origin cell's centre, in the face's own axes, standing at `offset` in the piece's. */
const placement = {
  offset: Position,
  /** Unset looks out of the piece's -Z. Quarter turns only, so the switch pick boxes stay axis-aligned. */
  face: optional(picklist(FACES)),
  panel: Boxes,
  labels: array(strictObject({ text: Name, position: Position, size: tuple([Positive, Positive]), color: Color })),
};

const PlantInstrumentsSchema = strictObject({
  kind: literal('plant'),
  ...placement,
  run: LampSchema,
  dial: strictObject({
    pivot: Position,
    steps: pipe(array(Coordinate), nonEmpty()),
    bands: record(Name, Count),
    stoppedStep: Count,
    stoppedColor: Color,
    tickBands: record(Id, Name),
    symbols: optional(record(Id, Name)),
    tickRadius: Positive,
    tickSize: Dimensions,
    tickDepth: Coordinate,
    pin: Boxes,
    swayAmplitudeDegrees: NonNegative,
    swayPeriodSimSeconds: PositiveSimSeconds,
  }),
  /** On a housing with slot anchors, a flag's boxes are local to its slot anchor's flag mount instead. */
  flags: array(strictObject({ slot: Id, raised: Boxes, dropped: Boxes })),
  /** The grid's load gauge: its needle rests at `overloadDegrees` while the load is more than all the sources produce. */
  gauge: optional(strictObject({ ...needle, overloadDegrees: Coordinate })),
  switch: optional(SwitchSchema),
});

const ChargerInstrumentsSchema = strictObject({
  kind: literal('charger'),
  ...placement,
  /** Lit while the charger's job advances, which is the simulation's own answer (`SitePower.working`). */
  lamp: LampSchema,
  switch: SwitchSchema,
  /** The held cell's charge: the needle rests at `emptyDegrees` with no cell. */
  dial: strictObject(needle),
  /** The flex, in the piece's own axes: running to the grid while wired in, or lying slack with its plug beside. */
  lead: strictObject({ plugged: Boxes, loose: Boxes }),
  /** A latching button that sits in while a job is set and pops out when it is done or stopped. */
  latch: strictObject({ set: Boxes, clear: Boxes }),
});

/**
 * A turret's head and what its shots look like. Positions are blocks from the turret's pivot in the head's own axes,
 * which look out of -Z.
 */
const TurretInstrumentsSchema = strictObject({
  kind: literal('turret'),
  /** Turns with the head's yaw only. */
  yoke: TurretParts,
  /** Turns with yaw and pitch, as the lens does. */
  head: TurretParts,
  /** Dark without power; it glows from `guard` to `locked` as the lock fills. */
  lens: strictObject({
    position: Position,
    size: Dimensions,
    color: Color,
    glow: Color,
    guard: Positive,
    locked: Positive,
  }),
  /** One shot: a line in the turret's beam colour, a flash where it ends and the light both cast. */
  beam: strictObject({
    widthMetres: Positive,
    lifeRealSeconds: Positive,
    /** The hit's white-hot point and its soft edge: how wide and how long, shorter than the line. */
    flashRadiusMetres: Positive,
    flashLifeRealSeconds: Positive,
    light: strictObject({ intensity: Positive, radiusMetres: Positive }),
  }),
});

/** Positions of a plant's or charger's look are blocks from the origin cell's centre, in the housing's own axes. */
export const PowerInstrumentsSchema = variant('kind', [
  PlantInstrumentsSchema,
  ChargerInstrumentsSchema,
  TurretInstrumentsSchema,
]);
