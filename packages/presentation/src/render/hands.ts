// Transitional optical effects and carry adapter; physical actor colour belongs to PlayerMeshes.

import type { FigureDef } from '@skelly/engine/content';
import {
  claimed,
  defOf,
  type HandSide,
  type Inventory,
  type Item,
  isInHeldItemSlotTree,
} from '@skelly/engine/inventory';
import {
  heldAdsStandoffMetres,
  heldTorsoForwardDegrees,
  type MeleePoseFrame,
  type OpticLensFrame,
  presentedOptic,
  projectLensAperture,
  projectOpticReticle,
} from '@skelly/engine/pose';
import {
  DirectionalLight,
  DoubleSide,
  Fog,
  Group,
  HemisphereLight,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SpotLight,
  Vector3,
  type Vector3Tuple,
  type WebGLRenderer,
} from 'three';
import { ActorAnimator, type ActorItemPose, type HandGripReach, type HeldHandlingFrame } from './actorAnimator.ts';
import { heightFogUniforms } from './heightFog.ts';
import { HeldPresentation } from './heldPresentation.ts';
import type { MaterialPatches } from './materialPatches.ts';
import { modelMaterialWarmUp } from './modelMaterials.ts';
import { LENS, type ModelLibrary } from './models.ts';
import { firstPersonShoulder, heldBodyShoulder } from './playerFigure.ts';
import { setShadowCasterClass } from './shadowCasterClasses.ts';
import type { SkyTargets } from './sky.ts';

export type { HeldFirearmPose, HeldHandlingFrame } from './actorAnimator.ts';

const HELD_ROOT_PATH = /^inventory\.hands\.(left|right)\./;

// three keys every lit program by its scene's fog and light counts, casting lights counted apart. Held pieces share
// the world's materials, so a hand scene laid out as the world is draws them with the world's programs instead of
// compiling a set of its own. Its fog and beam stand-ins fill that layout without changing how the hands look; its
// item lamps stand in through `src/render/lightPool.ts`, `LightPool`.

/** Metres; beyond anything the hand scene draws, so its fog fogs nothing. */
const UNREACHED_FOG_METRES = 1e6;

/** A beam's slot in the hand scene: casting whenever the beam casts, sampling its map, and giving no light. */
const beamStandIn = (beam: SpotLight): SpotLight => {
  const standIn = new SpotLight(undefined, 0);
  standIn.shadow = beam.shadow;
  Object.defineProperty(standIn, 'castShadow', { get: () => beam.castShadow });
  return standIn;
};

/** Transitional view adapter: physical animation belongs to ActorAnimator, optical effects stay here. */
export class HeldItems {
  private readonly scene = new Scene();
  private readonly camera: PerspectiveCamera;
  private readonly view = new Group();
  private readonly carried = new Group();
  private readonly torso = new Group();
  private readonly physical = new Group();
  private readonly light = new DirectionalLight();
  private readonly ambient = new HemisphereLight();
  private readonly animator: ActorAnimator;
  private readonly presentation: HeldPresentation;
  private visor: Object3D | undefined;
  private readonly visorMaterials: MeshBasicMaterial[] = [];
  private drawn = '';
  private opticViewFrame: OpticLensFrame | undefined;

  private readonly inventory: Inventory;
  private readonly models: ModelLibrary | undefined;
  private readonly figure: FigureDef;
  private readonly sunSource: DirectionalLight | undefined;
  private readonly patches: MaterialPatches | undefined;

