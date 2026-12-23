import { claimed, claimedId } from '../core/capabilities.ts';
import { type Registry, requireDayCycle } from '../core/content.ts';
import { CHUNK } from '../core/coords.ts';
import { GENERATED_SITES } from '../core/generatedSites.ts';
import type { SaveWorldIdentity } from '../core/saveFormat.ts';
import { BLOCK_SIZE, chunksFor, makeScale, type Scale } from '../core/scale.ts';
import { VIEW_RADIUS_BOUNDS_M } from '../core/schema/graphics.ts';
import type { StartDef } from '../core/schema/starts.ts';
import type { WeatheringDef } from '../core/schema.ts';
import { resolveWeatheringUrl, type WeatheringTuning } from '../core/weatheringUrl.ts';
import type { VoicePitchOverrides } from './actorAudio.ts';
import type { StartupContent } from './bundledContent.ts';
import { sweepFromUrl } from './ragdollConfig.ts';
import {
  isPracticeStart,
  requireStart,
  runStartId,
  type StartRefusal,
  selectStart,
  startRefusal,
} from './startSelection.ts';

export interface GameConfig {
  content: StartupContent;
  startId: string;
  seed: number;
  scale: Scale;
  /** View (mesh) radius in metres. */
  radiusM: number;
  /** The same radius in chunks, rounded up. */
  radiusChunks: number;
  /** Content-owned startup ring, capped by the view radius. */
  readyRadiusChunks: number;
  /** Content-owned streaming hysteresis in chunks, which may be fractional. */
  streamHysteresisChunks: number;
  /** Content-owned camera far plane as a multiple of the fog's end. */
  fogFarPlaneScale: number;
  /** Content-owned shape of the distance fog over its band. */
  fogCurveExponent: number;
  /** Calendar seconds at the start (time of day on day 1). */
  start: number;
  /** Debug keys are on (hash `debug`). */
  debug: boolean;
  ragdollSweep?: number;
  /** Debug-only walking-lune vertical/horizontal ratio (hash `wobbleFlat`, 0 to 1). */
  debugWobbleFlat?: number;
  /** Debug-only OU noise strength multiplier (hash `wobbleNoiseScale`, 0 to 8). */
  debugWobbleNoiseScale?: number;
  /** The voice-size probe's pitch multipliers, set only in a debug run of that site. */
  debugVoicePitch?: VoicePitchOverrides;
  /** Debug-only fresh-session start in metres (hash `at`, `[x,z]` or `[x,z,yawDegrees]`). */
  debugStart?: DebugStart;
  /**
   * A fresh start facing a showroom prop of this furniture type (hash `focus`), so a look request lands
   * in front of the thing to look at. See `packages/deadvox/docs/test-house.md`, "Focus".
   */
  focus?: string;
  /**
   * The selected scenario, authored layout or debug world.
   */
  site: SiteName;
  authoredDecals: boolean;
  /**
   * The ground has its eased slopes, drawn and walked, in every start; hash `ramps` can turn them off, so the debug
   * overlay's triangle count read with and without slopes shows what they cost. It sets the simulation world's
   * `ramps` switch, which the debug action flips; see `packages/deadvox/docs/decisions/0013-ramps-over-voxel-steps.md`.
   */
  ramps: boolean;
  /** The city's tallest buildings, in storeys, from the start. */
  storeys: number;
  /** Fixed occupancy from the start; null selects the frozen seeded field. */
  density: number | null;
  /** Site's authored weathering profile id, or the default profile's. */
  weatheringProfileId: string;
  /** Render-only weathering profile with optional debug URL edits applied. */
  weathering: WeatheringDef | undefined;
  /** Debug-only world-x boundary; only fragments east of it receive weathering. */
  weatheringSplit?: number;
  /** Actors are drawn as full built figures (`packages/presentation/src/render/mobActors.ts`) by default; hash
   * `actors:boxes` draws ActorMeshes' six boxes instead. */
  actors: ActorRenderMode;
  hideCrowdWear?: boolean;
}

