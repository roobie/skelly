import type { FurnitureDef } from '@skelly/engine/content';
import type { ConditionBand } from '@skelly/engine/inventory';
import type { ColumnReveal } from '@skelly/engine/mesh';
import {
  type BlockEntities,
  type BlockEntity,
  type ChargerReading,
  faceAxes,
  type PowerReading,
  rotationOf,
  type TurretReading,
} from '@skelly/engine/world';
import {
  BoxGeometry,
  CanvasTexture,
  Group,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  type Object3D,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import { withHeightFog } from './heightFog.ts';
import { castsAndReceives } from './shadowFlags.ts';
import { anchorTurn } from './slotSockets.ts';
import { type TurretLook, turretPartsGeometry } from './turretParts.ts';

type Look = NonNullable<NonNullable<FurnitureDef['power']>['instruments']>;
type PlantLook = Extract<Look, { kind: 'plant' }>;
type ChargerLook = Extract<Look, { kind: 'charger' }>;
/** A look that stands on a face of its piece; a turret's turns about its pivot instead. */
type FaceLook = PlantLook | ChargerLook;
type Box = PlantLook['panel'][number];
type LampPlace = Pick<PlantLook['run'], 'position' | 'size' | 'color'>;
type SlotAnchor = NonNullable<FurnitureDef['slotAnchors']>[number];
type Needle = ChargerLook['dial'];
type Gauge = NonNullable<PlantLook['gauge']>;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** The gauge needle's angle for a grid load: along the scale up to full load, and at the overload stop beyond it. */
const needleDegrees = (gauge: Gauge, load: number): number =>
  load > 1 ? gauge.overloadDegrees : gauge.emptyDegrees + (gauge.fullDegrees - gauge.emptyDegrees) * load;

/** The turn from an instrument's face frame to the piece's own axes. */
const faceTurn = (look: FaceLook): Quaternion => {
  const [x, y, z] = faceAxes(look).map((axis) => new Vector3(...axis)) as [Vector3, Vector3, Vector3];
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
};

/**
 * Places a slot's flag on its anchor's mount. The mount is authored in the piece's own axes, so the flag stands in the
 * frame of the face that undoes the face's turn and offset.
 */
const mountFlag = (frame: Group, { position, orientationDegrees, flagMount }: SlotAnchor, look: FaceLook) => {
  const anchor = anchorTurn(orientationDegrees);
  const turn = faceTurn(look).invert();
  frame.quaternion.copy(turn).multiply(anchor).multiply(anchorTurn(flagMount!.orientationDegrees));
  frame.position
    .set(...flagMount!.position)
    .applyQuaternion(anchor)
    .add(new Vector3(...position))
    .sub(new Vector3(...look.offset))
    .applyQuaternion(turn);
};

/** The parts every instrument is built from, and what frees them. */
function instrumentKit() {
  const group = new Group();
  const textures: CanvasTexture[] = [];
  const material = (color: string) => withHeightFog(new MeshLambertMaterial({ color }), 'furniture');
  const boxes = (rows: readonly Box[], parent: Group) => {
    for (const row of rows) {
      const mesh = new Mesh(new BoxGeometry(...row.size), material(row.color));
      mesh.position.set(...row.position);
      parent.add(castsAndReceives(mesh));
    }
  };
  const labelMesh = (label: FaceLook['labels'][number]) => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = Math.max(1, Math.round((canvas.width * label.size[1]) / label.size[0]));
    const context = canvas.getContext('2d')!;
    context.fillStyle = label.color;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `${canvas.height}px sans-serif`;
    context.fillText(label.text, canvas.width / 2, canvas.height / 2, canvas.width);
    const texture = new CanvasTexture(canvas);
    textures.push(texture);
    const mesh = new Mesh(
      new PlaneGeometry(...label.size),
      withHeightFog(new MeshLambertMaterial({ map: texture, transparent: true }), 'furniture'),
    );
    mesh.position.set(...label.position);
    mesh.rotation.y = Math.PI;
    return mesh;
  };
  const lamp = (row: LampPlace, name: string, parent = group, glow = row.color) => {
    // A few centimetres wide, so a finer ball shows no difference even at arm's length.
    const lens = new Mesh(new SphereGeometry(1, 12, 8), material(row.color));
    lens.name = name;
    lens.position.set(...row.position);
    lens.scale.set(...(row.size.map((value) => value / 2) as [number, number, number]));
    lens.material.emissive.set(glow);
    parent.add(lens);
    return lens;
  };
  const pose = (name: string, rows: readonly Box[], parent = group) => {
    const posed = new Group();
    posed.name = name;
    boxes(rows, posed);
    parent.add(posed);
    return posed;
  };
  /** A needle on its plate; the face looks toward -Z, so its viewer's right is local -X. */
  const needle = (spec: Needle, name: string) => {
    boxes(spec.plate, group);
    for (const [index, mark] of spec.marks.entries()) {
      const tick = new Mesh(new BoxGeometry(...mark.size), material(mark.color));
      tick.name = `${name}-mark:${index}`;
      tick.position.set(
        spec.pivot[0] - Math.sin(radians(mark.degrees)) * spec.markRadius,
        spec.pivot[1] + Math.cos(radians(mark.degrees)) * spec.markRadius,
        spec.pivot[2],
      );
      tick.rotation.z = radians(mark.degrees);
      group.add(tick);
    }
    const turning = new Group();
    turning.name = `${name}-needle`;
    turning.position.set(...spec.pivot);
    boxes(spec.pin, turning);
    group.add(turning);
    return turning;
  };
  const dispose = () => {
    group.traverse((object) => {
      if (object instanceof Mesh) {
        object.geometry.dispose();
        (object.material as MeshLambertMaterial).dispose();
      }
    });
    for (const texture of textures) {
      texture.dispose();
    }
    group.clear();
  };
  return { group, material, boxes, labelMesh, lamp, pose, needle, dispose };
}