  constructor(
    inventory: Inventory,
    models: ModelLibrary | undefined,
    figure: FigureDef,
    {
      nearPlaneMetres,
      playerViewFovDegrees,
      sunSource,
      beams = [],
      patches,
    }: {
      nearPlaneMetres: number;
      playerViewFovDegrees: number;
      sunSource?: DirectionalLight;
      /** The world's flashlight beams, which the hand scene holds dark stand-ins for. */
      beams?: readonly SpotLight[];
      /**
       * The play scene's patches. Held pieces share the world's materials, so the hand scene must compile them the
       * same way and leave sky exposure to them, as the play scene does.
       */
      patches?: MaterialPatches;
    },
  ) {
    this.inventory = inventory;
    this.camera = new PerspectiveCamera(playerViewFovDegrees, 1, nearPlaneMetres, 10);
    this.models = models;
    this.figure = figure;
    this.sunSource = sunSource;
    this.patches = patches;
    this.view.name = 'held-items-view';
    this.physical.name = 'held-optical-source';
    setShadowCasterClass(this.physical, 'heldModels');
    // The retained animator supplies optics only, never another visible arm/item owner.
    this.physical.visible = false;
    const presentation = new HeldPresentation(inventory.registry, figure, models, {
      frame: this.physical,
      torso: this.torso,
    });
    this.presentation = presentation;
    this.animator = new ActorAnimator(inventory, presentation, (side) => this.viewShoulder(side));
    if (sunSource) {
      this.light.shadow = sunSource.shadow;
      this.light.castShadow = sunSource.castShadow;
    }
    this.physical.add(this.torso);
    this.view.add(this.carried);
    this.scene.fog = new Fog(0, UNREACHED_FOG_METRES, 2 * UNREACHED_FOG_METRES);
    this.scene.add(
      ...beams.map(beamStandIn),
      this.view,
      this.physical,
      this.light,
      this.ambient,
      this.camera,
      presentation.warmUp(),
      modelMaterialWarmUp({ instanced: false, skyAnchored: false }),
    );
  }

  attach(object: Object3D): void {
    this.carried.add(object);
  }

  get warmUpTarget(): { scene: Scene; camera: PerspectiveCamera } {
    return { scene: this.scene, camera: this.camera };
  }

  update(
    main: PerspectiveCamera,
    pose?: MeleePoseFrame,
    recoil = 0,
    handling: HeldHandlingFrame & { poseSource?: HeldPresentation | undefined } = { firearms: [] },
  ): void {
    const slot = claimed(this.inventory.registry.wearSlots, 'headEquipment')?.id;
    const head = slot !== undefined && Object.hasOwn(this.inventory.worn, slot) ? this.inventory.worn[slot] : undefined;
    const visorModel = head && defOf(this.inventory.registry, head.type).wearable?.viewModel?.model;
    const version = `${head?.uid}:${head?.type}:${visorModel && this.models?.has(visorModel)}`;
    if (version !== this.drawn) {
      this.drawn = version;
      this.syncVisor();
    }
    this.opticViewFrame = undefined;
    this.presentation.stockSeats = handling.stockSeats;
    this.presentation.proneAds = handling.proneAds ?? false;
    this.presentation.adsEyes = handling.adsEyes;
    this.view.position.copy(main.position);
    if (handling.sourceEyeMetres) {
      this.view.position.set(...handling.sourceEyeMetres);
    }
    this.view.quaternion.copy(main.quaternion);
    this.animator.update(
      { position: this.view.position, quaternion: main.quaternion, rotation: main.rotation },
      {
        pose,
        recoil,
        handling,
        poseSource: handling.poseSource,
        viewPlacement: {
          poseItem: (frame) => this.poseOptic(frame, main),
        },
      },
    );
    this.presentation.syncWorn(this.inventory);
    this.camera.position.copy(main.position);
    this.camera.quaternion.copy(main.quaternion);
  }

