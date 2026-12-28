import type { Registry } from '@skelly/engine/content';
import type { GridSize, Item } from '@skelly/engine/inventory';
import { realSeconds } from '@skelly/engine/sim';
import type { Camera, Material, Object3D } from 'three';
import { AmbientLight, DirectionalLight, Group, Mesh, OrthographicCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { fabricGrain } from './fabricGrain.ts';
import type { RealClock } from './frameBudget.ts';
import { GpuPrograms } from './gpuPrograms.ts';
import { itemLook } from './itemLook.ts';
import { applyItemStateLook, disposeItemState } from './itemStateLook.ts';
import { MaterialPatches } from './materialPatches.ts';
import { ModelFlames } from './modelFlame.ts';
import { partPictureWarmUp } from './modelMaterials.ts';
import { groundModelFrame, type ModelLibrary, visibleBounds } from './models.ts';
import { partWear } from './partWear.ts';
import { retainedSurfaces } from './retainedSurfaces.ts';
import { siteMarkMaterials } from './slotSockets.ts';

/** Where the reference camera sits around a model: radians, and a framing extent per bounding radius for views or a margin over projected still bounds. */
export interface ReferencePose {
  readonly yaw: number;
  readonly pitch: number;
  readonly framing: number;
}

/** Linking a painter's programs before a picture needs them, a frame at a time. */
export interface PictureWarmUp {
  /** One frame's share of the work; true once nothing is left to do. */
  step: () => boolean;
  /** Goes up as the work moves. */
  readonly completed: number;
}

export interface PicturePainter {
  paint: (model: Object3D, pose: ReferencePose, width: number, height: number) => string;
  /** Draws the model at a pose and returns the drawn surface; read it before the next paint or view. */
  view: (model: Object3D, pose: ReferencePose, width: number, height: number) => CanvasImageSource;
  /**
   * Prepares the programs that drawing `standIns` takes, and frees their geometry once done. A painter with no programs
   * has none to prepare.
   */
  warmUp?: (standIns: readonly Mesh[]) => PictureWarmUp;
  dispose: () => void;
}

/** A renderer without the last four cannot say when a program has linked, so it is not warmed. */
type PictureRenderer = Pick<
  WebGLRenderer,
  'setSize' | 'setClearColor' | 'render' | 'domElement' | 'dispose' | 'forceContextLoss'
> &
  Partial<Pick<WebGLRenderer, 'compile' | 'extensions' | 'getContext' | 'info'>>;

interface DrawOptions {
  readonly pose: ReferencePose;
  readonly width: number;
  readonly height: number;
  readonly fit: 'projected' | 'radius';
}

interface ItemPicturesOptions {
  readonly painter?: PicturePainter;
  readonly framing?: number;
}

/** The inventory still's pose: three-quarter view from the front right, slightly above. */
const PICTURE_POSE: ReferencePose = {
  yaw: Math.PI / 4,
  pitch: Math.atan2(0.7, Math.SQRT2),
  framing: 1.1,
};

const PICTURE_PIXELS_PER_CELL = 128;

/** The raster dimensions preserve a grid item's footprint, including its placed rotation. */
export const pictureSurfaceSize = ({ w, h }: GridSize): { readonly width: number; readonly height: number } => ({
  width: w * PICTURE_PIXELS_PER_CELL,
  height: h * PICTURE_PIXELS_PER_CELL,
});

/** The orthographic half-height that contains projected bounds while using as much of the surface as possible. */
export const fittedPictureExtent = (halfWidth: number, halfHeight: number, aspect: number, framing: number): number =>
  Math.max(halfHeight, halfWidth / aspect) * framing;

const referenceCamera = (model: Object3D, { pose, width, height, fit }: DrawOptions): OrthographicCamera => {
  const bounds = visibleBounds(model);
  const centre = bounds.getCenter(new Vector3());
  const radius = Math.max(bounds.getSize(new Vector3()).length() / 2, 0.001);
  const aspect = width / height;
  const camera = new OrthographicCamera(-1, 1, 1, -1, radius * 0.01, radius * 10);
  const direction = new Vector3(
    Math.cos(pose.pitch) * Math.sin(pose.yaw),
    Math.sin(pose.pitch),
    Math.cos(pose.pitch) * Math.cos(pose.yaw),
  );
  camera.position.copy(centre).add(direction.multiplyScalar(radius * 3));
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  let halfWidth = 0;
  let halfHeight = 0;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const point = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
        halfWidth = Math.max(halfWidth, Math.abs(point.x));
        halfHeight = Math.max(halfHeight, Math.abs(point.y));
      }
    }
  }
  const extent =
    fit === 'projected'
      ? fittedPictureExtent(halfWidth, halfHeight, aspect, pose.framing)
      : (radius * pose.framing) / Math.min(aspect, 1);
  camera.left = -extent * aspect;
  camera.right = extent * aspect;
  camera.top = extent;
  camera.bottom = -extent;
  camera.updateProjectionMatrix();
  return camera;
};