/** A face look's kit, with its panel and labels drawn. */
function faceKit(look: FaceLook) {
  const kit = instrumentKit();
  kit.boxes(look.panel, kit.group);
  for (const label of look.labels) {
    kit.group.add(kit.labelMesh(label));
  }
  return kit;
}

/** A turret's head about its pivot: the yoke turns with the yaw, the head and lens in it also with the pitch. */
export function createTurretInstrument(look: TurretLook) {
  const { group, lamp, dispose } = instrumentKit();
  const part = (name: string, rows: TurretLook['head'], parent: Group) => {
    const posed = new Group();
    posed.name = name;
    const paint = withHeightFog(new MeshLambertMaterial({ vertexColors: true }), 'furniture');
    posed.add(castsAndReceives(new Mesh(turretPartsGeometry(rows), paint)));
    parent.add(posed);
    return posed;
  };
  const turning = part('turret:yaw', look.yoke, group);
  const tilting = part('turret:pitch', look.head, turning);
  const { guard, locked, glow } = look.lens;
  const lens = lamp(look.lens, 'lens', tilting, glow);
  return {
    group,
    lens,
    update(reading: PowerReading, _time: number) {
      if (reading.kind !== 'turret') {
        return;
      }
      // Yaw turns toward the piece's right, which is a negative turn about its up axis.
      turning.rotation.y = -reading.yaw;
      tilting.rotation.x = reading.pitch;
      lens.material.emissiveIntensity = reading.powered ? guard + (locked - guard) * reading.lock : 0;
    },
    dispose,
  };
}

/**
 * Geometry is content; this owner only selects the owner's reading and decorates its selected detent. With `anchors`,
 * each slot's flag stands on its anchor's flag mount; without them, on the panel.
 */
