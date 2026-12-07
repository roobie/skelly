import type { Registry } from '@skelly/engine/content';
import { nearestSightEyeOffset } from '@skelly/engine/internal/core/adsView.ts';
import { actionClock, actionStrokeTimes } from '@skelly/engine/internal/core/firearmAction.ts';
import { LOOK_PITCH_LIMIT } from '@skelly/engine/internal/game/playerControls.ts';
import { type HandSide, Inventory } from '@skelly/engine/inventory';
import {
  adsCameraEye,
  figureStancePose,
  heldFirearmTransform,
  heldHoldFrame,
  NEUTRAL_AIM,
  playerAdsPose,
  playerHeldSeatFrame,
  playerLookPose,
  readyMeleePose,
  sightedFirearmModel,
} from '@skelly/engine/pose';
import { firearmBoreRay, firearmsCombatTuning } from '@skelly/engine/sim';
import { makeScale } from '@skelly/engine/world';
import { ARM_NODE, type ArmRig } from '@skelly/presentation/internal/render/armRig.ts';
import {
  actionPartPaths,
  cloneHeldModel,
  type HeldActionPart,
  partMatrixAt,
  partPointAt,
  rackGrip,
  sampleActionStroke,
} from '@skelly/presentation/internal/render/firearmModel.ts';
import type { HeldPresentation } from '@skelly/presentation/internal/render/heldPresentation.ts';
import { createHeldViews } from '@skelly/presentation/internal/render/heldViews.ts';
import { heldModelFrame, indexModelMaterials, prepareModel } from '@skelly/presentation/internal/render/models.ts';
import { HeldItems, type ModelLibrary, PlayerMeshes } from '@skelly/presentation/render';
import { Box3, type Object3D, PerspectiveCamera, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { loadFigureModels } from './figureModels.ts';
import { withDefaultAttachment } from './firearmAttachmentFixture.ts';
import { heldState } from './heldState.ts';
import { modFileBytes } from './modFile.ts';
import { createPlayerBody } from './playerFixture.ts';

it('authors a free two-hand pistol hold with a forward bore at hip and ADS', () => {
  const registry = baseRegistry();
  const item = registry.items.get('pistol_service')!;
  const model = registry.models.get(item.model!)!;
  expect(item.twoHanded).toBe(true);
  expect(model.hands).toBeDefined();
  expect(model.hands!.butt).toBeUndefined();
  const { holds } = registry.figures.get('player')!;
  const { loweredPitchRadians } = firearmsCombatTuning(registry);
  for (const side of ['right', 'left'] as const) {
    for (const aimingDownSights of [false, true]) {
      const pose = heldFirearmTransform({
        holds,
        model,
        side,
        leadingSide: side,
        twoHanded: true,
        progress: aimingDownSights ? 1 : 0,
        aimingDownSights,
        aimFrame: NEUTRAL_AIM,
        loweredPitchRadians,
      });
      const tolerance = model.hands!.loweredPitchRadians!;
      expect(-pose.muzzleDirection[2]).toBeGreaterThanOrEqual(Math.cos(tolerance) - 1e-6);
      expect(pose.muzzleUp[1]).toBeGreaterThan(0);
      for (const hold of ['firing', 'support'] as const) {
        expect(Math.hypot(...heldHoldFrame(model, side, hold).at)).toBeLessThan(holds.reachLeadMetres);
      }
    }
  }
});

it('brings the aimed pistol sight to the dominant eye on the dominant side of the body, for either hand', () => {
  const registry = baseRegistry();
  const figure = registry.figures.get('player')!;
  for (const handedness of ['right', 'left'] as const) {
    const inventory = new Inventory(registry, undefined, undefined, { handedness });
    if (!inventory.add(inventory.create('pistol_service'), { kind: 'hand', side: handedness })) {
      throw new Error('Could not equip the pistol');
    }
    const ads = playerAdsPose(inventory, true)!;
    const outward = handedness === 'right' ? 1 : -1;
    const off = handedness === 'right' ? 'left' : 'right';
    for (const pitch of [-LOOK_PITCH_LIMIT / 2, 0, LOOK_PITCH_LIMIT / 2]) {
      const pose = playerLookPose({ figure, models: registry.models, pitch, stance: 'standing', ads });
      const gun = heldFirearmTransform({
        holds: figure.holds,
        model: ads.model,
        side: ads.side,
        leadingSide: ads.side,
        twoHanded: true,
        progress: 1,
        aimingDownSights: true,
        aimFrame: NEUTRAL_AIM,
        lookPitchRadians: pitch,
        loweredPitchRadians: 0,
        adsEyes: pose.eyes,
      });
      // Offsets share the look's frame, so lateral x compares without the look's pitch.
      const sight = nearestSightEyeOffset(gun)!;
      const fromEye = (side: 'right' | 'left') => Math.hypot(...sight.map((v, axis) => v - pose.eyes[side][axis]!));
      expect(fromEye(handedness)).toBeLessThan(fromEye(off));
      expect((pose.eye[0] + sight[0]) * outward).toBeGreaterThan(0);
      expect(adsCameraEye({ figure, pose, ads }).eye[0] * outward).toBeGreaterThan(0);
    }
  }
});

it.each(['right', 'left'] as const)('never borrows the off-hand pistol sights for a %s-handed actor', (handedness) => {
  const registry = baseRegistry();
  const inventory = new Inventory(registry, undefined, undefined, { handedness });
  const off = handedness === 'right' ? 'left' : 'right';
  const gun = inventory.create('pistol_service');
  expect(inventory.add(gun, { kind: 'hand', side: off })).toBe(true);
  expect(playerAdsPose(inventory, true)).toBeUndefined();
  expect(inventory.add(inventory.create('flashlight'), { kind: 'hand', side: handedness })).toBe(true);
  expect(playerAdsPose(inventory, true)).toBeUndefined();
});

const pistolFixture = async (
  registry: Registry = baseRegistry(),
  side: HandSide = 'right',
  gunType = 'pistol_service',
) => {
  const figure = registry.figures.get('player')!;
  const model = registry.models.get(registry.items.get('pistol_service')!.model!)!;
  const figures = await loadFigureModels(registry);
  const bytes = modFileBytes(model.file);
  const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '').then(indexModelMaterials);
  const prepared = prepareModel(model, gltf.scene);
  const paths = actionPartPaths(gltf.scene, model.gun!.action, gltf.parser);
  const models = {
    version: 1,
    ...figures,
    has: (id: string) => id === model.id || figures.has(id),
    heldLook: () => ({ ...cloneHeldModel(prepared.held, paths), slots: {} }),
  } as unknown as ModelLibrary;
  const inventory = new Inventory(registry);
  const gun = inventory.create(gunType);
  if (!inventory.add(gun, { kind: 'hand', side })) {
    throw new Error('Pistol fixture could not equip its gun');
  }
  const view = new HeldItems(inventory, models, figure, { nearPlaneMetres: 0.01, playerViewFovDegrees: 75 });
  return { registry, figure, model, models, inventory, gun, view };
};