/**
 * The developer state a product reads from its page hash and passes in, so the engine never reads the page URL.
 * Every key is optional and an absent key keeps the default. Why this is hash state:
 * `docs/decisions/0006-url-mods-and-hash-state.md`, "Decision".
 */
export type DeveloperState = WeatheringTuning & {
  readonly debug?: boolean;
  readonly save?: boolean;
  readonly seed?: number;
  readonly radius?: number;
  readonly actors?: string;
  readonly crowdWear?: boolean;
  readonly decals?: boolean;
  readonly ramps?: boolean;
  readonly at?: readonly number[];
  readonly focus?: string;
  readonly weatheringSplit?: number;
  readonly wobbleFlat?: number;
  readonly wobbleNoiseScale?: number;
  readonly voicePitch?: number;
  readonly voicePitchLarge?: number;
  readonly ragdollSweep?: number;
};

export type ActorRenderMode = 'boxes' | 'detailed';

const requireGraphics = (content: StartupContent) => {
  const graphics = claimed(content.registry.graphics, 'graphics');
  if (!graphics) {
    throw new Error('Missing core graphics tuning');
  }
  return graphics;
};

/** The content's view radius, which a run takes unless its start row or a debug hash names another. */
export const defaultViewRadiusM = (content: StartupContent): number => requireGraphics(content).viewRadiusM;

const radiusFields = (
  scale: Scale,
  content: StartupContent,
  radiusM: number,
): Pick<GameConfig, 'radiusM' | 'radiusChunks' | 'readyRadiusChunks'> => ({
  radiusM,
  radiusChunks: chunksFor(scale, radiusM),
  readyRadiusChunks: chunksFor(scale, Math.min(radiusM, requireGraphics(content).readyRadiusM)),
});

const defaultStart = (content: StartupContent): number => requireDayCycle(content.registry).defaultStartGameTimeOfDay;

const configForStart = ({
  seed,
  radiusM,
  content,
  selectedStart,
  blockSize = BLOCK_SIZE,
}: {
  seed: number;
  radiusM: number;
  content: StartupContent;
  selectedStart: StartDef;
  blockSize?: number;
}): GameConfig => {
  const scale = makeScale(blockSize);
  const profile = claimed(content.registry.weathering, 'defaultWeathering');
  const profileId = claimedId(content.registry.weathering, 'defaultWeathering');
  const graphics = requireGraphics(content);
  return {
    content,
    startId: selectedStart.id,
    seed,
    scale,
    ...radiusFields(scale, content, radiusM),
    streamHysteresisChunks: graphics.streamHysteresisM / (CHUNK * scale.blockSize),
    fogFarPlaneScale: graphics.fogFarPlaneScale,
    fogCurveExponent: graphics.fogCurveExponent,
    start: selectedStart.startTimeGameTimeOfDay ?? defaultStart(content),
    debug: false,
    site: selectedStart.site,
    authoredDecals: true,
    ramps: true,
    storeys: selectedStart.storeys ?? 1,
    density: selectedStart.density ?? null,
    weatheringProfileId: profileId,
    weathering: profile ? { ...profile } : undefined,
    actors: 'detailed',
  };
};

/** The benchmark passes other block sizes; the game always uses BLOCK_SIZE. */
export const makeConfig = (
  seed: number,
  radiusM: number,
  content: StartupContent,
  blockSize = BLOCK_SIZE,
): GameConfig =>
  configForStart({ seed, radiusM, content, selectedStart: requireStart(content, content.defaultStart), blockSize });

/** `boxes`; anything else (including absent) is 'detailed'. */
export const actorRendererFromUrl = (actors: string | null | undefined): ActorRenderMode =>
  actors === 'boxes' ? 'boxes' : 'detailed';

export type SiteName = string;

export interface DebugStart {
  x: number;
  z: number;
  yawDegrees?: number;
}