export function createPlantInstrument(
  look: PlantLook,
  bands: readonly ConditionBand[],
  anchors?: readonly SlotAnchor[],
) {
  const { group, material, boxes, labelMesh, lamp, pose, needle: makeNeedle, dispose } = faceKit(look);
  const run = lamp(look.run, 'run');
  const { dial } = look;
  for (const [index, degrees] of dial.steps.entries()) {
    const word = dial.tickBands[String(index)];
    const color = index === dial.stoppedStep ? dial.stoppedColor : bands.find((band) => band.word === word)!.color;
    // The face looks toward -Z, so its viewer's right is local -X.
    const position: PlantLook['dial']['pivot'] = [
      dial.pivot[0] - Math.sin(radians(degrees)) * dial.tickRadius,
      dial.pivot[1] + Math.cos(radians(degrees)) * dial.tickRadius,
      dial.pivot[2] + dial.tickDepth,
    ];
    const symbol = dial.symbols?.[String(index)];
    const tick = symbol
      ? labelMesh({ text: symbol, position, size: [dial.tickSize[0], dial.tickSize[1]], color })
      : new Mesh(new BoxGeometry(...dial.tickSize), material(color));
    tick.name = `tick:${index}`;
    tick.position.set(...position);
    if (!symbol) {
      tick.rotation.z = radians(degrees);
    }
    group.add(tick);
  }
  const pin = new Group();
  pin.name = 'pin';
  pin.position.set(...dial.pivot);
  boxes(dial.pin, pin);
  group.add(pin);
  const flags = look.flags.map((flag) => {
    const frame = new Group();
    const anchor = anchors?.find(({ slot }) => slot === flag.slot);
    if (anchor) {
      mountFlag(frame, anchor, look);
    }
    const raised = new Group();
    const dropped = new Group();
    raised.name = `slot:${flag.slot}:raised`;
    dropped.name = `slot:${flag.slot}:dropped`;
    boxes(flag.raised, raised);
    boxes(flag.dropped, dropped);
    frame.add(raised, dropped);
    group.add(frame);
    return { slot: flag.slot, raised, dropped };
  });
  const switchPoses = look.switch && {
    on: pose('switch:on', look.switch.on),
    off: pose('switch:off', look.switch.off),
  };
  const { gauge } = look;
  const needle = gauge && makeNeedle(gauge, 'gauge');
  return {
    group,
    run,
    pin,
    flags,
    update(reading: PowerReading, time: number) {
      if (reading.kind !== 'plant') {
        return;
      }
      if (switchPoses) {
        switchPoses.on.visible = reading.enabled;
        switchPoses.off.visible = !reading.enabled;
      }
      run.material.emissiveIntensity = reading.producing ? look.run.emissive : 0;
      const step = reading.producing ? dial.bands[reading.band!.word]! : dial.stoppedStep;
      const sway = reading.producing
        ? Math.sin((time * 2 * Math.PI) / dial.swayPeriodSimSeconds) * dial.swayAmplitudeDegrees
        : 0;
      pin.rotation.z = radians(dial.steps[step]! + sway);
      if (gauge && needle) {
        needle.rotation.z = radians(needleDegrees(gauge, reading.load));
      }
      for (const flag of flags) {
        const failed = reading.failures.some(({ slot }) => slot === flag.slot);
        flag.raised.visible = !failed;
        flag.dropped.visible = failed;
      }
    },
    dispose,
  };
}

/** A charger's face: rocker, START latch, CHARGE lamp and cell dial on the face, and its flex in the piece's own axes. */
export function createChargerInstrument(look: ChargerLook) {
  const { group, lamp, pose, needle: makeNeedle, dispose } = faceKit(look);
  const charge = lamp(look.lamp, 'lamp');
  const switchPoses = { on: pose('switch:on', look.switch.on), off: pose('switch:off', look.switch.off) };
  const latch = { set: pose('latch:set', look.latch.set), clear: pose('latch:clear', look.latch.clear) };
  const dial = makeNeedle(look.dial, 'dial');
  // The flex is authored in the piece's own axes, so it stands in a frame that undoes the face's turn and offset.
  const turn = faceTurn(look).invert();
  const flex = new Group();
  flex.quaternion.copy(turn);
  flex.position
    .set(...look.offset)
    .multiplyScalar(-1)
    .applyQuaternion(turn);
  group.add(flex);
  const lead = {
    plugged: pose('lead:plugged', look.lead.plugged, flex),
    loose: pose('lead:loose', look.lead.loose, flex),
  };
  return {
    group,
    lamp: charge,
    update(reading: PowerReading, _time: number) {
      if (reading.kind !== 'charger') {
        return;
      }
      showCharger({ switchPoses, latch, lead, lamp: charge, dial, look }, reading);
    },
    dispose,
  };
}