  private poseOptic(
    { item, modelDefinition, aimingDownSights, firearmPose, transform, rotation, handling }: ActorItemPose,
    main: PerspectiveCamera,
  ): void {
    const settings = presentedOptic(this.inventory.registry, {
      item,
      modelDefinition,
      aimingDownSights,
      zoom: handling.opticZoom,
    })?.settings;
    const heldModel = this.animator.modelOf(item);
    if (heldModel) {
      heldModel.visible = !settings || modelDefinition?.hands?.adsStandoffByPitch !== undefined;
    }
    const diameter = modelDefinition?.gun?.sight?.ocularDiameterMetres;
    if (
      !(
        settings &&
        diameter !== undefined &&
        firearmPose?.sightEyeOffset &&
        firearmPose.sightDirection &&
        firearmPose.sightUp
      )
    ) {
      return;
    }
    const distance =
      modelDefinition?.hands?.adsViewEyeReliefMetres ??
      (modelDefinition?.hands?.adsStandoffByPitch
        ? heldAdsStandoffMetres(modelDefinition, main.rotation.x)
        : (modelDefinition!.gun!.adsStandoffMetres ?? modelDefinition!.gun!.sight!.eyeReliefMetres));
    const matrix = new Matrix4().makeBasis(
      ...(firearmPose.rootRotation.map((axis) => new Vector3(...axis)) as [Vector3, Vector3, Vector3]),
    );
    const inverse = new Quaternion().setFromRotationMatrix(matrix).invert();
    const forward = new Vector3(...firearmPose.sightDirection)
      .applyQuaternion(inverse)
      .applyQuaternion(rotation)
      .normalize();
    const up = new Vector3(...firearmPose.sightUp).applyQuaternion(inverse).applyQuaternion(rotation).normalize();
    const right = new Vector3().crossVectors(forward, up).normalize();
    up.crossVectors(right, forward).normalize();
    const eyeOffset = new Vector3(...firearmPose.sightEyeOffset).applyQuaternion(inverse).applyQuaternion(rotation);
    const glass = new Vector3(...transform.offset).add(eyeOffset).addScaledVector(forward, distance);
    const center = main.worldToLocal(this.view.localToWorld(glass));
    const aperture = projectLensAperture({
      center: [center.x, center.y, center.z],
      right: [right.x, right.y, right.z],
      up: [up.x, up.y, up.z],
      radius: diameter / 2,
      verticalFovDegrees: main.fov,
      aspect: main.aspect,
    });
    // The view group shares the main camera's orientation, so `forward` is already camera-local.
    const reticleCenter = projectOpticReticle(
      [forward.x, forward.y, forward.z],
      main.fov,
      main.aspect,
      settings.magnification,
    );
    if (aperture && reticleCenter) {
      this.opticViewFrame = { ...settings, ...aperture, reticleCenter };
    }
  }

  get opticLensFrame(): OpticLensFrame | undefined {
    return this.opticViewFrame;
  }

  viewShoulder(side: HandSide): Vector3 {
    const lean = heldTorsoForwardDegrees(this.inventory);
    const shoulder = lean
      ? heldBodyShoulder(this.figure, this.inventory.registry.models, side, {
          eyeMetres: claimed(this.inventory.registry.player, 'player')!.eye,
          leanDegrees: lean,
        })
      : firstPersonShoulder(this.figure, side);
    return new Vector3(...shoulder);
  }

  /** Where the arm on `side` is mounted in the view, for browser stages that check how a stance moves it. */
  armPosition(side: HandSide): Vector3Tuple | undefined {
    return this.presentation.arms.get(side)?.position.toArray();
  }

  /** Where the item `side` holds is drawn in the view, undefined while that hand draws none; for browser stages. */
  heldItemPosition(side: HandSide): Vector3Tuple | undefined {
    return this.presentation.heldByHand.get(side)?.position.toArray();
  }

  /**
   * How far the item `side` holds sits from that hand's grip anchor in the view, in metres and radians, undefined
   * while that hand draws none; for browser stages that check a held item follows its arm.
   */
  heldItemGripOffset(side: HandSide): { readonly gapMetres: number; readonly angleRadians: number } | undefined {
    const item = this.presentation.heldByHand.get(side);
    const anchor = this.presentation.gripAnchors.get(side);
    if (!(item && anchor)) {
      return undefined;
    }
    return {
      gapMetres: item.getWorldPosition(new Vector3()).distanceTo(anchor.getWorldPosition(new Vector3())),
      angleRadians: item.getWorldQuaternion(new Quaternion()).angleTo(anchor.getWorldQuaternion(new Quaternion())),
    };
  }

  /** See `ActorAnimator.handGripReach`. */
  handGripReach(uid: number, side: HandSide): HandGripReach | undefined {
    return this.animator.handGripReach(uid, side);
  }