/** The camera `PicturePainter.view` draws a model through, so marks laid over the drawn surface stay on the model. */
export const viewCamera = (model: Object3D, pose: ReferencePose, width: number, height: number): OrthographicCamera =>
  referenceCamera(model, { pose, width, height, fit: 'radius' });

/** Where world points fall on a surface `camera` draws, as the pixel rectangle around them. */
export const surfaceRect = (
  camera: Camera,
  points: readonly Vector3[],
  width: number,
  height: number,
): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const point of points) {
    const { x, y } = point.clone().project(camera);
    xs.push(((x + 1) / 2) * width);
    ys.push(((1 - y) / 2) * height);
  }
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
};

/**
 * The longest a warm-up holds loading on the GPU. Ten seconds is the usual limit of a person's attention on a wait, and
 * this one only spares the first picture a shorter wait of its own.
 */
const WARM_UP_WAIT_LIMIT_REAL_SECONDS = realSeconds(10);
/**
 * Frames that look before the limit counts: a fence or a link changes only between frames, so after one long frame or a
 * hidden tab a single look says nothing.
 */
const WARM_UP_LOOKS = 10;

/**
 * A separate reference scene keeps pictures independent of world light and handling motion. The engine's walk never
 * reaches it, so the painter installs the patches that belong to a model's own surface; the world's light patches stay
 * out, since the reference scene has no world to light it.
 */