interface ChargerParts {
  readonly switchPoses: { readonly on: Group; readonly off: Group };
  readonly latch: { readonly set: Group; readonly clear: Group };
  readonly lead: { readonly plugged: Group; readonly loose: Group };
  readonly lamp: Mesh<SphereGeometry, MeshLambertMaterial>;
  readonly dial: Group;
  readonly look: ChargerLook;
}

/** Poses each part by its own reading; the dial rests on its empty stop with no cell. */
const showCharger = ({ switchPoses, latch, lead, lamp, dial, look }: ChargerParts, reading: ChargerReading): void => {
  switchPoses.on.visible = reading.enabled;
  switchPoses.off.visible = !reading.enabled;
  latch.set.visible = reading.job;
  latch.clear.visible = !reading.job;
  lead.plugged.visible = reading.wired;
  lead.loose.visible = !reading.wired;
  lamp.material.emissiveIntensity = reading.charging ? look.lamp.emissive : 0;
  const { emptyDegrees, fullDegrees } = look.dial;
  dial.rotation.z = radians(emptyDegrees + (fullDegrees - emptyDegrees) * (reading.cell ?? 0));
};

/** A model drawn away from the world; `dispose` frees what the depiction built, never what it borrowed. */
export interface Depiction {
  readonly model: Object3D;
  readonly dispose: () => void;
}

interface Instrument {
  readonly group: Group;
  readonly update: (reading: PowerReading, time: number) => void;
  readonly dispose: () => void;
}

const createInstrument = (look: Look, bands: readonly ConditionBand[], anchors?: readonly SlotAnchor[]): Instrument => {
  if (look.kind === 'plant') {
    return createPlantInstrument(look, bands, anchors);
  }
  return look.kind === 'charger' ? createChargerInstrument(look) : createTurretInstrument(look);
};

const RESTING: TurretReading = { kind: 'turret', powered: false, yaw: 0, pitch: 0, lock: 0 };

interface Staged {
  readonly instrument: Instrument;
  /** As the last `sync` read it; none hides the instrument. */
  reading: PowerReading | undefined;
}

export class PowerInstruments {
  readonly group = new Group();
  private readonly entries = new Map<BlockEntity, Staged>();
  private readonly restingHeads = new Map<TurretLook, Instrument>();
  private entities: BlockEntities | undefined;
  private drawn = -1;
  private syncedSimSeconds = 0;

  private readonly blockSize: number;
  private readonly bands: readonly ConditionBand[];
  private readonly reveal: ColumnReveal | undefined;

  constructor(blockSize: number, bands: readonly ConditionBand[], reveal?: ColumnReveal) {
    this.group.name = 'power-instruments';
    this.blockSize = blockSize;
    this.bands = bands;
    this.reveal = reveal;
  }

  sync(
    entities: BlockEntities,
    read: (entity: BlockEntity) => PowerReading | undefined,
    time: number,
    hiddenPieceUids: ReadonlySet<number> = new Set(),
  ): void {
    if (this.entities !== entities) {
      this.dispose();
      this.entities = entities;
    }
    // Past what the journal holds, a piece that went is found only among the drawn ones.
    const changes = entities.standingChangesSince(this.drawn) ?? new Set([...this.entries.keys(), ...entities.all]);
    this.drawn = entities.standing;
    for (const entity of changes) {
      this.restage(entities, entity);
    }
    this.syncedSimSeconds = time;
    for (const [entity, staged] of this.entries) {
      staged.reading = read(entity);
      // A piece drawn elsewhere, as a falling one is, takes its instrument's place too.
      staged.instrument.group.visible =
        staged.reading !== undefined &&
        !hiddenPieceUids.has(entity.uid) &&
        (this.reveal?.isRevealed(entity.pos[0], entity.pos[2]) ?? true);
      if (staged.reading) {
        staged.instrument.update(staged.reading, time);
      }
    }
  }

