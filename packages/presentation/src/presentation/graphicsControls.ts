import {
  type GraphicsKey,
  type GraphicsOptions,
  type GraphicsSettings,
  type GraphicsValues,
  resolveGraphics,
  setGraphicsSetting,
} from '@skelly/engine/look';
import { readGraphicsSettings, writeGraphicsSettings } from './graphicsSettings.ts';

interface GraphicsTargets {
  mood?: {
    setRenderScale: (value: number, explicit: boolean) => void;
    setBloomScale: (value: number) => void;
    setDrugVignetteScale: (value: number) => void;
  };
  shadows?: { setSmallSunMap: (value: boolean) => void };
  vehicleFinishes?: { setEnabled: (value: boolean) => void };
  meshes: {
    setFastCamo: (value: boolean) => void;
    setCoarseWeathering: (value: boolean) => void;
    setCachedSurfaceNoise: (value: boolean) => void;
  };
}

export class GraphicsControls {
  private settings: GraphicsSettings;
  private readonly source: 'player' | 'mod';
  readonly tuning: GraphicsOptions;
  /** Hears each setting whose resolved value a `set` or `clear` changed, once the change is applied. */
  onChange:
    | ((key: GraphicsKey, from: GraphicsValues[GraphicsKey], to: GraphicsValues[GraphicsKey]) => void)
    | undefined;
  private readonly targets: GraphicsTargets;
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined;

  constructor(
    tuning: GraphicsOptions,
    targets: GraphicsTargets,
    options: {
      source?: 'player' | 'mod';
      storage?: Pick<Storage, 'getItem' | 'setItem'>;
    } = {},
  ) {
    const { source = 'player', storage } = options;
    this.tuning = tuning;
    this.source = source;
    this.targets = targets;
    this.storage = storage;
    this.settings = source === 'player' ? readGraphicsSettings(tuning, storage) : {};
    this.apply();
  }

  get player(): GraphicsSettings {
    return { ...this.settings };
  }

  get values(): GraphicsValues {
    return resolveGraphics(this.tuning, this.settings);
  }

  set<K extends GraphicsKey>(key: K, value: GraphicsValues[K]): void {
    const before = this.values;
    this.settings = setGraphicsSetting(this.tuning, this.settings, key, value);
    this.changed(before);
  }

  clear(key: GraphicsKey): void {
    const before = this.values;
    const next = { ...this.settings };
    delete next[key];
    this.settings = next;
    this.changed(before);
  }

  private changed(before: GraphicsValues): void {
    writeGraphicsSettings(this.tuning, this.settings, this.storage);
    this.apply();
    const after = this.values;
    for (const key of Object.keys(after) as GraphicsKey[]) {
      if (before[key] !== after[key]) {
        this.onChange?.(key, before[key], after[key]);
      }
    }
  }

  private apply(): void {
    const { values } = this;
    this.targets.mood?.setRenderScale(
      values.renderScale,
      this.source === 'mod' || this.settings.renderScale !== undefined,
    );
    this.targets.mood?.setBloomScale(values.bloomScale);
    this.targets.mood?.setDrugVignetteScale(values.drugVignette);
    this.targets.shadows?.setSmallSunMap(values.smallSunMap);
    this.targets.vehicleFinishes?.setEnabled(values.vehicleFinishes);
    this.targets.meshes.setFastCamo(values.fastCamo);
    this.targets.meshes.setCoarseWeathering(values.coarseWeathering);
    this.targets.meshes.setCachedSurfaceNoise(values.cachedSurfaceNoise);
  }
}