it('keeps pistol palms attached to their held and moving slide contacts without stretching the fixed arm rig', async () => {
  const { model, gun, view } = await pistolFixture();
  try {
    for (const [progress, aimingDownSights] of [
      [0, false],
      [1, false],
      [1, true],
    ] as const) {
      view.update(new PerspectiveCamera(), undefined, 0, {
        firearms: [],
        readiness: { uid: gun.uid, progress, aimingDownSights },
      });
      const state = heldState(view) as {
        armRigs: Map<string, ArmRig>;
        gripAnchors: Map<string, Object3D>;
        heldByHand: Map<string, Object3D>;
      };
      const gunFrame = heldModelFrame(state.heldByHand.get('right')!.children[0]!);
      expect(state.armRigs.size).toBe(2);
      for (const side of ['right', 'left']) {
        const rig = state.armRigs.get(side)!;
        const anchor = state.gripAnchors.get(side)!;
        if (progress === 0) {
          const elbow = rig.elbow.getWorldPosition(new Vector3());
          const wrist = rig.elbow.localToWorld(rig.foreSegment.clone());
          expect(elbow.y, `${side} hip elbow stays below the shoulder`).toBeLessThan(
            rig.shoulder.getWorldPosition(new Vector3()).y,
          );
          expect(wrist.z, `${side} hip forearm points forward`).toBeLessThan(elbow.z);
        }
        const fingers = rig.hand.getObjectByName(ARM_NODE.knuckles)!;
        const knuckles = gunFrame.worldToLocal(fingers.getWorldPosition(new Vector3()));
        const curled = new Vector3(0, -1, 0).transformDirection(fingers.matrixWorld);
        const straight = new Vector3(0, 1, 0).transformDirection(rig.hand.matrixWorld);
        const palm = new Vector3(0, 0, 1).transformDirection(rig.hand.matrixWorld);
        expect(curled.dot(straight), `${side} fingers curl past the front strap`).toBeLessThanOrEqual(0);
        expect(curled.dot(palm), `${side} fingers turn toward the grip`).toBeGreaterThan(0);
        expect(knuckles.y, `${side} knuckles wrap the grip below the slide`).toBeLessThan(model.grip!.at[1]);
        expect(
          rig.hand.getWorldPosition(new Vector3()).distanceTo(anchor.getWorldPosition(new Vector3())),
        ).toBeLessThan(1e-6);
        expect(rig.shoulder.scale.y, `${side} readiness=${progress} ADS=${aimingDownSights}`).toBeLessThanOrEqual(
          1 + 1e-6,
        );
        expect(rig.elbow.scale.y, `${side} readiness=${progress} ADS=${aimingDownSights}`).toBeLessThanOrEqual(
          1 + 1e-6,
        );
      }
    }
    const action = model.gun!.action!;
    const { reach, draw } = actionStrokeTimes(action);
    for (const pullShare of [0, 0.5, 1]) {
      const elapsed = reach + draw * pullShare;
      view.update(new PerspectiveCamera(), undefined, 0, {
        firearms: [{ uid: gun.uid, mode: 'hand', elapsed }],
        readiness: { uid: gun.uid, progress: 0, aimingDownSights: false },
      });
      const state = heldState(view) as {
        firearmParts: Map<number, { parts: HeldActionPart[] }>;
        armRigs: Map<string, ArmRig>;
      };
      const part = state.firearmParts.get(gun.uid)!.parts.find((entry) => entry.handGrip)!;
      expect(part).toBeDefined();
      const clock = actionClock(action, 'hand', part.motion!.stops, elapsed);
      part.node.updateMatrix();
      expect(part.node.matrix.elements).toEqual(
        partMatrixAt(part, clock).elements.map((value) => expect.closeTo(value, 6)),
      );
      const target = part.node.parent!.localToWorld(partPointAt(part, part.handGrip!, clock));
      const support = state.armRigs.get('left')!;
      expect(support.hand.getWorldPosition(new Vector3()).distanceTo(target)).toBeLessThan(1e-6);
      expect(support.shoulder.scale.y).toBeLessThanOrEqual(1 + 1e-6);
      expect(support.elbow.scale.y).toBeLessThanOrEqual(1 + 1e-6);
    }
  } finally {
    view.dispose();
  }
});