export const referencePainter = (
  createRenderer: () => PictureRenderer = () => new WebGLRenderer({ alpha: true, antialias: true }),
  now: RealClock = () => performance.now(),
): PicturePainter => {
  let renderer: PictureRenderer | undefined;
  let disposed = false;
  const surfacePatches = new MaterialPatches();
  surfacePatches.add(fabricGrain);
  surfacePatches.add(partWear);
  const retained = retainedSurfaces();
  /** Hands `use` the model lit and patched as every picture draws it, which is what a program is keyed by. */
  const inReferenceScene = (model: Object3D, use: (scene: Scene) => void): void => {
    const scene = new Scene();
    scene.add(new AmbientLight(0xff_ff_ff, 2));
    const key = new DirectionalLight(0xff_ff_ff, 3);
    key.position.set(2, 3, 4);
    scene.add(key, model);
    try {
      retained.draw(model, () => {
        surfacePatches.apply(scene);
        use(scene);
      });
    } finally {
      scene.remove(model);
    }
  };
  const draw = (model: Object3D, camera: OrthographicCamera, width: number, height: number): PictureRenderer => {
    if (disposed) {
      throw new Error('Picture painter is disposed');
    }
    renderer ??= createRenderer();
    const painter = renderer;
    painter.setSize(width, height);
    painter.setClearColor(0, 0);
    inReferenceScene(model, (scene) => painter.render(scene, camera));
    return painter;
  };
  /** Without parallel compilation a link blocks for as long whenever it runs, so it waits for its picture. */
  const cannotWarm = (made: PictureRenderer): boolean =>
    !made.extensions?.has('KHR_parallel_shader_compile') || made.getContext!().isContextLost();
  const drawAll = (painter: PictureRenderer, standIns: readonly Mesh[]): void => {
    const all = new Group().add(...standIns);
    painter.setSize(1, 1);
    inReferenceScene(all, (scene) => painter.render(scene, viewCamera(all, PICTURE_POSE, 1, 1)));
  };
  /** Frees what the warm-up holds: its fence and its stand-ins. */
  let releaseWarmUp: (() => void) | undefined;
  // One program's compile a frame, then the link checks the world's programs get, then one draw of everything, which
  // is when a driver finishes the programs. It is best effort: whatever it gives up on, a picture does for itself.
  const warmUp = (standIns: readonly Mesh[]): PictureWarmUp => {
    // The budget paces link checks only without parallel compilation, where nothing is warmed.
    const programs = new GpuPrograms(realSeconds(0));
    /** Gone once the warm-up has finished or given up. */
    let pending: readonly Mesh[] | undefined = standIns;
    let next = 0;
    let fence: WebGLSync | null = null;
    let caughtUp = false;
    let deadline = 0;
    let looks = 0;
    const context = (): WebGL2RenderingContext => renderer!.getContext!() as WebGL2RenderingContext;
    const dropFence = (): void => {
      if (fence) {
        context().deleteSync(fence);
        fence = null;
      }
    };
    const release = (): void => {
      dropFence();
      // Geometry holds no program, unlike the materials, which stay with whoever made them.
      for (const geometry of new Set(pending?.map((mesh) => mesh.geometry))) {
        geometry.dispose();
      }
      pending = undefined;
    };
    const outOfTime = (): boolean => {
      looks += 1;
      return looks > WARM_UP_LOOKS && now() >= deadline;
    };
    // A link check waits for all the GPU process has yet to do, even for a program that reports itself linked. A fence
    // says when that is done without waiting for it. True once there is nothing left for the warm-up to wait for.
    const waitForGpu = (): boolean => {
      const gl = context();
      if (!fence) {
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        deadline = now() + WARM_UP_WAIT_LIMIT_REAL_SECONDS * 1000;
        return !fence;
      }
      const status = gl.getSyncParameter(fence, gl.SYNC_STATUS);
      if (status === gl.SIGNALED) {
        caughtUp = true;
        dropFence();
        return false;
      }
      // Any answer but these two is a query that failed.
      return status !== gl.UNSIGNALED || outOfTime();
    };
    /** One frame's work; true once the warm-up has finished or given up. */
    const advance = (painter: WebGLRenderer, meshes: readonly Mesh[]): boolean => {
      const standIn = meshes[next];
      if (standIn) {
        next += 1;
        inReferenceScene(standIn, (scene) => painter.compile(scene, viewCamera(standIn, PICTURE_POSE, 1, 1)));
        return false;
      }
      if (!caughtUp) {
        return waitForGpu();
      }
      if (!programs.step(painter)) {
        return outOfTime();
      }
      drawAll(painter, meshes);
      return true;
    };
    const makeRenderer = (): boolean => {
      try {
        renderer = createRenderer();
        return false;
      } catch {
        // No second context to be had: that is for the first picture to report, not for loading to fail on.
        return true;
      }
    };
    const step = (): boolean => {
      if (!pending) {
        return true;
      }
      const done = renderer ? cannotWarm(renderer) || advance(renderer as WebGLRenderer, pending) : makeRenderer();
      if (done) {
        release();
      }
      return done;
    };
    releaseWarmUp = release;
    return {
      step,
      get completed() {
        return next + programs.completed;
      },
    };
  };
  return {
    warmUp,
    paint(model, pose, width, height) {
      return draw(
        model,
        referenceCamera(model, { pose, width, height, fit: 'projected' }),
        width,
        height,
      ).domElement.toDataURL();
    },
    view(model, pose, width, height) {
      return draw(model, viewCamera(model, pose, width, height), width, height).domElement;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      releaseWarmUp?.();
      retained.dispose();
      renderer?.dispose();
      renderer?.forceContextLoss();
      renderer = undefined;
    },
  };
};

export class ItemPictures {
  /** The materials of the site marks drawn through `view`. */
  readonly siteMarkMaterials = siteMarkMaterials();
  private workWarmUp: PictureWarmUp | undefined;
  /**
   * The warm-up's own materials, kept while the painter lives: a renderer frees a program with its last material, and
   * a form with no wear is drawn in these.
   */
  private standInMaterials: Material[] = [];
  private readonly cache = new Map<string, string>();
  private readonly flames = new ModelFlames('picture-light-flame');

