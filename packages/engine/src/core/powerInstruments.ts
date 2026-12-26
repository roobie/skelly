import type { BlockEntity } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type Pose, rotatedPoint, rotationOf } from './orientation.ts';
import type { InstrumentFace } from './schema/powerInstruments.ts';
import { type PowerSocketDef, socketCorners, socketOutward } from './schema/powerSockets.ts';
import type { FurnitureDef } from './schema.ts';
import { shapeAtStep, stockShapeStep } from './stockShape.ts';

/** The part of a piece a use names when it aims at the piece's power switch. */
export const POWER_SWITCH_PART = 'switch';

/** The part of a piece a use names when it aims at a charger's START button. */
export const CHARGER_START_PART = 'start';

type Piece = Pose & { readonly pos: Readonly<Vec3> };
type Look = NonNullable<NonNullable<FurnitureDef['power']>['instruments']>;
/** A look that stands on a face of its piece; a turret's turns about its pivot instead. */
type FaceLook = Extract<Look, { kind: 'plant' | 'charger' }>;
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

export const faceAxes = ({ face = '-z' }: Pick<FaceLook, 'face'>): readonly [Vec3, Vec3, Vec3] => FACE_AXES[face];

/** A face's point as the piece's own, blocks from the origin cell's centre: the look's offset plus the point turned. */
export const facePoint = (look: Pick<FaceLook, 'face' | 'offset'>, [x, y, z]: Readonly<Vec3>): Vec3 => {
  const [ax, ay, az] = faceAxes(look);
  return look.offset.map((value, axis) => value + x * ax[axis]! + y * ay[axis]! + z * az[axis]!) as Vec3;
};

/** The light an instrument's lamp casts and where it stands; a turret's lens only glows and lights nothing. */
export const instrumentLamp = (look: Look | undefined) => {
  if (look === undefined || look.kind === 'turret') {
    return;
  }
  const { position, color, intensity, radius } = look.kind === 'plant' ? look.run : look.lamp;
  return { offset: facePoint(look, position), shine: { color, intensity, radius } };
};

/** A face's box extent in the piece's axes. */
const faceSize = (look: Pick<FaceLook, 'face'>, [x, y, z]: Readonly<Vec3>): Vec3 => {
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
const instrumentBoxes = (piece: Piece, furniture: FurnitureDef, look: FaceLook, rows: readonly Row[]): WorldBox[] =>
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
  return look && look.kind !== 'turret' && look.switch
    ? instrumentBoxes(piece, furniture, look, [...look.switch.on, ...look.switch.off])
    : [];
};

/** The world boxes, in blocks, a charger's START button fills in either pose. */
export const chargerStartBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] => {
  const look = furniture.power?.instruments;
  return look?.kind === 'charger'
    ? instrumentBoxes(piece, furniture, look, [...look.latch.set, ...look.latch.clear])
    : [];
};

export const FILLER_PART = 'filler';

/** The world box, in blocks, a generator's filler picks on; a piece without a tank has none. */
export const fillerBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] => {
  const filler = furniture.power?.filler;
  return filler
    ? [worldBox(piece, furniture, [...filler.position], filler.position.map((v, i) => v + filler.size[i]!) as Vec3)]
    : [];
};

/**
 * The world boxes, in blocks, the piece's sockets pick on, by socket index, in either pose. They come from content and
 * the pose alone, as `powerSwitchBoxes` does, so what is picked never depends on what is drawn.
 */
export const socketBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] =>
  (furniture.power?.sockets ?? []).map((socket) => worldBox(piece, furniture, ...socketCorners(socket)));

/** The world points, in blocks, a cable meets the piece's sockets at, by socket index: the centre of each pick box. */
export const socketPoints = (piece: Piece, furniture: FurnitureDef): Vec3[] =>
  socketBoxes(piece, furniture).map(({ min, max }) => min.map((value, axis) => (value + max[axis]!) / 2) as Vec3);

/** The world direction each of the piece's sockets faces, by socket index: the way a plug leaves it. */
export const socketDirections = (piece: Piece, furniture: FurnitureDef): Vec3[] =>
  (furniture.power?.sockets ?? []).map((socket) => {
    const { axis, sign } = socketOutward(socket);
    return rotationOf(piece)[axis].map((value) => value * sign) as Vec3;
  });

/**
 * The world box, in blocks, each socket's plug picks on: the socket's pick box carried out along the way the plug
 * leaves, `length` long and at least `half` to each side of its middle, both in blocks.
 */
export const plugBoxes = (piece: Piece, furniture: FurnitureDef, length: number, half: number): WorldBox[] =>
  (furniture.power?.sockets ?? []).map((socket) => {
    const [low, high] = socketCorners(socket);
    const { axis, sign } = socketOutward(socket);
    for (const other of [0, 1, 2].filter((index) => index !== axis)) {
      const middle = (low[other]! + high[other]!) / 2;
      low[other] = Math.min(low[other]!, middle - half);
      high[other] = Math.max(high[other]!, middle + half);
    }
    if (sign > 0) {
      high[axis] += length;
    } else {
      low[axis] -= length;
    }
    return worldBox(piece, furniture, low, high);
  });

