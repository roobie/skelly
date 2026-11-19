// The doll's guard clip on the player figure, as both views draw it (slice "doll wields in deadvox", DESIGN.md
// section 1): the bundled wield motions, the figure's own arm models and the real weapon models.

import process from 'node:process';
import { buildRegistry, readWieldMotionFiles, type WieldMotionFiles } from '@skelly/engine/content';
import { figureBodyFrame } from '@skelly/engine/internal/core/playerLookPose.ts';
import { Inventory } from '@skelly/engine/inventory';
import { admitPacks } from '@skelly/engine/packs';
import { readyMeleePose, type WieldGripClass, wieldGuardClip } from '@skelly/engine/pose';
import { Character } from '@skelly/engine/sim';
import { makeScale, type Vec3 } from '@skelly/engine/world';
import type { HeldPresentation } from '@skelly/presentation/internal/render/heldPresentation.ts';
import { createHeldViews } from '@skelly/presentation/internal/render/heldViews.ts';
import { heldModelFrame, indexModelMaterials, prepareModel } from '@skelly/presentation/internal/render/models.ts';
import { HeldItems, type ModelLibrary, PlayerMeshes } from '@skelly/presentation/render';
import { type Object3D, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { declaredFileReader, readBundledPacks } from '../tools/readBundledPacks.ts';
import { loadFigureModels } from './figureModels.ts';
import { modFileBytes } from './modFile.ts';
import { createPlayerBody } from './playerFixture.ts';

/** Both sides of each check are the same float transforms composed in another order. */
const EXACT_METRES = 1e-6;
const EXACT_RADIANS = 1e-6;

const packs = readBundledPacks(process.cwd(), 'skelly.deadvox');
const admitted = admitPacks(packs);
const { registry } = buildRegistry(admitted.sources);
const wieldMotionFiles = readWieldMotionFiles(registry, declaredFileReader(process.cwd(), admitted.packs, packs));
const figure = registry.figures.get('player')!;
const scale = makeScale(0.5);

const WEAPONS: Readonly<Record<WieldGripClass & ('onehand' | 'twohand'), string>> = {
  onehand: 'crowbar',
  twohand: 'sledgehammer',
};
const loader = new GLTFLoader();
const heldScenes = new Map<string, Object3D>(
  await Promise.all(
    Object.values(WEAPONS).map(async (item) => {
      const id = registry.items.get(item)!.model!;
      const gltf = await loader.parseAsync(Uint8Array.from(modFileBytes(registry.models.get(id)!.file)).buffer, '');
      return [id, indexModelMaterials(gltf).scene] as const;
    }),
  ),
);
const figureModels = await loadFigureModels(registry);
const models = {
  version: 1,
  ...figureModels,
  has: (id: string) => heldScenes.has(id) || figureModels.has(id),
  heldLook: ({ model }: { model: string }) => {
    const scene = heldScenes.get(model);
    return scene && { root: prepareModel(registry.models.get(model)!, scene.clone()).held, parts: [], slots: {} };
  },
  partBounds: () => undefined,
} as unknown as ModelLibrary;

const guard = readyMeleePose(true, figure.holds);

/** The figure guarding with `item` in its right hand, drawn in both views. */
const drawn = (item: string, files: WieldMotionFiles) => {
  const inventory = new Inventory(registry, undefined, undefined, new Character(registry, { handedness: 'right' }));
  if (!inventory.add(inventory.create(item), { kind: 'hand', side: 'right' })) {
    throw new Error(`The right hand cannot take ${item}`);
  }
  const world = new PlayerMeshes(scale.blockSize, figure, registry.models, models, files);
  world.sync({
    body: createPlayerBody(scale, 0, 0, 0),
    yaw: 0.3,
    pitch: -0.2,
    stepOffset: 0,
    gaitPhase: 0,
    moving: false,
    stance: 'standing',
    dt: 0,
    thirdPerson: true,
    inventory,
  });
  const view = new HeldItems(inventory, models, figure, { nearPlaneMetres: 0.01, playerViewFovDegrees: 75 });
  createHeldViews(inventory, view, world)(new PerspectiveCamera(), guard, 0, { firearms: [] });
  const owner = world.syncHeldView(guard, { firearms: [] })!;
  const firstPerson = (view as unknown as { presentation: HeldPresentation }).presentation;
  world.group.updateMatrixWorld(true);
  firstPerson.frame.updateMatrixWorld(true);
  return {
    owner,
    firstPerson,
    dispose: () => {
      world.dispose();
      view.dispose();
    },
  };
};

/** Each arm pivot and held item, in its owner's frame. */
const heldPose = (owner: HeldPresentation) => {
  const frameTurn = owner.frame.getWorldQuaternion(new Quaternion()).invert();
  const inFrame = (object: Object3D) => ({
    at: owner.frame.worldToLocal(object.getWorldPosition(new Vector3())),
    turn: frameTurn.clone().multiply(object.getWorldQuaternion(new Quaternion())),
  });
  return new Map([
    ...[...owner.armRigs].flatMap(([side, rig]) =>
      (['shoulder', 'elbow', 'hand'] as const).map((pivot) => [`${side}/${pivot}`, inFrame(rig[pivot])] as const),
    ),
    ...[...owner.heldByHand].map(([side, held]) => [`held/${side}`, inFrame(held)] as const),
  ]);
};

/** A point of the doll's rest space in the figure's right arm model, as the retarget hangs that arm. */
const rightArmModelPoint = (dollPoint: Vec3): Vector3 => {
  const { place, point } = figureBodyFrame(figure, registry.models);
  const limb = figure.limbs.rightArm;
  const anchors = registry.models.get(limb.model)!.anchors!;
  const fromJoint = new Vector3(...place(dollPoint)).sub(new Vector3(...point(figure.body.joints.rightShoulder)));
  // The arm model hangs turned half round.
  return new Vector3(-fromJoint.x, fromJoint.y, -fromJoint.z)
    .add(new Vector3(...anchors[limb.joint]!))
    .sub(new Vector3(...anchors[figure.armRig.hand.pivot]!));
};

describe('wield guard on the player figure', () => {
  it.each(Object.entries(WEAPONS))('seats the %s weapon on the drawn hand where the clip seats it', (grip, item) => {
    const { owner, dispose } = drawn(item, wieldMotionFiles);
    try {
      const clip = wieldGuardClip([...wieldMotionFiles.values()][0]!.motions, grip as WieldGripClass)!;
      const handModel = owner.armRigs.get('right')!.hand.getObjectByName('hand-model')!;
      const root = owner.heldByHand.get('right')!.children[0]!;
      const definition = registry.models.get(registry.items.get(item)!.model!)!;
      const seated = heldModelFrame(root).localToWorld(new Vector3(...definition.grip!.at));
      expect(seated.distanceTo(handModel.localToWorld(rightArmModelPoint(clip.held!.at)))).toBeLessThan(EXACT_METRES);
      const seatTurn = handModel
        .getWorldQuaternion(new Quaternion())
        .multiply(new Quaternion().fromArray(clip.held!.turn));
      expect(root.getWorldQuaternion(new Quaternion()).angleTo(seatTurn)).toBeLessThan(EXACT_RADIANS);
    } finally {
      dispose();
    }
  });

  it.each(Object.entries(WEAPONS))('draws the %s guard in first person as the world body holds it', (_, item) => {
    const { owner, firstPerson, dispose } = drawn(item, wieldMotionFiles);
    try {
      const world = heldPose(owner);
      const view = heldPose(firstPerson);
      expect([...view.keys()].sort()).toEqual([...world.keys()].sort());
      for (const [key, { at, turn }] of world) {
        expect(view.get(key)!.at.distanceTo(at), key).toBeLessThan(EXACT_METRES);
        expect(view.get(key)!.turn.angleTo(turn), key).toBeLessThan(EXACT_RADIANS);
      }
    } finally {
      dispose();
    }
  });
});
