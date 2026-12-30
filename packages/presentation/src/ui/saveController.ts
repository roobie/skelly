import type { Registry, ScreenText } from '@skelly/engine/content';
import { assertSavedLiquidContents, claimed, wornOccupancyIssue } from '@skelly/engine/inventory';
import {
  type ActiveBrowserMod,
  type AdmittedBundledMod,
  contentPackDifferences,
  currentSaveVersionIdentity,
  decodeSave,
  KNOWN_SCHEDULER_IDS,
  readSaveVersionMetadata,
  SAVE_WORLD_ID,
  type SaveBackendPreference,
  type SaveContentQuery,
  SaveCorruptionError,
  type SaveLoadResult,
  type SaveSnapshot,
  SaveStorageError,
  type SaveStorageStatus,
  type SaveStore,
  type SaveVersionIdentity,
  type SaveWorldIdentity,
  type SaveWorldOptions,
  type SaveWriteOptions,
  saveVersionDifferenceText,
} from '@skelly/engine/save';
import {
  assertFoodExposure,
  calendarAt,
  dayOf,
  type HandedCharacter,
  type RealTimestamp,
  realTimestamp,
} from '@skelly/engine/sim';
import { countText, fillText, savedTimeText } from '@skelly/engine/text';
import { html, render } from 'lit-html';
import { SaveStorage } from '../presentation/saveStorage.ts';
import { CheckpointSchedule } from './checkpointSchedule.ts';
import { factDetail } from './factDetail.ts';
import { MENU_PROBLEM_EVENT } from './menuPages.ts';
import { computeMenuState } from './menuState.ts';
import { reloadPage } from './pageLoad.ts';

const CONTINUE_KEY = 'skelly.continue-world';
const RESTORE_REFUSAL_KEY = 'skelly.restore-refusal';
const DEAD_WORLD_KEY = 'skelly.dead-world';