/** How high a world box's highest corner stands in `frame`. */
const highestIn = (frame: Object3D, box: Box3): number =>
  Math.max(
    ...[0, 1, 2, 3, 4, 5, 6, 7].map(
      (corner) =>
        frame.worldToLocal(
          new Vector3(
            corner & 1 ? box.max.x : box.min.x,
            corner & 2 ? box.max.y : box.min.y,
            corner & 4 ? box.max.z : box.min.z,
          ),
        ).y,
    ),
  );

// The grip anchor stands where the grip meets the slide's underside, so every digit below it keeps out of the slide.
it('keeps every finger and thumb of both pistol hands out of the slide, below the grip anchor', async () => {
  const { figure, model, gun, view } = await pistolFixture();
  const digits = new Set([...figure.armRig.fingers.parts, ...figure.armRig.thumb.parts]);
  try {
    for (const aimingDownSights of [false, true]) {
      view.update(new PerspectiveCamera(), undefined, 0, {
        firearms: [],
        readiness: { uid: gun.uid, progress: 1, aimingDownSights },
      });
      const state = heldState(view) as { armRigs: Map<string, ArmRig>; heldByHand: Map<string, Object3D> };
      const gunFrame = heldModelFrame(state.heldByHand.get('right')!.children[0]!);
      expect(state.armRigs.size).toBe(2);
      let checked = 0;
      for (const [side, rig] of state.armRigs) {
        rig.hand.traverse((node) => {
          if (!digits.has(node.userData.part)) {
            return;
          }
          checked += 1;
          expect(
            highestIn(gunFrame, new Box3().setFromObject(node, true)),
            `${side} ${node.userData.part} ADS=${aimingDownSights} below the slide`,
          ).toBeLessThan(model.grip!.at[1]);
        });
      }
      expect(checked, 'every digit of both hands is checked').toBe(2 * digits.size);
    }
  } finally {
    view.dispose();
  }
});

