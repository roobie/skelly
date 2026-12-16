import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type Pose, rotatedPoint, rotationOf } from './orientation.ts';
import { type PowerSocketDef, socketCorners, socketOutward } from './schema/powerSockets.ts';
import type { FurnitureDef } from './schema.ts';

/** The part of a piece a use names when it aims at the piece's power switch. */
export const POWER_SWITCH_PART = 'switch';

type Piece = Pose & { readonly pos: Readonly<Vec3> };

export interface WorldBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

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
 * The world boxes, in blocks, a housing's power switch fills in either pose, so what is picked does not depend on the
 * pose drawn. Instrument positions are blocks from the origin cell's centre in the housing's own axes, plus the look's
 * offset, as the run lamp's are (`src/core/sitePower.ts`, `emitterOf`).
 */
export const powerSwitchBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] => {
  const look = furniture.power?.instruments;
  if (!look?.switch) {
    return [];
  }
  return [...look.switch.on, ...look.switch.off].map(({ position, size }) => {
    const [low, high] = [-0.5, 0.5].map(
      (side) => position.map((value, axis) => value + side * size[axis]! + look.offset[axis]! + 0.5) as Vec3,
    ) as [Vec3, Vec3];
    return worldBox(piece, furniture, low, high);
  });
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

/** The world boxes, in blocks, a piece's drawn body fills: its shape, or its whole box when it has none. */
export const casingBoxes = (piece: Piece, furniture: FurnitureDef): WorldBox[] =>
  (furniture.shape ?? [{ position: [0, 0, 0], size: furniture.size }]).map(({ position, size }) =>
    worldBox(piece, furniture, [...position], position.map((value, axis) => value + size[axis]!) as Vec3),
  );

interface Issue {
  path: string;
  message: string;
}

/** On a housing with slot anchors, each slot's flag stands on its anchor's mount, so flags and mounts pair up. */
const flagMountIssues = (furniture: FurnitureDef): Issue[] =>
  (furniture.slotAnchors ?? []).flatMap(({ slot, flagMount }, index) => {
    const flagged = furniture.power?.instruments?.flags.some((flag) => flag.slot === slot) ?? false;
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
  const casing = casingBoxes(unturned, furniture);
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

const gaugeIssues = ({ gauge }: NonNullable<NonNullable<FurnitureDef['power']>['instruments']>): Issue[] =>
  gauge &&
  !(
    gauge.emptyDegrees < gauge.fullDegrees &&
    gauge.fullDegrees < gauge.overloadDegrees &&
    gauge.overloadDegrees - gauge.emptyDegrees < 360
  )
    ? [
        {
          path: '.power.instruments.gauge',
          message: 'the needle must rise from no load through full load to overload, within one turn',
        },
      ]
    : [];

export const plantInstrumentIssues = (registry: Registry, furniture: FurnitureDef): Issue[] => {
  const issues = [...flagMountIssues(furniture), ...socketExposureIssues(furniture)];
  const look = furniture.power?.instruments;
  if (!look) {
    return issues;
  }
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
  issues.push(...gaugeIssues(look));
  return issues;
};