/** A debug-only number inside its bounds; anything else keeps the default. */
const debugNumber = (hash: DeveloperState, value: number | undefined, min: number, max: number): number | undefined =>
  hash.debug === true && value !== undefined && Number.isFinite(value) && value >= min && value <= max
    ? value
    : undefined;

const debugWeatheringSplit = (hash: DeveloperState, site: SiteName): number | undefined => {
  if (hash.debug !== true) {
    return undefined;
  }
  const split = debugNumber(hash, hash.weatheringSplit, -256, 256);
  if (split === undefined && hash.weatheringSplit !== undefined) {
    // biome-ignore lint/suspicious/noConsole: a malformed debug hash needs a visible fallback warning.
    console.warn(
      `Ignoring invalid weatheringSplit value "${hash.weatheringSplit}"; expected a number from -256 to 256 metres.`,
    );
  }
  return split ?? (site === 'weatheringTest' && hash.weatheringSplit === undefined ? 0 : undefined);
};

const debugStartOf = ({ debug, at }: DeveloperState): DebugStart | undefined => {
  if (debug !== true || at === undefined) {
    return undefined;
  }
  if (at.length !== 2 && at.length !== 3) {
    // biome-ignore lint/suspicious/noConsole: a malformed debug hash needs a visible fallback warning.
    console.warn(`Ignoring invalid debug start position [${at.join(',')}]; expected at:[x,z] or [x,z,yaw].`);
    return undefined;
  }
  const [x, z, yawDegrees] = at;
  return { x: x!, z: z!, ...(yawDegrees === undefined ? {} : { yawDegrees }) };
};

/** A debug run is ephemeral, so it neither saves nor loads unless hash `save` also asks for it. */
export const savingEnabledFromUrl = (hash: DeveloperState): boolean => hash.debug !== true || hash.save === true;

/**
 * Whether the review map may show `site`: an admitted layout or scenario, or a generated site, the weathering test
 * only in a debug run. Authored names need admitted rows, so a refused pack's site is unknown.
 */
export const isReviewSite = (
  site: SiteName,
  registry: Pick<Registry, 'layouts' | 'scenarios'>,
  debug = false,
): boolean =>
  (GENERATED_SITES.has(site) && (debug || site !== 'weatheringTest')) ||
  registry.layouts.has(site) ||
  registry.scenarios.has(site);

/** A fresh run's seed when neither the link nor the start names one. */
export const randomSeed = (): number => crypto.getRandomValues(new Int32Array(1))[0]!;

/** The site's authored weathering profile, or the default, with the debug tuning the hash carries. */
export const applyWeatheringConfig = (
  config: GameConfig,
  hash: WeatheringTuning,
  registry: Pick<Registry, 'layouts' | 'weathering'> = config.content.registry,
): void => {
  const siteProfileId =
    registry.layouts.get(config.site)?.weatheringProfile ?? claimedId(registry.weathering, 'defaultWeathering');
  const weathering = resolveWeatheringUrl(hash, registry.weathering, siteProfileId, config.debug);
  config.weatheringProfileId = weathering?.profileId ?? siteProfileId;
  config.weathering = weathering?.settings;
};

/** Saves and replays supply world identity, not the viewer's drawing choices, which the startup config keeps. */
export const restoreConfig = (
  identity: SaveWorldIdentity,
  { content, radiusM, debug, actors, hideCrowdWear }: GameConfig,
  hash: DeveloperState,
  intent: 'continue' | 'replay',
): GameConfig => {
  const selectedStart = requireStart(content, identity.startId, debug);
  if (selectedStart.site !== identity.site) {
    throw new Error(`Start "${identity.startId}" does not start on site "${identity.site}"`);
  }
  if (intent === 'continue' && isPracticeStart(content.registry, selectedStart.id)) {
    throw new Error('Practice cannot bind a save or restore a world');
  }
  const { seed, blockSize, storeys, density, clock } = identity;
  const config = configForStart({ seed, blockSize, radiusM, content, selectedStart });
  config.start = clock.start;
  config.storeys = storeys;
  config.density = density;
  config.debug = debug;
  config.actors = actors;
  config.hideCrowdWear = hideCrowdWear === true;
  applyWeatheringConfig(config, hash);
  return config;
};