it('keeps pistol grip contacts within fixed arm reach through the look bounds standing and crouching', async () => {
  const expectReachableGrip = (owner: HeldPresentation, poseLabel: string): void => {
    expect(owner.armRigs.size).toBe(2);
    for (const [side, rig] of owner.armRigs) {
      const label = `${poseLabel} ${side}`;
      const palm = rig.hand.getWorldPosition(new Vector3());
      const contact = owner.gripAnchors.get(side)!.getWorldPosition(new Vector3());
      expect(palm.distanceTo(contact), label).toBeLessThan(1e-6);
      const wrist = rig.hand.localToWorld(rig.gripFromWrist.clone().negate());
      const reach = wrist.clone().sub(rig.shoulder.getWorldPosition(new Vector3()));
      expect
        .soft(reach.length(), `${label} reach=${reach.toArray()}`)
        .toBeLessThanOrEqual(rig.upperLength + rig.foreLength + 1e-6);
      expect.soft(rig.shoulder.scale.y, label).toBeLessThanOrEqual(1 + 1e-6);
      expect.soft(rig.elbow.scale.y, label).toBeLessThanOrEqual(1 + 1e-6);
    }
  };

  const { registry, figure, model, models, inventory, gun, view } = await pistolFixture();
  const scale = makeScale(0.5);
  const world = new PlayerMeshes(scale.blockSize, figure, registry.models, models);
  const update = createHeldViews(inventory, view, world);
  const camera = new PerspectiveCamera();
  const firstUpPitch =
    (model.hands!.adsStandoffByPitch!.find((point) => point.pitchDegrees > 0)!.pitchDegrees * Math.PI) / 180;
  try {
    for (const stance of ['standing', 'crouching'] as const) {
      for (const pitch of [
        0,
        -LOOK_PITCH_LIMIT / 2,
        -LOOK_PITCH_LIMIT,
        firstUpPitch / 2,
        firstUpPitch,
        LOOK_PITCH_LIMIT / 2,
        LOOK_PITCH_LIMIT,
      ]) {
        for (const { progress, aimingDownSights } of [
          { progress: 0, aimingDownSights: false },
          { progress: 1, aimingDownSights: false },
          { progress: 1, aimingDownSights: true },
        ]) {
          world.sync({
            body: createPlayerBody(scale, 0, 0, 0),
            inventory,
            stance,
            stancePose: figureStancePose(figure, stance),
            yaw: 0,
            pitch,
            stepOffset: 0,
            gaitPhase: 0,
            moving: false,
            dt: 0,
            thirdPerson: true,
            ads: playerAdsPose(inventory, aimingDownSights),
          });
          world.eyePosition(camera.position);
          camera.rotation.set(pitch, 0, 0, 'YXZ');
          update(camera, readyMeleePose(false, figure.holds), 0, {
            firearms: [],
            readiness: { uid: gun.uid, progress, aimingDownSights },
          });
          const source = (world as unknown as { presentation: HeldPresentation }).presentation;
          const overlay = (heldState(view) as { presentation: HeldPresentation }).presentation;
          const label = `${stance} pitch=${pitch} ready=${progress} ADS=${aimingDownSights}`;
          expectReachableGrip(source, label);
          expectReachableGrip(overlay, label);
          const bodyPose = playerLookPose({
            figure,
            models: registry.models,
            pitch,
            stance,
            ads: playerAdsPose(inventory, aimingDownSights),
          });
          const bore = firearmBoreRay({
            holds: figure.holds,
            model,
            eye: [
              camera.position.x / scale.blockSize,
              camera.position.y / scale.blockSize,
              camera.position.z / scale.blockSize,
            ],
            yaw: 0,
            pitch,
            blockSize: scale.blockSize,
            side: 'right',
            leadingSide: 'right',
            twoHanded: true,
            progress,
            aimingDownSights,
            aimFrame: NEUTRAL_AIM,
            loweredPitchRadians: 0,
            stockSeat: bodyPose.stockSeats.right,
            seatFrame: playerHeldSeatFrame(bodyPose),
            adsEyes: bodyPose.eyes,
          });
          const gltfScene = source.heldByHand.get('right')!.children[0]!.children[0]!.children[0]!;
          const muzzle = gltfScene.localToWorld(new Vector3(...model.anchors!.muzzle!));
          expect(new Vector3(...bore.muzzle).multiplyScalar(scale.blockSize).distanceTo(muzzle), label).toBeLessThan(
            1e-6,
          );
        }
      }
    }
  } finally {
    view.dispose();
    world.dispose();
  }
});

