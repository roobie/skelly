import type { BlockEntity } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type Pose, rotatedPoint, rotationOf } from './orientation.ts';
import type { InstrumentFace } from './schema/powerInstruments.ts';
import type { FurnitureDef } from './schema.ts';
import { shapeAtStep, stockShapeStep } from './stockShape.ts';

/** The part of a piece a use names when it aims at the piece's power switch. */
export const POWER_SWITCH_PART = 'switch';

/** The part of a piece a use names when it aims at a charger's START button. */
export const CHARGER_START_PART = 'start';

type Piece = Pose & { readonly pos: Readonly<Vec3> };
type Look = NonNullable<NonNullable<FurnitureDef['power']>['instruments']>;
interface Row {
  readonly position: Readonly<Vec3>;
  readonly size: Readonly<Vec3>;
}

export interface WorldBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Where a face's own X, Y and Z axes point in the piece's axes; the face looks out of its own -Z. */
const FACE_AXES: Readonly<Record<InstrumentFace, readonly [Vec3, Vec3, Vec3]>> = {
  '-z': [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  '+z': [
    [-1, 0, 0],
    [0, 1, 0],
    [0, 0, -1],
  ],
  '+x': [
    [0, 0, 1],
    [0, 1, 0],
    [-1, 0, 0],
  ],
  '-x': [
    [0, 0, -1],
    [0, 1, 0],
    [1, 0, 0],
  ],
  '+y': [
    [1, 0, 0],
    [0, 0, 1],
    [0, -1, 0],
  ],
  '-y': [
    [1, 0, 0],
    [0, 0, -1],
    [0, 1, 0],
  ],
};

export const faceAxes = ({ face = '-z' }: Pick<Look, 'face'>): readonly [Vec3, Vec3, Vec3] => FACE_AXES[face];

/** A face's point as the piece's own, blocks from the origin cell's centre: the look's offset plus the point turned. */
export const facePoint = (look: Pick<Look, 'face' | 'offset'>, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [ax, ay, az] = faceAxes(look);
  return look.offset.map((value, axis) => value + x * ax[axis]! + y * ay[axis]! + z * az[axis]!) as Vec3;
};

/** A face's box extent in the piece's axes. */
const faceSize = (look: Pick<Look, 'face'>, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [ax, ay, az] = faceAxes(look);
  return [0, 1, 2].map((axis) => Math.abs(x * ax[axis]! + y * ay[axis]! + z * az[axis]!)) as Vec3;
};

/** The world box, in blocks, that a box between two corners in the piece's own blocks fills in its pose. */
const worldBox = (piece: Piece, furniture: FurnitureDef, low: Vec3, high: Vec3): WorldBox => {
  const rotation = rotationOf(piece);
  const [a, b] = [low, high].map((corner) =>
    rotatedPoint(corner, furniture.size, rotation).map((value, axis) => value + piece.pos[axis]!),
  ) as [Vec3, Vec3];
  return {
    min: a.map((value, axis) => Math.min(value, b[axis]!)) as Vec3,
    max: a.map((value, axis) => Math.max(value, b[axis]!)) as Vec3,
  };
};

/**
 * The world boxes, in blocks, of instrument boxes: positions are blocks from the origin cell's centre in the face's own
 * axes, plus the look's offset, as the lamp's are (`src/core/sitePower.ts`, `emitterOf`).
 */
const instrumentBoxes = (piece: Piece, furniture: FurnitureDef, look: Look, rows: readonly Row[]): WorldBox[] =>
  rows.map(({ position, size }) => {
    const centre = facePoint(look, position);
    const half = faceSize(look, size).map((value) => value / 2);
    const [low, high] = [-1, 1].map(
      (side) => centre.map((value, axis) => value + side * half[axis]! + 0.5) as Vec3,
    ) as [Vec3, Vec3];
    return worldBox(piece, furniture, low, high);
  });

/**
 * The world boxes, in blocks, a housing's power switch fills in either pose, so what is picked does not depend on the
 * pose drawn.
 */
export const powerSwitchBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] => {
  const look = furniture.power?.instruments;
  return look?.switch ? instrumentBoxes(piece, furniture, look, [...look.switch.on, ...look.switch.off]) : [];
};

/** The world boxes, in blocks, a charger's START button fills in either pose. */
export const chargerStartBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] => {
  const look = furniture.power?.instruments;
  return look?.kind === 'charger'
    ? instrumentBoxes(piece, furniture, look, [...look.latch.set, ...look.latch.clear])
    : [];
};

/**
 * The world boxes, in blocks, a piece's drawn body fills: the shape it is drawn with at its current stock look, or its
 * whole box when it has none. A held cell that stands over a control hides it from a ray as it does from sight.
 */
export const casingBoxes = (entity: BlockEntity, furniture: FurnitureDef): WorldBox[] =>
  (shapeAtStep(furniture, stockShapeStep(entity, furniture)) ?? [{ position: [0, 0, 0], size: furniture.size }]).map(
    ({ position, size }) =>
      worldBox(entity, furniture, [...position], position.map((value, axis) => value + size[axis]!) as Vec3),
  );