export const contentLookup = (registry: Registry, ...[kind, id, item]: SaveContentQuery): boolean => {
  switch (kind) {
    case 'block':
      return registry.blockIds.has(id);
    case 'item':
      if (item && registry.items.has(id)) {
        assertFoodExposure(registry, item);
        assertSavedLiquidContents(registry, item);
      }
      return registry.items.has(id);
    case 'wearSlot':
      return wornOccupancyIssue(registry, id, item) === undefined;
    case 'furniture':
      return registry.furniture.has(id);
    case 'coldStore':
      return registry.furniture.get(id)?.coldFoodRate !== undefined;
    case 'boarding':
      return registry.boardings.has(id);
    case 'climbable':
      return Boolean(registry.furniture.get(id)?.climbable);
    case 'actor':
      return registry.actors.has(id);
    case 'actorOutfit':
      return registry.actorOutfits.has(id);
    case 'outfitMix':
      return registry.outfitMixes.has(id);
    case 'sound':
      return registry.sounds.has(id);
    case 'damageKind':
      return registry.damageKinds.has(id);
    case 'meleeDamageKind':
      return registry.damageKinds.get(id)?.class === 'melee';
    case 'scheduler':
      return KNOWN_SCHEDULER_IDS.has(id);
    case 'skill':
      return registry.skills.has(id);
    case 'attribute':
      return registry.attributes.has(id);
    case 'recipe':
      return registry.recipes.has(id);
    case 'ability':
      return registry.abilities.has(id);
    case 'pool':
      return registry.pools.has(id);
    case 'start':
      return registry.starts.has(id);
    case 'scenario':
      return registry.scenarios.has(id);
    case 'vehicleBlueprint':
      return registry.vehicleBlueprints.has(id);
    default:
      return false;
  }
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
type SaveText = ScreenText['save'];
type DiscoveredSave = Omit<SaveLoadResult, 'payload'>;
interface DiscoveredWorld {
  readonly worldKey: string;
  readonly record?: DiscoveredSave;
  readonly options?: SaveWorldIdentity;
  readonly name?: string;
  readonly facts?: string;
  /** Which build and content wrote it. */
  readonly version?: string;
  readonly dead: boolean;
  readonly failure: string;
  readonly status: string;
}

const saveEnvironmentProblem = (messages: SaveText): string | undefined => {
  if (!globalThis.isSecureContext) {
    return messages.insecurePage;
  }
  if (
    typeof globalThis.crypto?.randomUUID !== 'function' ||
    typeof globalThis.crypto?.subtle?.digest !== 'function' ||
    !navigator.storage ||
    !globalThis.indexedDB
  ) {
    return messages.apisUnavailable;
  }
  return undefined;
};

const versionLabel = (saved: Partial<SaveVersionIdentity> | undefined | null, text: SaveText): string =>
  saved === null
    ? text.unreadableVersion
    : fillText(text.version, {
        build: saved?.buildRevision ?? text.unknownBuild,
        digest: saved?.digest?.slice(0, 12) ?? text.unknownVersion,
      });

/** A capture waiting for the write in flight. */
export interface QueuedSave {
  readonly snapshot: Readonly<SaveSnapshot>;
  readonly reason: string;
}

/** Where the controller's saves stand, for browser stages that wait on and check them. */
export interface SaveObservation {
  readonly ready: boolean;
  readonly savingEnabled: boolean;
  readonly storageUnavailable: boolean;
  readonly statusText: string;
  readonly failure: string;
  /** The generation of the record discovery found, undefined when it found none. */
  readonly discoveredGeneration: number | undefined;
  readonly savedGeneration: number;
  readonly writing: boolean;
  readonly queued: QueuedSave | undefined;
  readonly pageIsLeaving: boolean;
  /** Whether play has bound a session for the controller to capture. */
  readonly sessionBound: boolean;
  readonly simSeconds: number | undefined;
  readonly checkpointIntervalSimSeconds: number | undefined;
  readonly worldOptions: SaveWorldOptions | undefined;
  /** Identity of the bound or freshly minted session, distinct from title selection. */
  readonly worldId: string;
  readonly characterId: string;
}

/** Title-screen discovery, checkpoint scheduling and lifecycle save triggers. */
export class SaveController {
  readonly storage: SaveStore;
  private readonly identity: Promise<SaveVersionIdentity> | undefined;
  private identityValue: SaveVersionIdentity | undefined;
  worldKey = '';
  private worlds: DiscoveredWorld[] = [];
  private preservedAddresses: readonly string[] = [];
  private registry: Registry | undefined;
  private retirement: { readonly worldId: string; readonly generation: number } | undefined;
  restored: Readonly<SaveSnapshot> | undefined;
  restoreWorldOptions: SaveWorldIdentity | undefined;
  storageStatus: SaveStorageStatus | undefined;
  private currentRecord: DiscoveredSave | undefined;
  private savedGeneration = 0;
  private lastSaveCompletedAtRealTimestamp: RealTimestamp | undefined;
  private candidate: DiscoveredSave | undefined;
  private failureText = '';
  private storageUnavailable = false;
  private protectedCurrent = false;
  private corruptRecords = false;
  private savesStopped = false;
  private startingFresh = false;
  private requestedContinue = false;
  private deadRecord = false;
  private entered = false;
  private ready = false;
  private newWorldLauncher: ((creation: HandedCharacter) => Promise<{ enter: () => void }>) | undefined;
  private newWorldGoLabel: string;
  private statusText: string;
  /** What the last export or storage request did, kept apart so it never replaces the save state. */
  private resultText = '';
  /** A problem no render has shown yet. Its wording can't tell: a retry may fail with the same words. */
  private problemUnseen = false;
  private snapshot: (() => Readonly<SaveSnapshot>) | undefined;
  private simTime: (() => number) | undefined;
  private worldOptions: SaveWorldOptions | undefined;
  private recordSnapshotDuration: ((durationMs: number) => void) | undefined;
  private worldId = '';
  private worldName = '';
  private characterId = '';
  private readonly text: SaveText;
  private readonly goLabels: ScreenText['menu'];
  private readonly newCharacterLabel: string;
  private readonly environmentProblem: string | undefined;
  private readonly savingEnabled: boolean;
  private checkpoints: CheckpointSchedule | undefined;
  private queued: QueuedSave | undefined;
  // Death checkpoints must survive a successor's capture even while a predecessor write is in flight.
  private readonly deathCheckpoints: QueuedSave[] = [];
  private readonly captureObservers: ((reason: string) => void)[] = [];
  private writing = false;
  private requestingPersistence = false;
  private pageIsLeaving = false;
  private playHalted = false;
  private acknowledgedWin = false;

  private get failure(): string {
    return this.failureText;
  }

  private set failure(text: string) {
    this.failureText = text;
    this.problemUnseen = text !== '';
  }

  get winCheckpointStatus(): 'saved' | 'pending' | 'failed' | 'unavailable' {
    if (this.acknowledgedWin) {
      return 'saved';
    }
    if (this.storageUnavailable || !this.worldKey) {
      return 'unavailable';
    }
    return this.failure ? 'failed' : 'pending';
  }

  /** Compatibility identity, independent of the world's storage address. */
  get versionIdentity(): Promise<SaveVersionIdentity> | undefined {
    return this.identity;
  }

  get compatibilityDigest(): string | undefined {
    return this.identityValue?.digest;
  }

  get observation(): SaveObservation {
    return {
      ready: this.ready,
      savingEnabled: this.savingEnabled,
      storageUnavailable: this.storageUnavailable,
      statusText: this.statusText,
      failure: this.failure,
      discoveredGeneration: this.currentRecord?.generation,
      savedGeneration: this.savedGeneration,
      writing: this.writing,
      queued: this.queued,
      pageIsLeaving: this.pageIsLeaving,
      sessionBound: this.snapshot !== undefined,
      simSeconds: this.simTime?.(),
      checkpointIntervalSimSeconds: this.checkpoints?.intervalSimSeconds,
      worldOptions: this.worldOptions,
      worldId: this.worldId,
      characterId: this.characterId,
    };
  }

  /** Calls `observer` with the reason of every capture asked for, taken or not, for browser stages that trace them. */
  observeCaptures(observer: (reason: string) => void): void {
    this.captureObservers.push(observer);
  }

  /** Saves a periodic checkpoint now, for browser stages that cannot wait out the interval. */
  checkpointNow(): void {
    this.checkpoints?.makeDue();
    this.afterFrame();
  }

  finishWin(): void {
    this.capture(this.text.reasonWon);
  }

  constructor(
    text: Pick<ScreenText, 'save' | 'menu' | 'death'>,
    { backend = 'auto', savingEnabled = true }: { backend?: SaveBackendPreference; savingEnabled?: boolean } = {},
    {
      bundledMods = [],
      browserMods = [],
    }: {
      /** In load order, folder packs and single-file mods together. */
      bundledMods?: readonly AdmittedBundledMod[];
      browserMods?: readonly ActiveBrowserMod[];
    } = {},
  ) {
    this.text = text.save;
    this.goLabels = text.menu;
    this.newCharacterLabel = text.death.newCharacter;
    this.newWorldGoLabel = text.save.newWorld;
    this.statusText = text.save.checkingSaves;
    this.savingEnabled = savingEnabled;
    this.environmentProblem = savingEnabled ? saveEnvironmentProblem(text.save) : text.save.debugRun;
    if (!this.environmentProblem) {
      this.identity = currentSaveVersionIdentity(bundledMods, browserMods);
    }
    // A debug run without saves still exports metrics that name its world and character.
    const canMintIds = !this.environmentProblem || this.environmentProblem === text.save.debugRun;
    if (canMintIds && typeof globalThis.crypto?.randomUUID === 'function') {
      this.worldId = globalThis.crypto.randomUUID();
      this.worldKey = this.worldId;
      this.characterId = globalThis.crypto.randomUUID();
    }
    this.storage = new SaveStorage({ backend });
    $('continue').addEventListener('click', (event) => {
      this.continueWorld(event).catch((error: unknown) => this.reportFailure(this.text.continueUnavailable, error));
    });
    $('overlay').addEventListener(
      'click',
      (event) => {
        const target = event.target instanceof Element ? event.target : undefined;
        if (target?.closest('#go') || (target === $('overlay') && !this.restored)) {
          this.newWorld(event);
        }
      },
      { capture: true },
    );
    $('save-persist')?.addEventListener('click', () =>
      this.requestPersistence().catch((error: unknown) => this.reportFailure(this.text.storageRequestFailed, error)),
    );
    $('save-export')?.addEventListener('click', () =>
      this.exportCurrentRecords().catch((error: unknown) => this.reportFailure(this.text.exportFailed, error)),
    );
    $('save-replace-confirm').addEventListener('click', (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!$('save-confirmation').hidden) {
        this.confirmNewWorld();
      }
    });
    $('save-retry').addEventListener('click', () => this.retrySave());
    $('save-reload').addEventListener('click', reloadPage);
    $('save-rescan').addEventListener('click', reloadPage);
    $('save-export-current').addEventListener('click', () =>
      this.exportCurrentSnapshot().catch((error: unknown) => this.reportFailure(this.text.exportFailed, error)),
    );
    $('save-replace-cancel').addEventListener('click', () => {
      $('save-confirmation').hidden = true;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && !this.pageIsLeaving) {
        this.capture(this.text.reasonHidden);
      }
    });
    globalThis.addEventListener('pagehide', (event) => {
      this.pageIsLeaving = true;
      if (!event.persisted) {
        this.capture(this.text.reasonClosed);
      }
    });
    globalThis.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        this.pageIsLeaving = false;
      }
    });
  }

  /** Discovers worlds without rewriting their records. */
  async prepare(): Promise<SaveWorldIdentity | undefined> {
    if (this.environmentProblem) {
      this.storageUnavailable = true;
      this.statusText = this.environmentProblem;
      this.ready = true;
      this.render();
      return undefined;
    }
    try {
      await this.discoverSaves();
    } catch (error) {
      this.storageUnavailable = true;
      this.failure = fillText(this.text.storageUnavailable, { error: errorMessage(error) });
      this.statusText = this.failure;
    }
    this.render();
    return this.resolveContinueRequest();
  }

  private async discoverSaves(): Promise<void> {
    this.statusText = this.text.checkingCompatibility;
    this.render();
    this.identityValue = await this.identity!;

    this.statusText = this.text.checkingStorage;
    this.render();
    this.storageStatus = await this.storage.status();
    this.statusText = this.text.scanning;
    this.render();
    this.preservedAddresses = await this.storage.listPreserved();
    const addresses = (await this.storage.listNamespaces()).filter((address) => SAVE_WORLD_ID.test(address));
    this.worlds = [];
    for (const address of addresses) {
      // biome-ignore lint/performance/noAwaitInLoops: bound payload memory independently of the number of saved worlds.
      this.worlds.push(await this.inspectWorld(address));
    }
    this.worlds.sort((a, b) => {
      const recency = (b.record?.ordinal ?? 0) - (a.record?.ordinal ?? 0);
      if (recency || a.worldKey === b.worldKey) {
        return recency;
      }
      return a.worldKey < b.worldKey ? -1 : 1;
    });
    for (const world of this.worlds) {
      if (world.record?.retirement) {
        // biome-ignore lint/performance/noAwaitInLoops: cleanup can remove a later discovery entry.
        const result = await this.storage.retire(world.worldKey);
        if (result === 'deleted') {
          this.clearDeadWorldMarker(world.record.retirement.worldId);
          this.worlds = this.worlds.filter((entry) => entry.worldKey !== world.record!.retirement!.worldId);
        } else if (result === 'conflict') {
          this.failure = this.text.retirementConflict;
        }
      }
    }
    let requested: { worldId: string; generation: number } | undefined;
    const handoff = sessionStorage.getItem(CONTINUE_KEY);
    try {
      if (handoff !== null) {
        requested = JSON.parse(handoff) as typeof requested;
      }
    } catch {
      sessionStorage.removeItem(CONTINUE_KEY);
    }
    const selected = this.worlds.find(
      (world) =>
        requested?.worldId === world.worldKey &&
        requested.generation === world.record?.generation &&
        world.options &&
        !world.failure,
    );
    this.requestedContinue = selected !== undefined;
    if (handoff !== null && !selected) {
      sessionStorage.removeItem(CONTINUE_KEY);
      this.failure = this.text.continueUnavailable;
    }
    this.selectDiscovered(selected ?? this.worlds.find((world) => world.options && !world.failure) ?? this.worlds[0]);
  }

  private resolveContinueRequest(): SaveWorldIdentity | undefined {
    if (!this.requestedContinue) {
      return undefined;
    }
    if (this.candidate && this.restoreWorldOptions && !this.protectedCurrent) {
      return this.restoreWorldOptions;
    }
    sessionStorage.removeItem(CONTINUE_KEY);
    this.requestedContinue = false;
    this.failure = this.text.continueUnavailable;
    this.render();
    return undefined;
  }

  private async inspectWorld(worldKey: string): Promise<DiscoveredWorld> {
    try {
      const record = await this.storage.load(worldKey);
      if (!record) {
        return { worldKey, dead: false, failure: '', status: this.text.noSavedWorld };
      }
      const { payload: _payload, ...metadata } = record;
      let decoded: Awaited<ReturnType<typeof decodeSave>>;
      try {
        decoded = await decodeSave(record.payload, {
          version: this.identityValue!.components,
          addressedWorld: worldKey,
          contentLookup: () => true,
        });
        if (decoded.generation !== record.generation) {
          throw new Error('Save envelope generation does not match its slot');
        }
      } catch (error) {
        const saved = await readSaveVersionMetadata(record.payload).catch(() => null);
        const presentation = await this.refusedWorldPresentation(record.payload, worldKey, saved?.components);
        let status = this.text.olderRefused;
        if (saved?.components?.contentPacks) {
          status += ` · ${contentPackDifferences(
            saved.components.contentPacks,
            this.identityValue!.components.contentPacks,
          )
            .map((difference) =>
              saveVersionDifferenceText(
                'id' in difference && difference.id.startsWith('browser.')
                  ? { ...difference, id: difference.id.slice('browser.'.length) }
                  : difference,
              ),
            )
            .join('; ')}`;
        }
        return {
          worldKey,
          record: metadata,
          ...presentation,
          version: versionLabel(saved, this.text),
          dead: false,
          failure: errorMessage(error),
          status,
        };
      }
      const dead = decoded.snapshot.character.simulation.dead !== undefined;
      const fenced = this.snapshotFenced(decoded.snapshot, worldKey);
      const refusal = sessionStorage.getItem(`${RESTORE_REFUSAL_KEY}:${worldKey}:${record.generation}`) ?? '';
      return {
        worldKey,
        record: metadata,
        dead: dead || fenced,
        ...this.worldPresentation(decoded),
        version: versionLabel(decoded.versionIdentity, this.text),
        failure: refusal,
        ...(fenced || refusal ? {} : { options: decoded.worldOptions }),
        status: dead || fenced ? this.text.survivorDied : refusal || this.text.available,
      };
    } catch (error) {
      if (!(error instanceof SaveCorruptionError)) {
        throw error;
      }
      return {
        worldKey,
        dead: false,
        failure: errorMessage(error),
        status: fillText(this.text.corrupt, { error: errorMessage(error) }),
      };
    }
  }

  private refusedWorldPresentation(
    payload: Uint8Array,
    worldKey: string,
    version: SaveVersionIdentity['components'] | undefined,
  ): Promise<Pick<DiscoveredWorld, 'name' | 'facts'>> {
    if (!version) {
      return Promise.resolve({});
    }
    // Display metadata never grants admission under the running identity.
    return decodeSave(payload, { version, addressedWorld: worldKey, contentLookup: () => true })
      .then((display) => this.worldPresentation(display))
      .catch(() => ({}));
  }

  private worldPresentation(decoded: Awaited<ReturnType<typeof decodeSave>>): Pick<DiscoveredWorld, 'name' | 'facts'> {
    const saved = new Date(decoded.savedAtRealMs);
    return {
      name: decoded.snapshot.world.name ?? '',
      facts: fillText(this.text.worldFacts, {
        day: countText(dayOf(calendarAt(decoded.worldOptions.clock, decoded.snapshot.character.simulation.time))),
        savedRealTimeOfDay: savedTimeText(saved.getHours(), saved.getMinutes()),
      }),
    };
  }

  private selectDiscovered(world: DiscoveredWorld | undefined): void {
    this.restored = undefined;
    this.currentRecord = world?.record;
    this.candidate = world?.options ? world.record : undefined;
    this.restoreWorldOptions = world?.options;
    this.protectedCurrent = Boolean(world?.failure);
    this.problemUnseen ||= this.protectedCurrent;
    this.corruptRecords = Boolean(world && (!world.record || world.record.corruptSlots.length > 0));
    this.deadRecord = world?.dead ?? false;
    this.worldKey = world?.worldKey ?? this.worldId;
    this.savedGeneration = world?.record?.generation ?? 0;
    this.statusText = world?.status ?? this.text.noSavedWorld;
  }

  private async selectWorld(world: DiscoveredWorld): Promise<void> {
    this.failure = '';
    this.requestedContinue = false;
    this.selectDiscovered(world);
    if (this.registry) {
      await this.validateContent(this.registry);
    }
    this.render();
  }

  private worldChoiceLabel(world = this.worlds.find((entry) => entry.worldKey === this.worldKey)): string {
    return world?.name?.trim() || world?.facts || this.text.savedWorld;
  }

  private deadWorldStorageKey(worldKey = this.worldKey): string {
    return `${DEAD_WORLD_KEY}:${worldKey}`;
  }

  private snapshotFenced(snapshot: Readonly<SaveSnapshot>, worldKey = this.worldKey): boolean {
    if (snapshot.character.simulation.dead !== undefined) {
      return false;
    }
    try {
      return globalThis.localStorage.getItem(`${this.deadWorldStorageKey(worldKey)}:${snapshot.character.id}`) !== null;
    } catch {
      return false;
    }
  }

  private clearDeadWorldMarker(worldKey: string): void {
    try {
      const prefix = `${this.deadWorldStorageKey(worldKey)}:`;
      const keys = Object.keys(globalThis.localStorage).filter((key) => key.startsWith(prefix));
      for (const key of keys) {
        globalThis.localStorage.removeItem(key);
      }
    } catch {
      // Save discovery must remain available when browser preferences are blocked.
    }
  }

  private storageSummary(): string {
    if (!this.storageStatus) {
      return '';
    }
    if (this.storageStatus.persistent === true) {
      return fillText(this.text.persistentStorage, {
        backend: this.storageStatus.backend,
        bytes: countText(this.storageStatus.quota.availableBytes ?? 0),
      });
    }
    return fillText(this.text.bestEffortStorage, { backend: this.storageStatus.backend });
  }

  /** Runs full content-reference validation after the running registry has been built. */
  async validateContent(registry: Registry): Promise<Readonly<SaveSnapshot> | undefined> {
    this.registry = registry;
    const { candidate, worldKey } = this;
    if (!candidate || this.protectedCurrent) {
      this.ready = true;
      this.render();
      return undefined;
    }
    const stillSelected = () => this.candidate === candidate && this.worldKey === worldKey;
    this.ready = false;
    this.restored = undefined;
    this.render();
    try {
      const latest = await this.storage.load(worldKey);
      if (!stillSelected()) {
        return undefined;
      }
      if (latest?.generation !== candidate.generation) {
        throw new SaveStorageError('stale', this.text.continueUnavailable);
      }
      const decoded = await decodeSave(latest.payload, {
        addressedWorld: worldKey,
        version: this.identityValue!.components,
        contentLookup: (...query) => contentLookup(registry, ...query),
      });
      if (!stillSelected()) {
        return undefined;
      }
      if (this.snapshotFenced(decoded.snapshot, worldKey)) {
        throw new SaveStorageError('stale', this.text.continueUnavailable);
      }
      this.restored = decoded.snapshot;
      this.acknowledgedWin = Boolean(
        decoded.snapshot.character.scenarioRun &&
          decoded.snapshot.character.scenarioRun.completedAtGameTimestamp !== null,
      );
      if (candidate.corruptSlots.length > 0) {
        this.statusText = fillText(this.text.validCorruptSlots, { slots: candidate.corruptSlots.join(', ') });
      }
      if (this.requestedContinue) {
        sessionStorage.removeItem(CONTINUE_KEY);
        this.entered = true;
        this.lastSaveCompletedAtRealTimestamp = realTimestamp(performance.now() / 1000);
        this.worldId = decoded.snapshot.world.id;
        this.worldName = decoded.snapshot.world.name ?? '';
        this.characterId = decoded.snapshot.character.id;
        this.statusText = this.text.continued;
      }
    } catch (error) {
      if (!stillSelected()) {
        return undefined;
      }
      this.protectedCurrent = true;
      this.failure = fillText(this.text.incompatible, { error: errorMessage(error) });
      this.statusText = this.failure;
      if (this.requestedContinue) {
        sessionStorage.removeItem(CONTINUE_KEY);
        this.requestedContinue = false;
      }
    }
    this.ready = true;
    this.render();
    return this.restored;
  }

  get isRestored(): boolean {
    return this.requestedContinue && this.restored !== undefined;
  }

  get isEntered(): boolean {
    return this.entered;
  }

  get canSaveCurrentGame(): boolean {
    return this.entered && !this.playHalted && !this.savesStopped && !this.storageUnavailable && Boolean(this.worldKey);
  }

  get savesEnabled(): boolean {
    return this.savingEnabled;
  }

  get lastCompletedSaveRealTimestamp(): RealTimestamp | undefined {
    return this.lastSaveCompletedAtRealTimestamp;
  }

  setNewWorldLauncher(launcher: (creation: HandedCharacter) => Promise<{ enter: () => void }>): void {
    this.newWorldLauncher = launcher;
    this.render();
  }

  /** The controller owns title labels so storage warnings cannot be overwritten. */
  setGoLabel(label: string): void {
    if (!this.entered && this.newWorldLauncher) {
      this.renderGoLabel();
      return;
    }
    render(html`${label}`, $('go'));
  }

  setNewWorldGoLabel(label: string): void {
    this.newWorldGoLabel = label;
    this.renderGoLabel();
  }

  private renderGoLabel(): void {
    const label = this.newWorldLabel();
    render(html`${label}`, $('go'));
    render(html`${label}`, $('title-prompt'));
  }

  private newWorldLabel(): string {
    if (this.restored) {
      return this.text.replaceSaved;
    }
    return this.titleNewWorldLabel === this.text.newWorld ? this.newWorldGoLabel : this.titleNewWorldLabel;
  }

  /** Protects a decoded save when generating the restored world fails, so autosave cannot overwrite it. */
  refuseRestore(error: unknown): boolean {
    if (!(this.isRestored && this.worldKey)) {
      return false;
    }
    const refusal = fillText(this.text.unreadable, { error: errorMessage(error) });
    this.protectedCurrent = true;
    this.entered = false;
    this.requestedContinue = false;
    this.candidate = undefined;
    this.restored = undefined;
    this.failure = refusal;
    this.statusText = refusal;
    sessionStorage.removeItem(CONTINUE_KEY);
    sessionStorage.setItem(`${RESTORE_REFUSAL_KEY}:${this.worldKey}:${this.currentRecord!.generation}`, refusal);
    try {
      this.render();
    } catch {
      // The refusal marker is durable; reload must recover even if title presentation fails.
    } finally {
      reloadPage();
    }
    return true;
  }

  get titleNewWorldLabel(): string {
    if (this.protectedCurrent) {
      return this.text.startFresh;
    }
    return this.storageUnavailable ? this.text.playWithoutSaving : this.text.newWorld;
  }

  bindSession(
    snapshot: () => Readonly<SaveSnapshot>,
    simTime: () => number,
    worldOptions: SaveWorldOptions,
    options: { checkpointSimSeconds: number; recordSnapshotDuration?: (durationMs: number) => void },
  ): { worldId: string; characterId: string } {
    this.snapshot = () => {
      const captured = snapshot();
      return { ...captured, world: { ...captured.world, name: this.worldName } };
    };
    this.simTime = simTime;
    this.worldOptions = worldOptions;
    this.recordSnapshotDuration = options.recordSnapshotDuration;
    this.checkpoints = new CheckpointSchedule(options.checkpointSimSeconds, simTime());
    return { worldId: this.worldId, characterId: this.characterId };
  }

  /** Stops this session from capturing or retrying saves after an unrecoverable play error. */
  halt(): void {
    this.playHalted = true;
    this.queued = undefined;
    this.deathCheckpoints.length = 0;
  }

  /** Move the next checkpoint to the first interval after an explicit forward debug-time seek. */
  rearmAutosaveAfterTimeSeek(): void {
    const time = this.simTime?.();
    if (time !== undefined) {
      this.checkpoints?.rearm(time);
    }
  }

  /** Called after each simulation frame, paused or not. */
  afterFrame(): void {
    const time = this.simTime?.();
    if (time !== undefined && this.checkpoints?.due(time)) {
      this.capture(this.text.reasonPeriodic);
    }
  }

  /** Called synchronously before beginning a sleep action. */
  beforeSleep(): void {
    this.capture(this.text.reasonSleep);
  }

  private capture(reason: string, deathCheckpoint = false): void {
    for (const observer of this.captureObservers) {
      observer(reason);
    }
    if (
      this.playHalted ||
      this.savesStopped ||
      !(this.snapshot && this.worldKey && this.entered) ||
      this.protectedCurrent ||
      this.storageUnavailable
    ) {
      return;
    }
    const startedAt = performance.now();
    const snapshot = this.snapshot();
    this.recordSnapshotDuration?.(performance.now() - startedAt);
    if (deathCheckpoint) {
      this.deathCheckpoints.push({ snapshot, reason });
    } else {
      this.queued = { snapshot, reason };
    }
    if (!this.writing) {
      this.startFlush();
    }
  }

  private startFlush(): void {
    this.flush().catch((error: unknown) => {
      // A throw past the save's own handler (presentation) must not leave `writing` set and block every later save.
      this.writing = false;
      this.reportFailure(this.text.saveFailed, error);
    });
  }

  /** Puts a failure no handler owned in the status line, the way a failed save is shown. */
  private reportFailure(what: string, error: unknown): void {
    this.failure = fillText(this.text.failure, { what, error: errorMessage(error) });
    this.statusText = this.failure;
    try {
      this.render();
    } catch {
      // The failure text is kept for the next render; presentation is what just failed.
    }
  }

  private async flush(): Promise<void> {
    if (this.playHalted || this.savesStopped) {
      this.queued = undefined;
      this.deathCheckpoints.length = 0;
      this.writing = false;
      return;
    }
    const checkpoint = this.deathCheckpoints.shift();
    const task = checkpoint ?? this.queued;
    if (!task) {
      this.writing = false;
      return;
    }
    this.writing = true;
    if (!checkpoint) {
      this.queued = undefined;
    }
    const superseded = new Error('Snapshot belongs to a superseded character');
    const assertCurrent = () => {
      if (checkpoint) {
        return;
      }
      if (task.snapshot.character.id !== this.characterId) {
        throw superseded;
      }
      // The in-page fence must not depend on the marker, which browser preferences can block.
      if (this.deadRecord && task.snapshot.character.simulation.dead === undefined) {
        throw superseded;
      }
      if (this.snapshotFenced(task.snapshot)) {
        throw new SaveStorageError('stale', this.text.survivorDied);
      }
    };
    try {
      const result = await this.storage.save(
        this.worldKey,
        async (generation) => {
          assertCurrent();
          const payload = await this.storage.encodeSnapshot(task.snapshot, generation, {
            worldOptions: this.worldOptions!,
            version: this.identityValue!.components,
            buildRevision: this.identityValue!.buildRevision,
          });
          assertCurrent();
          return payload;
        },
        this.writeOptions(),
      );
      this.savedGeneration = result.generation;
      const retirementConflict = await this.finishRetirement();
      if (
        task.snapshot.world.id === this.worldId &&
        task.snapshot.character.id === this.characterId &&
        task.snapshot.character.scenarioRun &&
        task.snapshot.character.scenarioRun.completedAtGameTimestamp !== null
      ) {
        this.acknowledgedWin = true;
      }
      this.lastSaveCompletedAtRealTimestamp = realTimestamp(performance.now() / 1000);
      this.statusText = [
        fillText(this.text.saved, { generation: countText(result.generation), reason: task.reason }),
        retirementConflict ? this.text.retirementConflict : '',
      ]
        .filter(Boolean)
        .join('\n');
      this.failure = '';
    } catch (error) {
      if (error !== superseded) {
        this.handleWriteFailure(error, task.reason);
      }
    }
    this.writing = false;
    this.render();
    if (this.queued || this.deathCheckpoints.length > 0) {
      this.startFlush();
    }
  }

  private async finishRetirement(): Promise<boolean> {
    if (!this.retirement) {
      return false;
    }
    const cleanup = await this.storage.retire(this.worldKey);
    if (cleanup === 'deleted') {
      this.clearDeadWorldMarker(this.retirement.worldId);
    }
    if (cleanup === 'deleted' || cleanup === 'conflict') {
      this.retirement = undefined;
    }
    return cleanup === 'conflict';
  }

  private writeOptions(): SaveWriteOptions {
    return {
      expectedGeneration: this.savedGeneration || null,
      ...(this.retirement ? { retirement: this.retirement } : {}),
    };
  }

  private handleWriteFailure(error: unknown, reason: string): void {
    if (
      error instanceof SaveStorageError &&
      (error.kind === 'stale' || error.kind === 'unacknowledged' || error.kind === 'backend-changed')
    ) {
      this.savesStopped = true;
      this.queued = undefined;
      const stoppedText = {
        stale: this.text.staleSession,
        unacknowledged: this.text.unacknowledgedSave,
        'backend-changed': this.text.backendChanged,
      };
      this.failure = stoppedText[error.kind];
    } else {
      this.failure = fillText(this.text.saveFailedFor, { reason, error: errorMessage(error) });
    }
    this.statusText = this.failure;
  }

  private newWorld(event: Event): void {
    if (this.entered) {
      return;
    }
    if (!(this.ready && this.newWorldLauncher)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (this.protectedCurrent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.startFresh().catch((error: unknown) => this.failNewWorld(error));
      return;
    }
    if (this.currentRecord && (!this.deadRecord || this.restored)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      $('save-confirmation').hidden = false;
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.confirmNewWorld();
  }

  /** An unusable world's records remain evidence; fresh play owns a different address. */
  private async startFresh(): Promise<void> {
    if (this.startingFresh) {
      return;
    }
    this.startingFresh = true;
    try {
      if (($('save-fresh-download') as HTMLInputElement).checked) {
        try {
          await this.downloadRawRecords();
        } catch (error) {
          this.statusText = fillText(this.text.recordsExportFailed, { error: errorMessage(error) });
          this.render();
          return;
        }
      }
      this.protectedCurrent = false;
      this.deadRecord = false;
      this.candidate = undefined;
      this.restoreWorldOptions = undefined;
      this.restored = undefined;
      this.failure = '';
      await this.launchNewWorld();
    } finally {
      this.startingFresh = false;
    }
  }

  private confirmNewWorld(): void {
    this.launchNewWorld().catch((error: unknown) => this.failNewWorld(error));
  }

  private failNewWorld(error: unknown): void {
    this.ready = false;
    this.entered = false;
    this.newWorldLauncher = undefined;
    this.snapshot = undefined;
    this.simTime = undefined;
    this.worldOptions = undefined;
    this.failure = fillText(this.text.couldNotStart, { error: errorMessage(error) });
    this.statusText = this.failure;
    this.render();
  }

  /** Starts a fresh session after the title's replacement decision. @internal */
  async launchNewWorld(name = ($('world-name') as HTMLInputElement).value): Promise<void> {
    if (this.entered || !this.ready || !this.newWorldLauncher || this.protectedCurrent) {
      return;
    }
    const handedness = ($('dominant-hand') as HTMLSelectElement).value;
    if (handedness !== 'right' && handedness !== 'left') {
      this.statusText = this.text.chooseHand;
      this.render();
      return;
    }
    const trimmed = name.trim();
    if (trimmed) {
      if (!this.registry) {
        throw new Error('World naming requires loaded interface content');
      }
      this.worldName = Array.from(trimmed)
        .slice(0, claimed(this.registry.ui, 'interface')!.worldNameMaxLength)
        .join('')
        .trim();
    } else {
      this.worldName = '';
    }
    const creation: HandedCharacter = Object.freeze({ handedness });
    this.ready = false;
    this.render();
    if (this.currentRecord && (this.deadRecord || this.restored)) {
      this.retirement = { worldId: this.worldKey, generation: this.currentRecord.generation };
    }
    this.worldKey = this.worldId;
    this.savedGeneration = 0;
    this.currentRecord = undefined;
    this.candidate = undefined;
    this.restoreWorldOptions = undefined;
    this.restored = undefined;
    const entry = await this.newWorldLauncher(creation);
    this.ready = true;
    this.deadRecord = false;
    this.acknowledgedWin = false;
    this.entered = true;
    $('save-confirmation').hidden = true;
    $('continue').hidden = true;
    this.statusText = this.storageUnavailable
      ? fillText(this.text.newWorldReadyUnsaved, {
          problem: this.environmentProblem ?? this.text.storageUnavailableFallback,
        })
      : this.text.newWorldReady;
    this.render();
    entry.enter();
  }

  enterCharacter(characterId: string): void {
    this.characterId = characterId;
    this.deadRecord = false;
    this.acknowledgedWin = false;
    this.checkpointNow();
  }

  /** Durably marks this survivor dead before queuing the final snapshot. */
  finishDeath(): void {
    this.deadRecord = true;
    if (this.worldKey && this.characterId) {
      try {
        globalThis.localStorage.setItem(`${this.deadWorldStorageKey()}:${this.characterId}`, this.characterId);
      } catch {
        // The final checkpoint below still records death when local storage is unavailable.
      }
    }
    this.capture(this.text.reasonDeath, true);
    this.render();
  }

  private async continueWorld(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!(this.ready && this.restored) || this.protectedCurrent || this.storageUnavailable) {
      return;
    }
    const { worldKey, currentRecord, restored } = this;
    const latest = await this.storage.load(worldKey);
    if (this.worldKey !== worldKey || this.currentRecord !== currentRecord || this.restored !== restored) {
      return;
    }
    if (latest?.generation !== currentRecord?.generation || this.snapshotFenced(restored, worldKey)) {
      sessionStorage.removeItem(CONTINUE_KEY);
      this.failure = this.text.continueUnavailable;
      this.restored = undefined;
      this.render();
      return;
    }
    sessionStorage.setItem(CONTINUE_KEY, JSON.stringify({ worldId: worldKey, generation: currentRecord!.generation }));
    reloadPage();
  }

  private retrySave(): void {
    if (
      this.playHalted ||
      this.savesStopped ||
      !(this.entered && this.snapshot) ||
      this.protectedCurrent ||
      this.storageUnavailable
    ) {
      return;
    }
    this.queued = { snapshot: this.snapshot(), reason: this.text.reasonRetry };
    this.failure = '';
    if (!this.writing) {
      this.startFlush();
    }
    this.render();
  }

  /** Encodes the live snapshot in the save worker and downloads it without attempting a backend write. */
  private async exportCurrentSnapshot(): Promise<void> {
    try {
      if (!(this.snapshot && this.identityValue && this.worldOptions)) {
        throw new Error(this.text.noSnapshot);
      }
      const payload = await this.storage.encodeSnapshot(
        this.snapshot(),
        Math.max(this.currentRecord?.generation ?? 0, this.savedGeneration) + 1,
        {
          worldOptions: this.worldOptions,
          version: this.identityValue.components,
          buildRevision: this.identityValue.buildRevision,
        },
      );
      const url = URL.createObjectURL(
        new Blob([payload.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' }),
      );
      const link = $('save-download') as HTMLAnchorElement;
      link.href = url;
      link.download = `skelly-current-${this.worldKey}.bin`;
      link.click();
      URL.revokeObjectURL(url);
      this.resultText = this.text.snapshotExported;
    } catch (error) {
      this.resultText = fillText(this.text.snapshotExportFailed, { error: errorMessage(error) });
    }
    this.render();
  }

  private async requestPersistence(): Promise<void> {
    if (this.requestingPersistence || !this.savingEnabled) {
      return;
    }
    this.requestingPersistence = true;
    this.render();
    try {
      const persistent = await this.storage.requestPersistence();
      this.storageStatus = await this.storage.status();
      if (persistent === true) {
        this.resultText = this.text.persistGranted;
      } else if (persistent === false) {
        this.resultText = this.text.persistRefused;
      } else {
        this.resultText = this.text.persistUnsupported;
      }
    } catch (error) {
      this.resultText = fillText(this.text.persistFailed, { error: errorMessage(error) });
    } finally {
      this.requestingPersistence = false;
      this.render();
    }
  }

  private async downloadRawRecords(address = this.worldKey, preserved = false): Promise<void> {
    if (!preserved && this.currentRecord) {
      const latest = await this.storage.load(this.worldKey);
      if (latest?.generation !== this.currentRecord.generation) {
        throw new SaveStorageError('stale', this.text.continueUnavailable);
      }
    }
    const slots = preserved ? await this.storage.readPreserved(address) : await this.storage.readRawSlots(address);
    for (const slot of ['a', 'b'] as const) {
      const bytes = slots[slot];
      if (!bytes) {
        continue;
      }
      const url = URL.createObjectURL(
        new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' }),
      );
      const link = $('save-download') as HTMLAnchorElement;
      link.href = url;
      link.download = `skelly-${address}-${slot}.bin`;
      link.click();
      URL.revokeObjectURL(url);
    }
  }

  private async exportCurrentRecords(): Promise<void> {
    try {
      await this.downloadRawRecords();
      this.resultText = this.text.recordsExported;
    } catch (error) {
      this.resultText = fillText(this.text.recordsExportFailed, { error: errorMessage(error) });
    }
    this.render();
  }

  private menuAction(): 'title' | 'continue' | 'new-world' | 'error' {
    if (this.entered) {
      return this.failure ? 'error' : 'new-world';
    }
    return this.requestedContinue ? 'continue' : 'title';
  }

  private get showSavedChoice(): boolean {
    return !(this.entered || this.requestedContinue) && this.restored !== undefined;
  }

  private get showRefusedSave(): boolean {
    return !this.entered && this.protectedCurrent;
  }

  private get canOfferPersistence(): boolean {
    return this.savingEnabled && this.storage.canRequestPersistence && this.storageStatus?.persistent !== true;
  }

  private get showRescan(): boolean {
    return this.savesStopped || !(this.entered || !this.storageUnavailable || Boolean(this.environmentProblem));
  }

  private render(): void {
    const status = $('save-status');
    const button = $('continue') as HTMLButtonElement;
    if (!this.entered) {
      this.renderGoLabel();
    }
    const controls = computeMenuState({
      started: false,
      mainMenuOpen: true,
      inventoryOpen: false,
      debugMenuOpen: false,
      pointerLocked: false,
      dead: false,
      goLabels: this.goLabels,
      saveMenu: {
        action: this.menuAction(),
        hasCompatibleSave: this.restored !== undefined,
        hasSavedData: Boolean(this.currentRecord),
        storageError: this.storageUnavailable || (Boolean(this.failure) && this.restored === undefined),
      },
    }).saveMenu!;
    // A refusal is both the status and the failure, so show each distinct line once.
    const lines = new Set([this.statusText, this.failure].filter(Boolean));
    this.renderWorlds();
    render(html`${[...lines].join('\n')}`, status);
    this.renderResult();
    this.renderStorageFacts();
    // Title and pause reuse the same card, so this copy has one rendering site.
    render(factDetail(this.text.storageLabel, this.text.storageFact), $('save-note'));
    const savedChoice = this.showSavedChoice;
    $('overlay').classList.toggle('saved-choice', savedChoice);
    $('title-choice-heading').hidden = !savedChoice;
    $('new-character-options').hidden = this.entered || this.requestedContinue;
    render(html`${this.text.newWorld}`, $('new-world-legend'));
    render(html`${this.text.worldName}`, $('world-name-label'));
    $('go').setAttribute('aria-disabled', String(!(this.entered || (this.ready && this.newWorldLauncher))));
    render(html`${this.deadRecord ? this.newCharacterLabel : this.goLabels.continue}`, button);
    button.disabled = !(this.ready && controls.continueEnabled);
    button.hidden = !(controls.showTitleControls && this.restored) || this.entered;
    $('save-rescan').hidden = !this.showRescan;
    $('save-retry').hidden = this.savesStopped;
    $('save-reload').hidden = !this.savesStopped;
    render(html`${this.text.reloadSession}`, $('save-reload'));
    const persist = $('save-persist');
    if (persist) {
      persist.hidden = !this.canOfferPersistence;
      (persist as HTMLButtonElement).disabled = this.requestingPersistence;
    }
    const exportButton = $('save-export');
    if (exportButton) {
      exportButton.hidden = !(this.protectedCurrent || this.corruptRecords);
    }
    const refusedSave = this.showRefusedSave;
    this.renderTitlePrompt(refusedSave);
    const refusalHint = $('save-refusal-hint');
    refusalHint.hidden = !refusedSave;
    render(
      refusedSave ? html`<p>${fillText(this.text.refusedHint, { hint: this.refusalHintText() })}</p>` : '',
      refusalHint,
    );
    $('save-fresh').hidden = !refusedSave;
    render(
      html`<span class="fact-detail"
        ><input id="save-fresh-download" type="checkbox" checked aria-describedby="save-fresh-download-detail" />
        <label for="save-fresh-download">${this.text.downloadOldSave}</label
        ><span id="save-fresh-download-detail" class="fact-detail-copy" role="tooltip"
          >${this.text.downloadOldSaveNote}</span
        ></span
      >`,
      $('save-fresh'),
    );
    $('save-recovery').hidden = !(this.entered && this.failure);
    render(html`${this.failure}`, $('save-recovery-message'));
    // An unusable save is the first decision the player must make, so its controls lead the title.
    $('overlay').classList.toggle('save-refused', refusedSave);
    this.announceTitleProblem();
  }

  /** Marks a problem on the save state. A refusal or a failed Continue can also arrive while a page covers it. */
  private announceTitleProblem(): void {
    $('save-status').classList.toggle('save-problem', Boolean(this.failure) || this.showRefusedSave);
    const isNew = this.problemUnseen;
    this.problemUnseen = false;
    // In play, a failed save has its own box over every page.
    if (isNew && !this.entered) {
      $('overlay').dispatchEvent(new Event(MENU_PROBLEM_EVENT));
    }
  }

  /** Where saves stand now, apart from the last save and the last request's result. */
  private renderStorageFacts(): void {
    const state = document.getElementById('save-storage-state');
    if (state) {
      render(html`${this.storageSummary()}`, state);
      state.dataset.persistent = String(this.storageStatus?.persistent ?? '');
    }
    const warning = document.getElementById('save-eviction-warning');
    if (warning) {
      warning.hidden = !this.storageStatus || this.storageUnavailable || this.storageStatus.persistent === true;
      render(html`${this.text.evictionWarning}`, warning);
    }
    const selected = this.worlds.find((world) => world.worldKey === this.worldKey);
    const version = document.getElementById('save-version');
    if (version) {
      version.hidden = !selected?.version;
      render(
        html`${selected?.version ? fillText(this.text.storageVersion, { version: selected.version }) : ''}`,
        version,
      );
    }
    // A lone world has no choice button to carry its name.
    const name = document.getElementById('save-world-name');
    if (name) {
      const alone = this.worlds.length === 1 && this.preservedAddresses.length === 0;
      const lone = alone ? (this.worlds[0]!.name?.trim() ?? '') : '';
      name.hidden = this.entered || this.requestedContinue || lone === '';
      render(html`${lone}`, name);
    }
  }

  private renderResult(): void {
    const result = document.getElementById('save-result');
    if (result) {
      render(html`${this.resultText}`, result);
    }
  }

  private renderWorlds(): void {
    const list = document.getElementById('save-worlds');
    if (list) {
      list.hidden =
        this.entered || this.requestedContinue || (this.worlds.length === 0 && this.preservedAddresses.length === 0);
      render(
        html`${this.worlds.map(
          (world) => html`<div data-world-id=${world.worldKey}>
        <button type="button" class="save-world-choice" aria-pressed=${world.worldKey === this.worldKey ? 'true' : 'false'}
          @click=${() => this.selectWorld(world).catch((error: unknown) => this.reportFailure(this.text.continueUnavailable, error))}
        >${this.worldChoiceLabel(world)}</button>
        <div class="save-world-facts">${world.facts ?? ''}</div><span class="save-world-status">${world.status}</span></div>`,
        )}
      ${this.preservedAddresses.map(
        (address) => html`<div data-preserved-address=${address}>
        <span>${fillText(this.text.olderPreserved, { namespace: address.slice(0, 12), version: this.text.unreadableVersion })}</span>
        <button type="button" @click=${() =>
          this.downloadRawRecords(address, true).catch((error: unknown) =>
            this.reportFailure(this.text.recordsExportFailed, error),
          )}
        >${$('save-export').textContent}</button></div>`,
      )}`,
        list,
      );
      if (this.worlds.some((world) => world.worldKey === this.worldKey)) {
        render(html`${fillText(this.text.replaceWorld, { world: this.worldChoiceLabel() })}`, $('save-confirm-title'));
      }
    }
  }

  private refusalHintText(): string {
    return this.failure || this.statusText;
  }

  private renderTitlePrompt(refusedSave: boolean): void {
    $('title-prompt').hidden =
      this.entered || !this.ready || !this.newWorldLauncher || refusedSave || this.showSavedChoice;
  }
}

function $(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing #${id}`);
  }
  return element;
}