it.each(['right', 'left'] as const)(
  'seats the first-person optic window on the world actor eye, %s hand',
  async (side) => {
    const { registry: fitted } = withDefaultAttachment(baseRegistry(), 'pistol_service', 'optic_mini_reflex');
    const { registry, figure, models, inventory, gun, view } = await pistolFixture(fitted, side);
    const scale = makeScale(0.5);
    const world = new PlayerMeshes(scale.blockSize, figure, registry.models, models);
    const update = createHeldViews(inventory, view, world);
    const camera = new PerspectiveCamera();
    try {
      world.sync({
        body: createPlayerBody(scale, 0, 0, 0),
        inventory,
        stance: 'standing',
        stancePose: figureStancePose(figure, 'standing'),
        yaw: 0,
        pitch: 0,
        stepOffset: 0,
        gaitPhase: 0,
        moving: false,
        dt: 0,
        thirdPerson: true,
        ads: playerAdsPose(inventory, true),
      });
      world.eyePosition(camera.position);
      update(camera, readyMeleePose(false, figure.holds), 0, {
        firearms: [],
        readiness: { uid: gun.uid, progress: 1, aimingDownSights: true },
      });
      const input = {
        model: sightedFirearmModel(registry, gun)!,
        side,
        leadingSide: side,
        twoHanded: true,
        progress: 1,
        aimingDownSights: true,
        aimFrame: NEUTRAL_AIM,
        lookPitchRadians: 0,
        loweredPitchRadians: 0,
      };
      const source = (world as unknown as { presentation: HeldPresentation }).presentation;
      const overlay = (heldState(view) as { presentation: HeldPresentation }).presentation;
      const actorPose = source.firearmTransform(input);
      const overlayPose = overlay.firearmTransform(input);
      expect(actorPose.sightEyeOffset, side).toBeDefined();
      for (let axis = 0; axis < 3; axis++) {
        expect(overlayPose.rootOffset[axis]!, `${side} axis ${axis}`).toBeCloseTo(actorPose.rootOffset[axis]!, 9);
      }
    } finally {
      view.dispose();
      world.dispose();
    }
  },
);

it('reaches the slide before pulling it through full travel and lets go for its spring return', () => {
  const registry = baseRegistry();
  const model = registry.models.get(registry.items.get('pistol_service')!.model!)!;
  const action = model.gun!.action!;
  const { reach: reached, draw, release, forward } = actionStrokeTimes(action);
  expect(reached).toBeGreaterThan(0);
  expect(Object.values(action.parts).some((part) => part.handGrip)).toBe(true);
  expect(rackGrip(action, reached)).toEqual({ reach: 1, simSeconds: reached });
  expect(sampleActionStroke(action, 'hand', reached)).toBe(0);
  const rear = reached + draw;
  expect(rackGrip(action, rear)).toEqual({ reach: 1, simSeconds: rear });
  expect(sampleActionStroke(action, 'hand', rear)).toBeCloseTo(1);
  const returned = release + forward;
  expect(rackGrip(action, returned)).toEqual({ reach: expect.closeTo(0), simSeconds: release });
  expect(sampleActionStroke(action, 'hand', returned)).toBeCloseTo(0);
});