const validHashRadius = ({ radius }: DeveloperState): number | undefined =>
  radius !== undefined && radius >= VIEW_RADIUS_BOUNDS_M.min && radius <= VIEW_RADIUS_BOUNDS_M.max ? radius : undefined;

/**
 * Starts the run from its start row (site, time of day and seed), then reads the developer state the product read
 * from its hash, falling back to defaults. A site uses its authored weathering profile or the default; a debug hash can tune its
 * values, or set `weatheringSplit` to limit it to world x at or east of the split. The debug tools also read and
 * write look state, documented in `packages/deadvox/src/debug/lookUrl.ts`.
 * The product supplies where its ragdoll sweep places the viewer.
 */
export const startConfigFromUrl = (
  query: URLSearchParams,
  hash: DeveloperState,
  content: StartupContent,
  ragdollSweepViewer: DebugStart,
): GameConfig | StartRefusal => {
  const entryStart = selectStart(content, content.defaultStart);
  if (startRefusal(entryStart)) {
    return entryStart;
  }
  const debug = hash.debug === true;
  const selectedStart = selectStart(content, runStartId(content), debug);
  if (startRefusal(selectedStart)) {
    return selectedStart;
  }
  const config = configForStart({
    seed: hash.seed === undefined ? (selectedStart.seed ?? randomSeed()) : hash.seed | 0,
    radiusM: validHashRadius(hash) ?? selectedStart.viewRadiusM ?? defaultViewRadiusM(content),
    content,
    selectedStart,
  });
  config.debug = debug;
  config.authoredDecals = hash.decals !== false;
  config.ramps = hash.ramps ?? config.ramps;
  Object.assign(config, sweepFromUrl(query, hash.ragdollSweep, config, ragdollSweepViewer));
  applyWeatheringConfig(config, hash);
  const weatheringSplit = debugWeatheringSplit(hash, config.site);
  if (weatheringSplit !== undefined) {
    config.weatheringSplit = weatheringSplit;
  }
  const debugStart = debugStartOf(hash);
  if (debugStart) {
    config.debugStart = debugStart;
  }
  const focus = hash.focus?.trim();
  if (focus) {
    config.focus = focus;
  }
  const debugWobbleFlat = debugNumber(hash, hash.wobbleFlat, 0, 1);
  if (debugWobbleFlat !== undefined) {
    config.debugWobbleFlat = debugWobbleFlat;
  }
  const debugWobbleNoiseScale = debugNumber(hash, hash.wobbleNoiseScale, 0, 8);
  if (debugWobbleNoiseScale !== undefined) {
    config.debugWobbleNoiseScale = debugWobbleNoiseScale;
  }
  if (config.debug && config.site === 'voice_size') {
    config.debugVoicePitch = { voicePitch: hash.voicePitch, voicePitchLarge: hash.voicePitchLarge };
  }
  config.actors = actorRendererFromUrl(hash.actors);
  config.hideCrowdWear = debug && hash.crowdWear === false;
  return config;
};

/** The throwing form for programmer callers that require a playable configuration. */
export const configFromUrl = (
  query: URLSearchParams,
  hash: DeveloperState,
  content: StartupContent,
  ragdollSweepViewer: DebugStart,
): GameConfig => {
  const config = startConfigFromUrl(query, hash, content, ragdollSweepViewer);
  if (startRefusal(config)) {
    const id = config.kind === 'missing-entry-default' ? undefined : config.id;
    throw new Error(`No admitted playable start "${id ?? '(entry default missing)'}"`);
  }
  return config;
};