interface Issue {
  path: string;
  message: string;
}

/** On a housing with slot anchors, each slot's flag stands on its anchor's mount, so flags and mounts pair up. */
const flagMountIssues = (furniture: FurnitureDef): Issue[] =>
  (furniture.slotAnchors ?? []).flatMap(({ slot, flagMount }, index) => {
    const look = furniture.power?.instruments;
    const flagged = look?.kind === 'plant' && look.flags.some((flag) => flag.slot === slot);
    if (flagged === (flagMount !== undefined)) {
      return [];
    }
    const message = flagged
      ? `slot "${slot}" has a flag, so its anchor needs a flag mount`
      : `slot "${slot}" has no flag`;
    return [{ path: `.slotAnchors[${index}].flagMount`, message }];
  });

/** A needle turns up from empty through full (and past it to overload on a gauge) within one turn. */
const needleIssues = (path: string, stops: readonly number[]): Issue[] =>
  stops.every((degrees, index) => index === 0 || degrees > stops[index - 1]!) && stops.at(-1)! - stops[0]! < 360
    ? []
    : [{ path, message: 'the needle must rise from empty through full (and overload on a gauge), within one turn' }];

const plantIssues = (registry: Registry, furniture: FurnitureDef, look: Extract<Look, { kind: 'plant' }>): Issue[] => {
  const issues: Issue[] = [];
  const issue = (path: string, message: string) => issues.push({ path: `.power.instruments.${path}`, message });
  const requires = furniture.power!.requires ?? [];
  if (requires.length === 0) {
    issue('dial', 'a condition dial needs required slots');
  }
  if (
    look.flags.length !== requires.length ||
    requires.some(({ slot }) => look.flags.filter((flag) => flag.slot === slot).length !== 1)
  ) {
    issue('flags', 'provide exactly one flag per required slot');
  }
  const bands = claimed(registry.inventory, 'player')?.conditionBands;
  const { dial } = look;
  if (
    !bands ||
    bands.some(({ word }) => dial.bands[word] === undefined) ||
    Object.keys(dial.bands).some((word) => !bands.some((band) => band.word === word))
  ) {
    issue('dial.bands', 'map every condition band, and no others');
  }
  if (
    dial.stoppedStep !== 0 ||
    dial.steps.at(-1)! - dial.steps[0]! >= 360 ||
    dial.steps.some((angle, index) => index > 0 && angle <= dial.steps[index - 1]!) ||
    Object.values(dial.bands).some((step) => step <= dial.stoppedStep || step >= dial.steps.length)
  ) {
    issue('dial.steps', 'steps must rise from a separate bottom stop, with valid producing step references');
  }
  if (bands?.some((band, index) => index > 0 && dial.bands[band.word]! < dial.bands[bands[index - 1]!.word]!)) {
    issue('dial.bands', 'condition bands must not reverse dial steps');
  }
  if (dial.steps.some((angle, index) => index > 0 && dial.swayAmplitudeDegrees * 2 >= angle - dial.steps[index - 1]!)) {
    issue('dial.swayAmplitudeDegrees', 'sway must stay strictly within a step');
  }
  if (
    dial.steps.some((_, index) => index !== dial.stoppedStep && dial.bands[dial.tickBands[String(index)]!] !== index) ||
    Object.keys(dial.tickBands).some(
      (key) =>
        !Number.isSafeInteger(Number(key)) ||
        String(Number(key)) !== key ||
        Number(key) <= dial.stoppedStep ||
        Number(key) >= dial.steps.length,
    )
  ) {
    issue('dial.tickBands', 'each producing tick needs a band mapped to its step');
  }
  if (
    Object.keys(dial.symbols ?? {}).some(
      (key) =>
        !Number.isSafeInteger(Number(key)) ||
        String(Number(key)) !== key ||
        Number(key) < 0 ||
        Number(key) >= dial.steps.length,
    )
  ) {
    issue('dial.symbols', 'symbols must reference valid dial steps');
  }
  if (look.gauge) {
    const { emptyDegrees, fullDegrees, overloadDegrees } = look.gauge;
    issues.push(...needleIssues('.power.instruments.gauge', [emptyDegrees, fullDegrees, overloadDegrees]));
  }
  return issues;
};

/** A charger look reads a charger's own job and cell, so it belongs on a piece that has them. */
const chargerIssues = (furniture: FurnitureDef, look: Extract<Look, { kind: 'charger' }>): Issue[] => [
  ...(furniture.charger ? [] : [{ path: '.power.instruments', message: 'a charger look needs a charger piece' }]),
  ...needleIssues('.power.instruments.dial', [look.dial.emptyDegrees, look.dial.fullDegrees]),
];

export const powerInstrumentIssues = (registry: Registry, furniture: FurnitureDef): Issue[] => {
  const look = furniture.power?.instruments;
  const issues = flagMountIssues(furniture);
  if (!look) {
    return issues;
  }
  return [
    ...issues,
    ...(look.kind === 'plant' ? plantIssues(registry, furniture, look) : chargerIssues(furniture, look)),
  ];
};