  private shownModelOf(item: Item): Object3D | undefined {
    const own = this.animator.modelOf(item);
    if (own) {
      return own;
    }
    for (const { item: found, path } of this.inventory.carriedTree()) {
      if (found === item) {
        const side = isInHeldItemSlotTree(path) ? (HELD_ROOT_PATH.exec(path)?.[1] as HandSide | undefined) : undefined;
        const root = side && this.inventory.hands[side];
        return root ? this.animator.modelOf(root) : undefined;
      }
    }
    return undefined;
  }

  lensOf(item: Item, out: Vector3): boolean {
    const lens = this.shownModelOf(item)?.getObjectByName(LENS);
    if (!lens) {
      return false;
    }
    lens.getWorldPosition(out);
    return true;
  }

  lightPositionOf(item: Item, out: Vector3): boolean {
    const visual = this.animator.modelOf(item);
    if (!visual) {
      return false;
    }
    if (!this.lensOf(item, out)) {
      visual.getWorldPosition(out);
    }
    return true;
  }

  render(renderer: WebGLRenderer, main: PerspectiveCamera, sky: SkyTargets): void {
    this.patches?.apply(this.scene);
    this.light.position.copy(sky.light.position);
    this.light.color.copy(sky.light.color);
    this.light.intensity = sky.light.intensity;
    this.light.castShadow = this.sunSource?.castShadow ?? false;
    this.ambient.color.copy(sky.ambient.color);
    this.ambient.groundColor.copy(sky.ambient.groundColor);
    this.ambient.intensity = sky.ambient.intensity;
    if (this.camera.fov !== main.fov || this.camera.aspect !== main.aspect) {
      this.camera.fov = main.fov;
      this.camera.aspect = main.aspect;
      this.camera.updateProjectionMatrix();
    }
    this.visor?.scale.set(
      this.camera.aspect * Math.tan(MathUtils.degToRad(this.camera.fov / 2)),
      Math.tan(MathUtils.degToRad(this.camera.fov / 2)),
      1,
    );
    const { autoClear } = renderer;
    const cameraVisible = this.camera.visible;
    const carriedVisible = this.carried.visible;
    // The fog that shares the world's programs brings the world's mist with it, which the hands draw without.
    const mist = heightFogUniforms.uHeightFog.value;
    const density = mist.x;
    mist.x = 0;
    renderer.autoClear = false;
    try {
      if (carriedVisible && this.carried.children.some((child) => child.visible)) {
        this.camera.visible = false;
        renderer.render(this.scene, main);
        this.camera.visible = cameraVisible;
      }
      this.carried.visible = false;
      renderer.render(this.scene, this.camera);
    } finally {
      this.camera.visible = cameraVisible;
      this.carried.visible = carriedVisible;
      renderer.autoClear = autoClear;
      mist.x = density;
    }
  }

  private clearVisor(): void {
    this.visor?.removeFromParent();
    this.visor = undefined;
    for (const material of this.visorMaterials) {
      material.dispose();
    }
    this.visorMaterials.length = 0;
  }

  private syncVisor(): void {
    this.clearVisor();
    const slot = claimed(this.inventory.registry.wearSlots, 'headEquipment')?.id;
    const head = slot !== undefined && Object.hasOwn(this.inventory.worn, slot) ? this.inventory.worn[slot] : undefined;
    const entry = head && defOf(this.inventory.registry, head.type).wearable?.viewModel;
    const model = entry && this.models?.part(entry.model);
    if (!(entry && model)) {
      return;
    }
    model.traverse((object) => {
      if (!(object instanceof Mesh)) {
        return;
      }
      const source = Array.isArray(object.material) ? object.material[0] : object.material;
      const material = new MeshBasicMaterial({
        color: source.color,
        transparent: true,
        opacity: object.name === 'pane' ? entry.tint : entry.darkening,
        depthTest: false,
        depthWrite: false,
        side: DoubleSide,
      });
      object.material = material;
      this.visorMaterials.push(material);
    });
    this.visor = model;
    this.camera.add(model);
  }

  dispose(): void {
    this.clearVisor();
    this.animator.dispose();
    this.drawn = '';
  }
}