  /**
   * `piece`, drawn away from its place, with a turret's head at rest on it: the head is the piece's shape, where
   * other instruments show a standing piece's readings. The copy shares what this owner made, so nothing frees it.
   */
  atRest(entity: BlockEntity, def: FurnitureDef, piece: Object3D): Object3D {
    const look = def.power?.instruments;
    if (look?.kind !== 'turret') {
      return piece;
    }
    let head = this.restingHeads.get(look);
    if (!head) {
      head = createTurretInstrument(look);
      head.update(RESTING, 0);
      this.restingHeads.set(look, head);
    }
    const copy = head.group.clone();
    this.place(copy, entity, def, look);
    return new Group().add(piece, copy);
  }

  /**
   * `piece`, drawn away from the world as it stands there, with instruments of its own showing the reading the last
   * `sync` showed, so the world's later readings leave the depiction as drawn. `piece` stays its owner's.
   */
  depicted(entity: BlockEntity, piece: Object3D): Depiction {
    const reading = this.entries.get(entity)?.reading;
    const def = this.entities?.defOf(entity);
    if (!(reading && def)) {
      return { model: def ? this.atRest(entity, def, piece) : piece, dispose: () => undefined };
    }
    const look = def.power!.instruments!;
    const instrument = createInstrument(look, this.bands, def.slotAnchors);
    this.place(instrument.group, entity, def, look);
    instrument.update(reading, this.syncedSimSeconds);
    return { model: new Group().add(piece, instrument.group), dispose: () => instrument.dispose() };
  }

  private restage(entities: BlockEntities, entity: BlockEntity): void {
    const def = entities.defOf(entity);
    const look = def.power?.instruments;
    const kept = this.entries.get(entity)?.instrument;
    if (!(look && entities.stands(entity))) {
      if (kept) {
        this.group.remove(kept.group);
        kept.dispose();
        this.entries.delete(entity);
      }
      return;
    }
    const instrument = kept ?? createInstrument(look, this.bands, def.slotAnchors);
    instrument.group.name = `power-instrument:${entity.uid}`;
    if (!kept) {
      this.entries.set(entity, { instrument, reading: undefined });
      this.group.add(instrument.group);
    }
    this.place(instrument.group, entity, def, look);
  }

  private place(group: Object3D, entity: BlockEntity, def: FurnitureDef, look: Look): void {
    const local =
      look.kind === 'turret'
        ? // The pivot is from the piece's corner and the housing frame from its origin cell's centre.
          new Matrix4().makeTranslation(...(def.turret!.pivot.map((value) => value - 0.5) as [number, number, number]))
        : new Matrix4()
            .makeTranslation(...look.offset)
            .multiply(new Matrix4().makeRotationFromQuaternion(faceTurn(look)));
    housingFrame(entity, def, this.blockSize).multiply(local).decompose(group.position, group.quaternion, group.scale);
  }

  dispose(): void {
    for (const { instrument } of this.entries.values()) {
      instrument.dispose();
    }
    for (const head of this.restingHeads.values()) {
      head.dispose();
    }
    this.restingHeads.clear();
    this.entries.clear();
    this.group.clear();
    this.drawn = -1;
  }
}

/** The world transform of a housing's own frame, where instrument looks and slot anchors stand. */
export const housingFrame = (entity: BlockEntity, def: FurnitureDef, blockSize: number): Matrix4 => {
  const [right, up, back] = rotationOf(entity).map((axis) => new Vector3(...axis));
  const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right!, up!, back!));
  const origin = new Vector3()
    .fromArray(def.size.map((size) => 0.5 - size / 2))
    .applyQuaternion(rotation)
    .add(new Vector3().fromArray(entity.pos.map((value, axis) => value + entity.size[axis]! / 2)))
    .multiplyScalar(blockSize);
  return new Matrix4().compose(origin, rotation, new Vector3().setScalar(blockSize));
};