/** The world boxes, in blocks, a body shape fills in the piece's pose; the whole piece's box when there is no shape. */
const bodyBoxes = (piece: Piece, furniture: FurnitureDef, shape: readonly Row[] | undefined): WorldBox[] =>
  (shape ?? [{ position: [0, 0, 0] as const, size: furniture.size }]).map(({ position, size }) =>
    worldBox(piece, furniture, [...position], position.map((value, axis) => value + size[axis]!) as Vec3),
  );

/**
 * The world boxes, in blocks, a piece's drawn body fills: the shape it is drawn with at its current stock look, or its
 * whole box when it has none. A held cell that stands over a control hides it from a ray as it does from sight.
 */
export const casingBoxes = (entity: BlockEntity, furniture: FurnitureDef): WorldBox[] =>
  bodyBoxes(entity, furniture, shapeAtStep(furniture, stockShapeStep(entity, furniture)));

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

/**
 * The box, lower then upper corner in the piece's cell coordinates, that a socket shows the player: its drawn shape,
 * or its pick box when it draws nothing of its own.
 */
const drawnSocketCorners = (socket: PowerSocketDef): [Vec3, Vec3] => {
  if (socket.shape === undefined || socket.shape.length === 0) {
    return socketCorners(socket);
  }
  const corners = socket.shape.map(
    ({ position, size }) => [position, position.map((value, axis) => value + size[axis]!)] as const,
  );
  return [
    [0, 1, 2].map((axis) => Math.min(...corners.map(([low]) => low[axis]!))) as Vec3,
    [0, 1, 2].map((axis) => Math.max(...corners.map(([, high]) => high[axis]!))) as Vec3,
  ];
};

/**
 * A socket must be seen and reached, and the two can fail apart, because content does not tie the drawn socket to its
 * pick box. Seen: a casing box that fills any of the drawn socket's outward face, or stands beyond it, hides it; the
 * drawn socket decides, so casing that buries it short of the pick box's face is refused while a box grazing only the
 * pick box's margin is not. Reached: a casing box over the centre of the pick box's outward face, at or beyond it,
 * wins the straight pick at the socket's point (`src/core/furniturePick.ts`, `pickFurnitureHit`). The piece is checked
 * unturned, where its own axes are the world's.
 */
const socketExposureIssues = (furniture: FurnitureDef): Issue[] => {
  const unturned = { facing: 'n', pos: [0, 0, 0] } satisfies Piece;
  // Every stock look the piece can draw, so a socket stays exposed however full the piece is.
  const casing = (furniture.stockAppearance?.steps.map(({ shape }) => shape) ?? [furniture.shape]).flatMap((shape) =>
    bodyBoxes(unturned, furniture, shape),
  );
  return (furniture.power?.sockets ?? []).flatMap((socket, index) => {
    const { axis, sign } = socketOutward(socket);
    const lateral = [0, 1, 2].filter((other) => other !== axis);
    const outward = (low: Vec3, high: Vec3) => (sign > 0 ? high[axis]! : low[axis]!);
    const atOrBeyond = ({ min, max }: WorldBox, plane: number) =>
      sign > 0 ? max[axis]! >= plane : min[axis]! <= plane;
    const [drawnLow, drawnHigh] = drawnSocketCorners(socket);
    const hidden = casing.some(
      (box) =>
        atOrBeyond(box, outward(drawnLow, drawnHigh)) &&
        lateral.every(
          (other) => Math.min(box.max[other]!, drawnHigh[other]!) > Math.max(box.min[other]!, drawnLow[other]!),
        ),
    );
    const [pickLow, pickHigh] = socketCorners(socket);
    const blocked = casing.some(
      (box) =>
        atOrBeyond(box, outward(pickLow, pickHigh)) &&
        lateral.every((other) => {
          const centre = (pickLow[other]! + pickHigh[other]!) / 2;
          return box.min[other]! < centre && centre < box.max[other]!;
        }),
    );
    const path = `.power.sockets[${index}]`;
    if (hidden) {
      return [{ path, message: "the socket's drawn outward face is covered by the piece's casing" }];
    }
    if (blocked) {
      return [{ path, message: "the piece's casing stands over the socket's pick box, so a cable cannot reach it" }];
    }
    return [];
  });
};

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
  const issues = [...flagMountIssues(furniture), ...socketExposureIssues(furniture)];
  if (!look) {
    return issues;
  }
  if (look.kind === 'plant') {
    return [...issues, ...plantIssues(registry, furniture, look)];
  }
  if (look.kind === 'charger') {
    return [...issues, ...chargerIssues(furniture, look)];
  }
  return furniture.turret
    ? issues
    : [...issues, { path: '.power.instruments', message: 'a turret look needs a turret piece' }];
};