  private readonly registry: Registry;
  private readonly models: Pick<ModelLibrary, 'has' | 'groundLook'>;
  /** Models a picture found still loading. */
  private readonly awaited = new Set<string>();
  private arrivals = 0;
  private readonly painter: PicturePainter;
  private readonly capacity: number;
  private readonly pose: ReferencePose;
  private disposed = false;

  constructor(
    registry: Registry,
    models: Pick<ModelLibrary, 'has' | 'groundLook'>,
    capacity: number,
    { painter = referencePainter(), framing = PICTURE_POSE.framing }: ItemPicturesOptions = {},
  ) {
    this.registry = registry;
    this.models = models;
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error('Picture cache capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.painter = painter;
    this.pose = { ...PICTURE_POSE, framing };
  }

  /**
   * Goes up once a model some picture waited for has loaded, so a screen redraws its pictures as they become
   * paintable and not on each of the library's other loads.
   */
  get version(): number {
    const arrived = [...this.awaited].filter((model) => this.models.has(model));
    if (arrived.length > 0) {
      for (const model of arrived) {
        this.awaited.delete(model);
      }
      this.arrivals += 1;
    }
    return this.arrivals;
  }

  /**
   * One frame's share of linking the programs `view` takes for a worked vehicle and its site marks; true once nothing
   * is left. Its parts share a few forms, so stand-ins serve with no vehicle at hand.
   */
  warmUpWorkView(markColor: string): boolean {
    if (this.disposed || !this.painter.warmUp) {
      return true;
    }
    if (!this.workWarmUp) {
      const parts = partPictureWarmUp().children as Mesh[];
      this.standInMaterials = parts.map((part) => part.material as Material);
      const mark = new Mesh(parts[0]!.geometry, this.siteMarkMaterials.of(markColor));
      this.workWarmUp = this.painter.warmUp([...parts, mark]);
    }
    return this.workWarmUp.step();
  }

  get warmUpCompleted(): number {
    return this.workWarmUp?.completed ?? 0;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cache.clear();
    this.siteMarkMaterials.dispose();
    for (const material of this.standInMaterials) {
      material.dispose();
    }
    this.standInMaterials = [];
    this.workWarmUp = undefined;
    this.painter.dispose();
    this.flames.dispose();
  }

  picture(item: Item, footprint: GridSize = { w: 1, h: 1 }): string | undefined {
    if (this.disposed) {
      return undefined;
    }
    const look = itemLook(this.registry, item);
    if (!look) {
      return undefined;
    }
    const size = pictureSurfaceSize(footprint);
    const key = JSON.stringify([look, size]);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const model = this.model(item);
    if (!model) {
      return undefined;
    }
    let picture: string;
    try {
      picture = this.painter.paint(model, this.pose, size.width, size.height);
    } finally {
      this.disposeModel(model);
    }
    if (this.cache.size === this.capacity) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(key, picture);
    return picture;
  }

  /** The item instance's own ground model, as the world draws it; undefined until every part has loaded. */
  model(item: Item): Object3D | undefined {
    const look = this.disposed ? undefined : itemLook(this.registry, item);
    if (!look) {
      return undefined;
    }
    // ModelLibrary reports declared-model failures; waiting for all parts avoids a misleading partial model.
    const missing = [look.model, ...look.slots.flatMap((slot) => slot.model ?? [])].filter(
      (part) => !this.models.has(part),
    );
    if (missing.length > 0) {
      for (const part of missing) {
        this.awaited.add(part);
      }
      return undefined;
    }
    const model = this.models.groundLook(look);
    if (model) {
      applyItemStateLook(model, look, this.registry);
      try {
        this.flames.onModel(this.registry, item, model, groundModelFrame);
      } catch (error) {
        this.disposeModel(model);
        throw error;
      }
    }
    return model;
  }

  disposeModel(model: Object3D): void {
    disposeItemState(model);
  }

  /** Draws a model from `model` with the pictures' own renderer, so the viewer needs no second context. */
  view(model: Object3D, pose: ReferencePose, width: number, height: number): CanvasImageSource | undefined {
    return this.disposed ? undefined : this.painter.view(model, pose, width, height);
  }
}
