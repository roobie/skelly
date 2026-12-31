// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildRegistry } from '@skelly/engine/content';
import { ScenarioRun } from '@skelly/engine/internal/core/scenarioRun.ts';
import {
  type ActiveBrowserMod,
  currentSaveVersionIdentity,
  decodeSave,
  encodeSave,
  type SaveSnapshot,
  sealSaveSlot,
} from '@skelly/engine/save';
import { Character, calendarAt, realTimestamp, SECONDS_PER_DAY } from '@skelly/engine/sim';
import { countText, fillText, savedTimeText } from '@skelly/engine/text';
import { afterEach, expect, it, vi } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';

const BUNDLED_CONTENT = startupContent();

import {
  commitSavePayload,
  inspectSaveSlots,
  type RawSaveSlots,
  SaveCorruptionError,
  type SaveLoadResult,
  type SaveSlotPair,
} from '@skelly/engine/save';
import { shouldConfirmPageLeave } from '@skelly/presentation/internal/ui/leaveConfirmation.ts';
import { showWin } from '@skelly/presentation/internal/ui/win.ts';
import { contentLookup, mountMenuPages, SaveController } from '@skelly/presentation/ui';
import {
  capture,
  createRuntime,
  fixtureWorldOptions,
  formatWorldOptions,
  registry as saveFixtureRegistry,
} from './snapshotTestSupport.ts';

const { screenText } = saveFixtureRegistry.ui.get(fixtureIds.ui)!;
const FULL_HASH = /[a-f0-9]{64}/;
const BODY_MARKUP = /<body\b[^>]*>([\s\S]*)<\/body>/;
const SCRIPT_MARKUP = /<script\b[^>]*>[\s\S]*?<\/script>/g;
const fixtureSnapshot = {
  ...capture(createRuntime()),
  world: { ...capture(createRuntime()).world, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
};
const worldIds = new Map<string, string>();
const worldAddress = (id: string): string => {
  if (!worldIds.has(id)) {
    worldIds.set(id, webcrypto.randomUUID());
  }
  return worldIds.get(id)!;
};
const records = new WeakMap<SaveController, SaveLoadResult>();
const recordAddress = (record: SaveLoadResult): string => {
  try {
    return JSON.parse(gunzipSync(record.payload).toString('utf8')).payload.world.id;
  } catch {
    return worldAddress('corrupt');
  }
};
const requestContinue = (controller: SaveController) => {
  const record = records.get(controller)!;
  sessionStorage.setItem(
    'skelly.continue-world',
    JSON.stringify({ worldId: recordAddress(record), generation: record.generation }),
  );
};
const markerKey = (namespace: string, characterId = fixtureSnapshot.character.id) =>
  `skelly.dead-world:${namespace}:${characterId}`;
const deathMarker = fixtureSnapshot.character.id;
const originalEnvironment = {
  secureContext: Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext'),
  crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto'),
  indexedDB: Object.getOwnPropertyDescriptor(globalThis, 'indexedDB'),
  storage: Object.getOwnPropertyDescriptor(navigator, 'storage'),
};
const restoreDescriptor = (target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined) => {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    Reflect.deleteProperty(target, key);
  }
};
const enableSaveEnvironment = () => {
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {} });
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { estimate: async () => ({}), persist: async () => false, persisted: async () => false },
  });
};
afterEach(() => {
  restoreDescriptor(globalThis, 'isSecureContext', originalEnvironment.secureContext);
  restoreDescriptor(globalThis, 'crypto', originalEnvironment.crypto);
  restoreDescriptor(globalThis, 'indexedDB', originalEnvironment.indexedDB);
  restoreDescriptor(navigator, 'storage', originalEnvironment.storage);
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});
const snapshotForWorld = (id: string): SaveSnapshot => ({
  ...fixtureSnapshot,
  world: { ...fixtureSnapshot.world, id: worldAddress(id) },
});
const recordOf = async (
  snapshot: SaveSnapshot,
  identity: Awaited<ReturnType<typeof currentSaveVersionIdentity>>,
  generation = 1,
  ordinal = generation,
): Promise<SaveLoadResult> => ({
  ordinal,
  generation,
  slot: 'a',
  payload: await encodeSave(snapshot, {
    generation,
    savedAtRealMs: Date.now(),
    version: identity.components,
    buildRevision: identity.buildRevision,
    worldOptions: fixtureWorldOptions(BUNDLED_CONTENT, snapshot.character.scenarioRun?.scenario ?? 'forest', 0.75),
  }),
  corruptSlots: [],
});
const recordFor = (worldId: string, identity: Awaited<ReturnType<typeof currentSaveVersionIdentity>>) =>
  recordOf(snapshotForWorld(worldId), identity);
const stubLiveRecord = (controller: SaveController, record: SaveLoadResult) => {
  vi.spyOn(controller.storage, 'status').mockResolvedValue({
    backend: 'indexeddb',
    persistent: false,
    quota: { supported: false },
  });
  vi.spyOn(controller.storage, 'listPreserved').mockResolvedValue([]);
  vi.spyOn(controller.storage, 'retire').mockResolvedValue('none');
  records.set(controller, record);
  vi.spyOn(controller.storage, 'listNamespaces').mockResolvedValue(
    record ? [recordAddress(record)] : [worldAddress('corrupt')],
  );
  vi.spyOn(controller.storage, 'load').mockResolvedValue(record);
};

const title = (mods: readonly ActiveBrowserMod[] = [], options: { readonly savingEnabled?: boolean } = {}) => {
  const body = readFileSync('index.html', 'utf8').match(BODY_MARKUP)?.[1];
  if (!body) {
    throw new Error('Title fixture needs the actual body markup');
  }
  document.body.innerHTML = body.replace(SCRIPT_MARKUP, '');
  return new SaveController(screenText, options, { browserMods: mods });
};

const browserMods = [{ id: 'fixture-mod', version: '1', data: { items: [] } }];

const stubWorlds = (controller: SaveController, worlds: readonly SaveLoadResult[]) => {
  stubLiveRecord(controller, worlds[0]!);
  vi.mocked(controller.storage.listNamespaces).mockResolvedValue(worlds.map(recordAddress));
  vi.mocked(controller.storage.load).mockImplementation((address) =>
    Promise.resolve(worlds.find((record) => recordAddress(record) === address)),
  );
};

it('continues a durable death checkpoint but refuses an older alive save behind its death marker', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const runtime = createRuntime();
  const alive = snapshotForWorld('death-admission');
  runtime.sim.hurt(9999, 'death admission fixture');
  const dead = { ...capture(runtime), world: alive.world };
  const marker = dead.character.id;
  localStorage.setItem(markerKey(dead.world.id), marker);
  const controller = title();
  const checkpoint = await recordOf(dead, identity);
  stubLiveRecord(controller, checkpoint);
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.isRestored).toBe(true);
  expect(controller.restored?.character.simulation.dead).toBeDefined();
  expect(controller.observation.characterId).toBe(dead.character.id);
  expect(document.getElementById('continue')!.textContent).toBe(screenText.death.newCharacter);

  const refused = title();
  stubLiveRecord(refused, await recordOf(alive, identity));
  requestContinue(refused);
  await refused.prepare();
  await refused.validateContent(saveFixtureRegistry);
  expect(refused.isRestored).toBe(false);
  expect(refused.restored).toBeUndefined();
  expect(document.getElementById('continue')!.hidden).toBe(true);
});

it('saves successive characters and checkpoints each death without admitting a queued predecessor', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  const first = snapshotForWorld('successive-characters');
  stubLiveRecord(controller, await recordOf(first, identity));
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  let snapshot = first;
  controller.bindSession(
    () => snapshot,
    () => snapshot.character.simulation.time,
    formatWorldOptions,
    { checkpointSimSeconds: 1 },
  );
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let stored: SaveLoadResult | undefined;
  const committed: { readonly character: string; readonly dead: boolean }[] = [];
  vi.spyOn(controller.storage, 'encodeSnapshot').mockImplementation((captured, generation, options) =>
    encodeSave(captured, { ...options, generation }),
  );
  vi.spyOn(controller.storage, 'save').mockImplementation(async (_address, encode, options) => {
    await gate;
    const generation = (options?.expectedGeneration ?? 0) + 1;
    const payload = await encode(generation);
    const decoded = await decodeSave(payload, { version: identity.components, contentLookup: () => true });
    committed.push({
      character: decoded.snapshot.character.id,
      dead: decoded.snapshot.character.simulation.dead !== undefined,
    });
    stored = { generation, ordinal: generation, slot: 'a', payload, corruptSlots: [] };
    return { generation, slot: 'a', backend: 'indexeddb' };
  });
  controller.beforeSleep();
  controller.beforeSleep();
  const deadSnapshot = (id: string) => {
    const runtime = createRuntime();
    runtime.sim.hurt(9999, 'successive death fixture');
    const captured = capture(runtime);
    return { ...captured, world: first.world, character: { ...captured.character, id } };
  };
  snapshot = deadSnapshot(first.character.id);
  controller.finishDeath();
  const queuedSuccessor = 'fixture-queued-successor';
  snapshot = { ...first, character: { ...first.character, id: queuedSuccessor } };
  controller.enterCharacter(queuedSuccessor);
  snapshot = deadSnapshot(queuedSuccessor);
  controller.finishDeath();
  release!();
  await vi.waitFor(() => expect(controller.observation.writing).toBe(false));
  expect(committed).toEqual([
    { character: first.character.id, dead: true },
    { character: queuedSuccessor, dead: true },
  ]);
  expect(controller.observation.failure).toBe('');

  for (const id of ['fixture-successor', 'fixture-third']) {
    snapshot = { ...first, character: { ...first.character, id } };
    controller.enterCharacter(id);
    controller.beforeSleep();
    // biome-ignore lint/performance/noAwaitInLoops: each character saves and dies before its successor enters.
    await vi.waitFor(() => expect(controller.observation.writing).toBe(false));
    expect(stored).toBeDefined();
    const continued = title();
    stubLiveRecord(continued, stored!);
    requestContinue(continued);
    await continued.prepare();
    await continued.validateContent(saveFixtureRegistry);
    expect(continued.restored?.character.id).toBe(id);
    expect(continued.restored?.character.simulation.dead).toBeUndefined();
    snapshot = deadSnapshot(id);
    controller.finishDeath();
    await vi.waitFor(() => expect(controller.observation.writing).toBe(false));
    const decoded = await decodeSave(stored!.payload, { version: identity.components, contentLookup: () => true });
    expect(decoded.snapshot.character.id).toBe(id);
    expect(decoded.snapshot.character.simulation.dead).toBeDefined();
  }
  for (const id of [first.character.id, queuedSuccessor, 'fixture-successor', 'fixture-third']) {
    expect(localStorage.getItem(markerKey(first.world.id, id))).toBe(id);
  }
});

it('silently supersedes a predecessor held mid-encode when a living successor enters', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  const first = snapshotForWorld('mid-encode-handoff');
  stubLiveRecord(controller, await recordOf(first, identity));
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  let snapshot = first;
  controller.bindSession(
    () => snapshot,
    () => snapshot.character.simulation.time,
    formatWorldOptions,
    { checkpointSimSeconds: 1 },
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let encoding!: () => void;
  const started = new Promise<void>((resolve) => {
    encoding = resolve;
  });
  vi.spyOn(controller.storage, 'encodeSnapshot').mockImplementation(async (captured, generation, options) => {
    const payload = await encodeSave(captured, { ...options, generation });
    if (captured.character.id === first.character.id && !captured.character.simulation.dead) {
      encoding();
      await gate;
    }
    return payload;
  });
  const committed: SaveSnapshot[] = [];
  vi.spyOn(controller.storage, 'save').mockImplementation(async (_address, encode, options) => {
    const generation = (options?.expectedGeneration ?? 0) + 1;
    const decoded = await decodeSave(await encode(generation), {
      version: identity.components,
      contentLookup: () => true,
    });
    committed.push(decoded.snapshot);
    return { generation, slot: 'a', backend: 'indexeddb' };
  });
  controller.beforeSleep();
  await started;
  const runtime = createRuntime();
  runtime.sim.hurt(9999, 'mid-encode death fixture');
  snapshot = { ...capture(runtime), world: first.world };
  controller.finishDeath();
  const successor = 'fixture-mid-encode-successor';
  snapshot = { ...first, character: { ...first.character, id: successor } };
  controller.enterCharacter(successor);
  release();
  await vi.waitFor(() => expect(controller.observation.writing).toBe(false));
  expect(controller.observation.failure).toBe('');
  expect(controller.canSaveCurrentGame).toBe(true);
  expect(
    committed.map((saved) => ({ id: saved.character.id, dead: saved.character.simulation.dead !== undefined })),
  ).toEqual([
    { id: first.character.id, dead: true },
    { id: successor, dead: false },
  ]);
  controller.beforeSleep();
  await vi.waitFor(() => expect(committed).toHaveLength(3));
  expect(committed.at(-1)?.character.id).toBe(successor);
  expect(controller.observation.failure).toBe('');
});

it('drops a queued alive capture after death even when the death marker cannot be stored', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  const first = snapshotForWorld('blocked-marker-death');
  stubLiveRecord(controller, await recordOf(first, identity));
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  let snapshot = first;
  controller.bindSession(
    () => snapshot,
    () => snapshot.character.simulation.time,
    formatWorldOptions,
    { checkpointSimSeconds: 1 },
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(controller.storage, 'encodeSnapshot').mockImplementation((captured, generation, options) =>
    encodeSave(captured, { ...options, generation }),
  );
  const committed: { readonly character: string; readonly dead: boolean }[] = [];
  vi.spyOn(controller.storage, 'save').mockImplementation(async (_address, encode, options) => {
    await gate;
    const generation = (options?.expectedGeneration ?? 0) + 1;
    const decoded = await decodeSave(await encode(generation), {
      version: identity.components,
      contentLookup: () => true,
    });
    committed.push({
      character: decoded.snapshot.character.id,
      dead: decoded.snapshot.character.simulation.dead !== undefined,
    });
    return { generation, slot: 'a', backend: 'indexeddb' };
  });
  controller.beforeSleep();
  controller.beforeSleep();
  const storage = globalThis.localStorage;
  const blocked = {
    getItem: (key: string) => storage.getItem(key),
    setItem: () => {
      throw new Error('Blocked browser preferences fixture');
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: blocked });
  const runtime = createRuntime();
  runtime.sim.hurt(9999, 'blocked marker death fixture');
  snapshot = { ...capture(runtime), world: first.world };
  try {
    controller.finishDeath();
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
  expect(localStorage.getItem(markerKey(first.world.id))).toBeNull();
  release();
  await vi.waitFor(() => expect(controller.observation.writing).toBe(false));
  expect(committed).toEqual([{ character: first.character.id, dead: true }]);
  expect(controller.observation.failure).toBe('');
});

it('orders independent equal-mod worlds by successful commit ordinal, and selects either explicitly', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const first = await recordOf(snapshotForWorld('older-high-generation'), identity, 9, 10);
  const second = await recordOf(snapshotForWorld('newer-low-generation'), identity, 1, 11);
  const controller = title();
  stubWorlds(controller, [first, second]);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.worldKey).toBe(recordAddress(second));
  expect([...document.querySelectorAll('[data-world-id]')].map((row) => row.getAttribute('data-world-id'))).toEqual([
    recordAddress(second),
    recordAddress(first),
  ]);
  (document.querySelector(`[data-world-id="${recordAddress(first)}"] button`) as HTMLButtonElement).click();
  await vi.waitFor(() => expect(controller.restored?.world.id).toBe(recordAddress(first)));
  expect(controller.observation.discoveredGeneration).toBe(first.generation);
});

it.each([undefined, '', ' \t '])('labels name %j with saved facts in rows and confirmation', async (name) => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const snapshot = snapshotForWorld('unnamed-label');
  if (name !== undefined) {
    snapshot.world.name = name;
  }
  const controller = title();
  const savedAtUnixMs = Date.UTC(2030, 0, 2, 16, 40);
  const now = vi.spyOn(Date, 'now').mockReturnValue(savedAtUnixMs);
  const record = await recordOf(snapshot, identity);
  now.mockRestore();
  stubLiveRecord(controller, record);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const row = document.querySelector(`[data-world-id="${snapshot.world.id}"]`)!;
  expect(document.getElementById('save-worlds')!.hidden).toBe(false);
  const facts = row.querySelector('.save-world-facts')!.textContent;
  expect(facts).toBe(
    fillText(screenText.save.worldFacts, {
      day: countText(
        Math.floor(
          calendarAt(snapshot.character.simulation.clock, snapshot.character.simulation.time) / SECONDS_PER_DAY,
        ) + 1,
      ),
      savedRealTimeOfDay: savedTimeText(new Date(savedAtUnixMs).getHours(), new Date(savedAtUnixMs).getMinutes()),
    }),
  );
  expect(row.querySelector('button')!.textContent).toBe(facts);
  controller.setNewWorldLauncher(() => {
    throw new Error('Replacement must wait for confirmation');
  });
  document.getElementById('go')!.click();
  expect(document.getElementById('save-confirmation')!.hidden).toBe(false);
  expect(document.getElementById('save-confirm-title')!.textContent).toBe(
    fillText(screenText.save.replaceWorld, { world: facts! }),
  );
});

it('allows duplicate world names while showing facts beneath each', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const snapshots = ['same-name-first', 'same-name-second'].map((id) => ({
    ...snapshotForWorld(id),
    world: { ...snapshotForWorld(id).world, name: 'Fixture camp' },
  }));
  const worlds = await Promise.all(snapshots.map((snapshot, index) => recordOf(snapshot, identity, 1, index + 1)));
  const controller = title();
  stubWorlds(controller, worlds);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  for (const snapshot of snapshots) {
    const row = document.querySelector(`[data-world-id="${snapshot.world.id}"]`)!;
    expect(row.querySelector('button')!.textContent).toBe(snapshot.world.name);
    expect(row.querySelector('.save-world-facts')!.textContent?.trim()).not.toBe('');
  }
  controller.setNewWorldLauncher(() => {
    throw new Error('Replacement must wait for confirmation');
  });
  document.getElementById('go')!.click();
  expect(document.getElementById('save-confirmation')!.hidden).toBe(false);
  expect(document.getElementById('save-confirm-title')!.textContent).toBe(
    fillText(screenText.save.replaceWorld, { world: snapshots[1]!.world.name }),
  );
});

it('shows a readable incompatible world name and facts without admitting it for Continue', async () => {
  enableSaveEnvironment();
  const snapshot = snapshotForWorld('incompatible-label');
  snapshot.world.name = 'Fixture unavailable camp';
  const controller = title();
  stubLiveRecord(controller, await recordOf(snapshot, await currentSaveVersionIdentity([], browserMods)));
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const row = document.querySelector(`[data-world-id="${snapshot.world.id}"]`)!;
  expect(row.querySelector('button')!.textContent).toBe(snapshot.world.name);
  expect(row.querySelector('.save-world-facts')!.textContent?.trim()).not.toBe('');
  expect(controller.restored).toBeUndefined();
  expect((document.getElementById('continue') as HTMLButtonElement).disabled).toBe(true);
});

it.each(['trim', 'cap', 'blank'] as const)('saves and continues a replacement named by %s input', async (rule) => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const limit = saveFixtureRegistry.ui.get(fixtureIds.ui)!.worldNameMaxLength;
  const raw = { cap: `  ${'🌍'.repeat(limit + 3)}  `, trim: '  Fixture camp  ', blank: ' \t ' }[rule];
  const expected = { cap: '🌍'.repeat(limit), trim: 'Fixture camp', blank: '' }[rule];
  const controller = title();
  const victim = snapshotForWorld('name-victim');
  victim.world.name = 'Original fixture camp';
  const original = await recordOf(victim, identity);
  stubLiveRecord(controller, original);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const input = document.getElementById('world-name') as HTMLInputElement;
  expect(input.value).toBe('');
  expect(input.labels![0]!.textContent).toBe(screenText.save.worldName);
  const group = input.closest('fieldset')!;
  expect(group.querySelector('legend')!.textContent).toBe(screenText.save.newWorld);
  expect(group.querySelector('input, select')).toBe(input);
  input.value = raw;
  let captured: SaveSnapshot;
  const bind = (owner: SaveController) => {
    const ids = owner.bindSession(
      () => captured,
      () => 0,
      formatWorldOptions,
      { checkpointSimSeconds: 1 },
    );
    captured = {
      ...fixtureSnapshot,
      world: { ...fixtureSnapshot.world, id: ids.worldId },
      character: { ...fixtureSnapshot.character, id: ids.characterId },
    };
  };
  controller.setNewWorldLauncher(() => {
    bind(controller);
    return Promise.resolve({ enter: () => undefined });
  });
  document.getElementById('go')!.click();
  expect(document.getElementById('save-confirmation')!.hidden).toBe(false);
  expect(document.getElementById('save-confirm-title')!.textContent).toBe(
    fillText(screenText.save.replaceWorld, { world: victim.world.name }),
  );
  document.getElementById('save-replace-confirm')!.click();
  await vi.waitFor(() => expect(controller.isEntered).toBe(true));
  const oldWorld = await decodeSave(original.payload, { version: identity.components, contentLookup: () => true });
  expect(oldWorld.snapshot.world.name).toBe(victim.world.name);
  const checkpoint = async (owner: SaveController, generation: number): Promise<SaveLoadResult> => {
    let payload: Uint8Array | undefined;
    vi.spyOn(owner.storage, 'encodeSnapshot').mockImplementation((snapshot, next, options) =>
      encodeSave(snapshot, { ...options, generation: next }),
    );
    vi.spyOn(owner.storage, 'save').mockImplementation(async (address, encode) => {
      expect(address).toBe(owner.observation.worldId);
      expect(address).not.toBe(victim.world.id);
      payload = await encode(generation);
      return { generation, slot: 'a', backend: 'indexeddb' };
    });
    owner.beforeSleep();
    await vi.waitFor(() => expect(owner.observation.savedGeneration).toBe(generation));
    const decoded = await decodeSave(payload!, { version: identity.components, contentLookup: () => true });
    expect(decoded.snapshot.world.name).toBe(expected);
    return { generation, ordinal: generation, slot: 'a', payload: payload!, corruptSlots: [] };
  };
  const saved = await checkpoint(controller, 1);
  const continued = title();
  stubLiveRecord(continued, saved);
  requestContinue(continued);
  await continued.prepare();
  await continued.validateContent(saveFixtureRegistry);
  expect(continued.isEntered).toBe(true);
  const row = document.querySelector(`[data-world-id="${continued.worldKey}"]`)!;
  expect(row.querySelector('button')!.textContent).toBe(
    expected || row.querySelector('.save-world-facts')!.textContent,
  );
  bind(continued);
  await checkpoint(continued, 2);
});

it('reports a world read failure as unavailable storage, not a corrupt world', async () => {
  enableSaveEnvironment();
  const controller = title();
  stubLiveRecord(controller, await recordFor('busy-discovery', await currentSaveVersionIdentity()));
  vi.mocked(controller.storage.load).mockRejectedValue(new Error('fixture busy writer lock'));
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.observation.failure).toContain('fixture busy writer lock');
  expect(controller.observation.storageUnavailable).toBe(true);
  expect(document.getElementById('save-status')!.textContent).toContain(controller.observation.failure);
  expect(document.getElementById('save-rescan')!.hidden).toBe(false);
  expect((document.getElementById('continue') as HTMLButtonElement).disabled).toBe(true);
  expect(document.getElementById('save-fresh')!.hidden).toBe(true);
  expect(controller.storage.retire).not.toHaveBeenCalled();
});

it('limits discovery to one payload read at a time', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const worlds = [await recordFor('bounded-first', identity), await recordFor('bounded-second', identity)];
  const controller = title();
  stubWorlds(controller, worlds);
  let active = 0;
  let maximum = 0;
  vi.mocked(controller.storage.load).mockImplementation(async (address) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await Promise.resolve();
    active -= 1;
    return worlds.find((record) => recordAddress(record) === address);
  });
  await controller.prepare();
  expect(controller.storage.load).toHaveBeenCalledTimes(worlds.length);
  expect(maximum).toBe(1);
});

it('ignores a delayed validation result after a different world is selected', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const first = await recordOf(snapshotForWorld('delayed-validation'), identity, 1, 2);
  const second = await recordOf(snapshotForWorld('later-selection'), identity);
  const controller = title();
  stubWorlds(controller, [first, second]);
  await controller.prepare();
  let release!: (record: SaveLoadResult) => void;
  const pending = new Promise<SaveLoadResult>((resolve) => {
    release = resolve;
  });
  vi.mocked(controller.storage.load).mockImplementation((world) =>
    world === recordAddress(first) ? pending : Promise.resolve(second),
  );
  const earlier = controller.validateContent(saveFixtureRegistry);
  (document.querySelector(`[data-world-id="${recordAddress(second)}"] button`) as HTMLButtonElement).click();
  await vi.waitFor(() => expect(controller.restored?.world.id).toBe(recordAddress(second)));
  release(first);
  await earlier;
  expect(controller.restored?.world.id).toBe(recordAddress(second));
  expect(controller.observation.failure).toBe('');
  expect(document.getElementById('continue')!.hidden).toBe(false);
});

it('cancels a pending Continue click rather than handing off a subsequently selected world', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const first = await recordOf(snapshotForWorld('pending-continue'), identity, 1, 2);
  const second = await recordOf(snapshotForWorld('selected-during-continue'), identity);
  const controller = title();
  stubWorlds(controller, [first, second]);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  let release!: (record: SaveLoadResult) => void;
  const pending = new Promise<SaveLoadResult>((resolve) => {
    release = resolve;
  });
  vi.mocked(controller.storage.load).mockImplementation((world) =>
    world === recordAddress(first) ? pending : Promise.resolve(second),
  );
  const reload = vi.spyOn(location, 'reload').mockImplementation(() => undefined);
  document.getElementById('continue')!.click();
  (document.querySelector(`[data-world-id="${recordAddress(second)}"] button`) as HTMLButtonElement).click();
  await vi.waitFor(() => expect(controller.restored?.world.id).toBe(recordAddress(second)));
  release(first);
  await pending;
  expect(sessionStorage.getItem('skelly.continue-world')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
});

it('binds a Continue handoff to its selected world and observed generation, not the newest default', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const selected = await recordFor('selected', identity);
  const newest = await recordOf(snapshotForWorld('newest'), identity, 1, selected.ordinal + 1);
  const controller = title();
  stubWorlds(controller, [selected, newest]);
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.isEntered).toBe(true);
  expect(controller.observation.worldId).toBe(recordAddress(selected));
  expect(sessionStorage.getItem('skelly.continue-world')).toBeNull();

  const changed = title();
  stubWorlds(changed, [{ ...selected, generation: selected.generation + 1 }, newest]);
  sessionStorage.setItem(
    'skelly.continue-world',
    JSON.stringify({ worldId: recordAddress(selected), generation: selected.generation }),
  );
  await changed.prepare();
  await changed.validateContent(saveFixtureRegistry);
  expect(changed.isEntered).toBe(false);
  expect(sessionStorage.getItem('skelly.continue-world')).toBeNull();
});

it.each(['alive', 'dead'] as const)(
  'preserves the %s victim on first-write failure and retires it only after acknowledgement',
  async (state) => {
    enableSaveEnvironment();
    const identity = await currentSaveVersionIdentity();
    const previous = await recordFor('victim', identity);
    const victim = recordAddress(previous);
    const controller = title();
    stubLiveRecord(controller, previous);
    if (state === 'dead') {
      localStorage.setItem(markerKey(victim), deathMarker);
    }
    const bytes = await sealSaveSlot(victim, previous.generation, previous.payload);
    const durable = new Map([[victim, bytes]]);
    const events: string[] = [];
    let captured: SaveSnapshot;
    controller.setNewWorldLauncher(() => {
      const ids = controller.bindSession(
        () => captured,
        () => 0,
        formatWorldOptions,
        { checkpointSimSeconds: 1 },
      );
      captured = {
        ...fixtureSnapshot,
        world: { ...fixtureSnapshot.world, id: ids.worldId },
        character: { ...fixtureSnapshot.character, id: ids.characterId },
      };
      return Promise.resolve({ enter: () => undefined });
    });
    await controller.prepare();
    await controller.validateContent(saveFixtureRegistry);
    vi.spyOn(controller.storage, 'encodeSnapshot').mockImplementation((snapshot, generation, options) =>
      encodeSave(snapshot, { ...options, generation }),
    );
    vi.mocked(controller.storage.retire).mockImplementation(() => {
      events.push('retire');
      durable.delete(victim);
      return Promise.resolve('deleted');
    });
    const save = vi.spyOn(controller.storage, 'save').mockRejectedValueOnce(new Error('fixture first write failed'));
    save.mockImplementationOnce(async (address, encode, options) => {
      expect(options?.expectedGeneration).toBeNull();
      expect(options?.retirement).toEqual({ worldId: victim, generation: previous.generation });
      const payload = await encode(1);
      durable.set(address, await sealSaveSlot(address, 1, payload, { ordinal: 2, retirement: options!.retirement! }));
      events.push('acknowledge');
      return { generation: 1, slot: 'a', backend: 'indexeddb' };
    });
    document.getElementById('go')!.click();
    expect(controller.isEntered).toBe(false);
    expect(document.getElementById('save-confirmation')!.hidden).toBe(state === 'dead');
    if (state === 'alive') {
      document.getElementById('save-replace-confirm')!.click();
    }
    await vi.waitFor(() => expect(controller.isEntered).toBe(true));
    expect(controller.worldKey).not.toBe(victim);
    controller.beforeSleep();
    await vi.waitFor(() => expect(controller.observation.failure).not.toBe(''));
    expect(durable.get(victim)).toEqual(bytes);
    expect(localStorage.getItem(markerKey(victim))).toBe(state === 'dead' ? deathMarker : null);
    expect(durable.has(controller.worldKey)).toBe(false);
    expect(events).toEqual([]);
    document.getElementById('save-retry')!.click();
    await vi.waitFor(() => expect(controller.observation.savedGeneration).toBe(1));
    expect(events).toEqual(['acknowledge', 'retire']);
    expect(durable.has(victim)).toBe(false);
    expect(durable.has(controller.worldKey)).toBe(true);
    expect(localStorage.getItem(markerKey(victim))).toBeNull();
  },
);

it('keeps saving the replacement and drops retirement intent when the victim advances', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const previous = await recordFor('advanced-victim', identity);
  const controller = title();
  stubLiveRecord(controller, previous);
  controller.setNewWorldLauncher(() => {
    controller.bindSession(
      () => fixtureSnapshot,
      () => 0,
      formatWorldOptions,
      { checkpointSimSeconds: 1 },
    );
    return Promise.resolve({ enter: () => undefined });
  });
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const save = vi
    .spyOn(controller.storage, 'save')
    .mockResolvedValueOnce({ generation: 1, slot: 'a', backend: 'indexeddb' })
    .mockResolvedValueOnce({ generation: 2, slot: 'b', backend: 'indexeddb' });
  vi.mocked(controller.storage.retire).mockResolvedValue('conflict');
  document.getElementById('go')!.click();
  document.getElementById('save-replace-confirm')!.click();
  await vi.waitFor(() => expect(controller.isEntered).toBe(true));
  controller.beforeSleep();
  await vi.waitFor(() => expect(controller.observation.writing).toBe(false));
  expect(controller.observation.savedGeneration).toBe(1);
  expect(controller.observation.failure).toBe('');
  expect(controller.canSaveCurrentGame).toBe(true);
  expect(document.getElementById('save-status')!.textContent).toContain(screenText.save.retirementConflict);
  expect(save.mock.calls[0]![2]?.retirement).toEqual({
    worldId: recordAddress(previous),
    generation: previous.generation,
  });
  controller.beforeSleep();
  await vi.waitFor(() => expect(controller.observation.savedGeneration).toBe(2));
  expect(save.mock.calls[1]![2]).toEqual({ expectedGeneration: 1 });
  expect(controller.storage.retire).toHaveBeenCalledTimes(1);
});

it('uses corruption fallback but never falls back to an older compatible identity', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const wider = await currentSaveVersionIdentity([], browserMods);
  const snapshot = snapshotForWorld('generation-admission');
  const older = await recordOf(snapshot, identity, 1);
  const newer = await recordOf(snapshot, wider, 2);
  const a = await sealSaveSlot(snapshot.world.id, 1, older.payload);
  const b = await sealSaveSlot(snapshot.world.id, 2, newer.payload);
  const controller = title();
  stubLiveRecord(controller, older);
  vi.mocked(controller.storage.load).mockRestore();
  const read = vi.spyOn(controller.storage, 'readRawSlots').mockResolvedValue({ a, b });
  await controller.prepare();
  expect(await controller.validateContent(saveFixtureRegistry)).toBeUndefined();
  expect(
    (await inspectSaveSlots(snapshot.world.id, { a: a.slice().buffer, b: b.slice().buffer })).valid[0]?.record
      .generation,
  ).toBe(2);
  const corrupt = b.slice();
  corrupt[corrupt.length - 1] = corrupt.at(-1)! ^ 1;
  read.mockResolvedValue({ a, b: corrupt });
  await controller.prepare();
  expect((await controller.validateContent(saveFixtureRegistry))?.world.id).toBe(snapshot.world.id);
  expect(controller.observation.discoveredGeneration).toBe(1);
});

it('refuses a correctly framed payload filed at another world address', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  const record = await recordFor('misplaced-world', identity);
  stubLiveRecord(controller, record);
  vi.mocked(controller.storage.listNamespaces).mockResolvedValue([worldAddress('other-address')]);
  await controller.prepare();
  expect(await controller.validateContent(saveFixtureRegistry)).toBeUndefined();
  expect(document.getElementById('continue')!.hidden).toBe(true);
});

it('does not poison a later generation with an earlier restore refusal', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const snapshot = snapshotForWorld('refused-generation');
  const later = await recordOf(snapshot, identity, 2);
  sessionStorage.setItem(`skelly.restore-refusal:${snapshot.world.id}:1`, 'fixture refusal');
  const controller = title();
  stubLiveRecord(controller, later);
  await controller.prepare();
  expect(await controller.validateContent(saveFixtureRegistry)).toBeDefined();
  expect(sessionStorage.getItem(`skelly.restore-refusal:${snapshot.world.id}:1`)).toBe('fixture refusal');
});

it('never sends preserved digest-addressed bytes through the play decoder', async () => {
  enableSaveEnvironment();
  const controller = title();
  const identity = await currentSaveVersionIdentity();
  const world = await recordFor('live-world-beside-old-bytes', identity);
  stubLiveRecord(controller, world);
  const address = 'a'.repeat(64);
  vi.mocked(controller.storage.listPreserved).mockResolvedValue([address]);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.storage.load).not.toHaveBeenCalledWith(address);
  expect(document.querySelector('[data-preserved-address]')?.getAttribute('data-preserved-address')).toBe(address);
  expect(controller.restored?.world.id).toBe(recordAddress(world));
});

it('offers Continue for a save with the same admitted browser mods', async () => {
  enableSaveEnvironment();
  const controller = title(browserMods);
  const identity = await currentSaveVersionIdentity([], browserMods);
  stubLiveRecord(controller, await recordFor('fixture-world', identity));
  await controller.prepare();
  expect(await controller.validateContent(saveFixtureRegistry)).toBeDefined();
  expect(document.getElementById('continue')!.hidden).toBe(false);
  expect(document.getElementById('save-export')!.hidden).toBe(true);
});

it('refuses Continue and names the browser mod missing from a saved world', async () => {
  enableSaveEnvironment();
  const controller = title();
  const saved = await currentSaveVersionIdentity([], browserMods);
  const record = await recordFor('fixture-world', saved);
  stubLiveRecord(controller, record);
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.isRestored).toBe(false);
  expect(document.getElementById('continue')!.hidden).toBe(true);
  const status = document.getElementById('save-status')!.textContent!;
  const running = await currentSaveVersionIdentity();
  const savedPackIds = saved.components.contentPacks
    .map(({ id }) => id)
    .filter((id) => !running.components.contentPacks.some((pack) => pack.id === id));
  expect(savedPackIds).toHaveLength(1);
  expect(savedPackIds[0]).not.toBe(browserMods[0]!.id);
  expect(status).toContain(browserMods[0]!.id);
  expect(status).not.toContain(savedPackIds[0]);
  expect(status).not.toMatch(FULL_HASH);
});

it('shows the refused-load status in the centre hint when a current save cannot decode', async () => {
  enableSaveEnvironment();
  const controller = title();
  const identity = await currentSaveVersionIdentity();
  const record = await recordFor('fixture-world', identity);
  stubLiveRecord(controller, { ...record, payload: Uint8Array.of(0) });

  await controller.prepare();

  const status = document.getElementById('save-status')!.textContent!;
  expect(status).not.toBe('');
  expect(document.getElementById('save-refusal-hint')!.textContent).toContain(status);
});

it('preserves an older simulation save without appending decoder diagnostics', async () => {
  enableSaveEnvironment();
  const controller = title();
  const running = await currentSaveVersionIdentity();
  const record = await recordFor('fixture-world', {
    ...running,
    components: { ...running.components, simulationHash: 'a'.repeat(64) },
  });
  const saved = JSON.parse(gunzipSync(record.payload).toString('utf8')).versionIdentity;
  stubLiveRecord(controller, record);
  const decoderDiagnostic = await decodeSave(record.payload, {
    version: running.components,
    contentLookup: (...query) => contentLookup(saveFixtureRegistry, ...query),
  }).then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(decoderDiagnostic, 'the running decoder refuses the older save').toBeTruthy();
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const status = document.getElementById('save-status')!.textContent!;
  // Which build wrote it is for looking up, on the storage page.
  expect(document.getElementById('save-version')!.textContent).toContain(saved.digest.slice(0, 12));
  expect(status).not.toContain(saved.digest.slice(0, 12));
  expect(status).not.toMatch(FULL_HASH);
  expect(status).not.toContain(decoderDiagnostic);
});

it('refuses a live record marked dead and starts a new world without replacement confirmation', async () => {
  enableSaveEnvironment();
  localStorage.clear();
  sessionStorage.clear();
  const controller = title();
  const identity = await currentSaveVersionIdentity();
  const worldId = 'fixture-live-world';
  stubLiveRecord(controller, await recordFor(worldId, identity));
  localStorage.setItem(markerKey(worldAddress(worldId)), deathMarker);

  await controller.prepare();
  expect(controller.worldKey).toBe(worldAddress(worldId));
  await controller.validateContent(saveFixtureRegistry);
  expect(controller.isRestored).toBe(false);
  expect(document.getElementById('continue')!.hidden).toBe(true);

  let launches = 0;
  controller.setNewWorldLauncher(() => {
    launches += 1;
    return Promise.resolve({ enter: () => undefined });
  });
  document.getElementById('go')!.click();
  await Promise.resolve();
  expect(document.getElementById('save-confirmation')!.hidden).toBe(true);
  expect(launches).toBe(1);
});

it('preserves a marker for another world and offers the live record', async () => {
  enableSaveEnvironment();
  localStorage.clear();
  sessionStorage.clear();
  const controller = title();
  const identity = await currentSaveVersionIdentity();
  stubLiveRecord(controller, await recordFor('fixture-live-world', identity));
  localStorage.setItem(markerKey(worldAddress('different-world')), deathMarker);

  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);

  expect(localStorage.getItem(markerKey(worldAddress('different-world')))).toBe(deathMarker);
  expect(document.getElementById('continue')!.hidden).toBe(false);
});

it('confirms page leave immediately after a saved world finishes loading', async () => {
  enableSaveEnvironment();
  localStorage.clear();
  sessionStorage.clear();
  const controller = title();
  const identity = await currentSaveVersionIdentity();
  stubLiveRecord(controller, await recordFor('fixture-live-world', identity));
  requestContinue(controller);
  await controller.prepare();

  const loadedAtRealSeconds = 42;
  const now = vi.spyOn(performance, 'now').mockReturnValue(loadedAtRealSeconds * 1000);
  try {
    await controller.validateContent(saveFixtureRegistry);
    const { lastCompletedSaveRealTimestamp } = controller;
    expect(lastCompletedSaveRealTimestamp).toEqual(realTimestamp(loadedAtRealSeconds));
    expect(
      shouldConfirmPageLeave({
        gameRunning: true,
        gameDead: false,
        mainMenuOpen: false,
        replaying: false,
        savingEnabled: controller.savesEnabled,
        saveAvailable: controller.canSaveCurrentGame,
        lastSaveCompletedAtRealTimestamp: lastCompletedSaveRealTimestamp,
        nowRealTimestamp: realTimestamp(loadedAtRealSeconds),
        confirmationWindowRealSeconds: BUNDLED_CONTENT.registry.saves.get('autosave')!.leaveConfirmationRealSeconds,
      }),
    ).toBe(true);
    expect(
      shouldConfirmPageLeave({
        gameRunning: true,
        gameDead: false,
        mainMenuOpen: true,
        replaying: false,
        savingEnabled: controller.savesEnabled,
        saveAvailable: controller.canSaveCurrentGame,
        lastSaveCompletedAtRealTimestamp: lastCompletedSaveRealTimestamp,
        nowRealTimestamp: realTimestamp(loadedAtRealSeconds),
        confirmationWindowRealSeconds: BUNDLED_CONTENT.registry.saves.get('autosave')!.leaveConfirmationRealSeconds,
      }),
    ).toBe(false);
  } finally {
    now.mockRestore();
  }
});

it('distinguishes saving disabled by the link from an unsupported save environment', async () => {
  const savingOff = title([], { savingEnabled: false });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: false });
  const unavailable = title();
  await unavailable.prepare();

  expect(savingOff.savesEnabled).toBe(false);
  expect(unavailable.savesEnabled).toBe(true);
  expect(unavailable.observation.storageUnavailable).toBe(true);
  const common = {
    gameRunning: true,
    gameDead: false,
    mainMenuOpen: false,
    replaying: false,
    saveAvailable: false,
    lastSaveCompletedAtRealTimestamp: undefined,
    nowRealTimestamp: realTimestamp(100),
    confirmationWindowRealSeconds: BUNDLED_CONTENT.registry.saves.get('autosave')!.leaveConfirmationRealSeconds,
  };
  expect(shouldConfirmPageLeave({ ...common, savingEnabled: savingOff.savesEnabled })).toBe(false);
  expect(shouldConfirmPageLeave({ ...common, savingEnabled: unavailable.savesEnabled })).toBe(true);
});

it('keeps a dead victim fenced across mod changes when its cleanup conflicts', async () => {
  enableSaveEnvironment();
  const controller = title();
  const identity = await currentSaveVersionIdentity();
  const deadWorldId = worldAddress('fixture-dead-world');
  stubLiveRecord(controller, await recordFor('fixture-dead-world', identity));
  vi.mocked(controller.storage.retire).mockResolvedValue('conflict');
  localStorage.setItem(markerKey(deadWorldId), deathMarker);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  vi.spyOn(controller.storage, 'save').mockResolvedValue({ generation: 1, slot: 'a', backend: 'indexeddb' });
  controller.setNewWorldLauncher(() => {
    controller.bindSession(
      () => fixtureSnapshot,
      () => 0,
      formatWorldOptions,
      { checkpointSimSeconds: 1 },
    );
    return Promise.resolve({ enter: () => undefined });
  });
  document.getElementById('go')!.click();
  await vi.waitFor(() => expect(controller.isEntered).toBe(true));
  expect(controller.worldKey).not.toBe(deadWorldId);
  controller.beforeSleep();
  await vi.waitFor(() => expect(controller.observation.savedGeneration).toBe(1));
  expect(controller.storage.retire).toHaveBeenCalledWith(controller.worldKey);
  expect(localStorage.getItem(markerKey(deadWorldId))).toBe(deathMarker);
  const changedIdentity = await currentSaveVersionIdentity([], browserMods);
  expect(changedIdentity.digest).not.toBe(identity.digest);
  const changedStack = title(browserMods);
  stubLiveRecord(changedStack, await recordFor('fixture-dead-world', changedIdentity));
  await changedStack.prepare();
  await changedStack.validateContent(saveFixtureRegistry);
  expect(changedStack.isRestored).toBe(false);
  expect(document.getElementById('continue')!.hidden).toBe(true);
});

it('protects a save whose pending ladder grab names no climbable instead of entering Continue', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const runtime = createRuntime(undefined, true);
  const [furniture] = runtime.entities.all;
  if (!furniture || saveFixtureRegistry.furniture.get(furniture.type)?.climbable) {
    throw new Error('The rest fixture needs a furniture piece that is not a ladder');
  }
  const continueWith = async (ladder: SaveSnapshot['character']['player']['ladder']) => {
    localStorage.clear();
    sessionStorage.clear();
    const controller = title();
    const snapshot = structuredClone(capture(runtime));
    snapshot.character.player.ladder = ladder;
    snapshot.world.id = worldAddress(snapshot.world.id);
    stubLiveRecord(controller, await recordOf(snapshot, identity));
    requestContinue(controller);
    await controller.prepare();
    const restored = await controller.validateContent(saveFixtureRegistry);
    return { restored: restored !== undefined, entered: controller.isEntered, canSave: controller.canSaveCurrentGame };
  };

  expect(await continueWith(null)).toEqual({ restored: true, entered: true, canSave: true });
  expect(await continueWith({ on: false, grabbedUid: furniture.uid })).toEqual({
    restored: false,
    entered: false,
    canSave: false,
  });
});

it('creates and binds once across pending launch clicks and enters after controller commitment', async () => {
  const controller = title();
  const actors: Character[] = [];
  const events: string[] = [];
  const bind = vi.spyOn(controller, 'bindSession');
  document.getElementById('go')!.click();
  expect(controller.isEntered).toBe(false);
  await controller.prepare();
  document.getElementById('go')!.click();
  expect(controller.isEntered).toBe(false);
  let releaseConstruction!: () => void;
  const construction = new Promise<void>((done) => {
    releaseConstruction = done;
  });
  let didEnter!: () => void;
  const entered = new Promise<void>((done) => {
    didEnter = done;
  });
  let launches = 0;
  controller.setNewWorldLauncher(async () => {
    launches += 1;
    await construction;
    expect(controller.isEntered).toBe(false);
    actors.push(new Character(buildRegistry([]).registry));
    events.push('create');
    controller.bindSession(
      () => {
        throw new Error('No checkpoint before entry');
      },
      () => 0,
      { ...formatWorldOptions, density: 0 },
      { checkpointSimSeconds: 1 },
    );
    events.push('bind');
    return {
      enter: () => {
        expect(controller.isEntered).toBe(true);
        events.push('enter');
        didEnter();
      },
    };
  });
  expect(actors).toHaveLength(0);
  document.getElementById('save-replace-confirm')!.click();
  expect(actors).toHaveLength(0);
  document.getElementById('go')!.click();
  expect(controller.isEntered).toBe(false);
  expect(document.getElementById('go')!.getAttribute('aria-disabled')).toBe('true');
  document.getElementById('go')!.click();
  expect(launches).toBe(1);
  expect(actors).toHaveLength(0);
  releaseConstruction();
  await entered;
  expect(events).toEqual(['create', 'bind', 'enter']);
  expect(actors).toHaveLength(1);
  expect(bind).toHaveBeenCalledTimes(1);
  document.getElementById('go')!.click();
  expect(actors).toHaveLength(1);
  expect(bind).toHaveBeenCalledTimes(1);
});

it('does not commit or retry partial initialization after the launch callback fails', async () => {
  const controller = title();
  await controller.prepare();
  let attempts = 0;
  controller.setNewWorldLauncher(() => {
    attempts += 1;
    return Promise.reject(new Error('Fixture initialization failure'));
  });
  document.getElementById('go')!.click();
  await Promise.resolve();
  expect(controller.isEntered).toBe(false);
  document.getElementById('go')!.click();
  expect(attempts).toBe(1);
});

it('reports entry rejection and prevents retrying the partially entered world', async () => {
  const controller = title();
  await controller.prepare();
  const failure = new Error('Fixture entry failure');
  let launches = 0;
  controller.setNewWorldLauncher(() => {
    launches += 1;
    return Promise.resolve({
      enter: () => {
        throw failure;
      },
    });
  });
  document.getElementById('go')!.click();
  await Promise.resolve();
  await Promise.resolve();
  expect(document.getElementById('save-status')!.textContent).toContain(failure.message);
  expect(controller.isEntered).toBe(false);
  document.getElementById('go')!.click();
  expect(launches).toBe(1);
});

it('refuses invalid creation choice and freezes Left only on accepted creation', async () => {
  const controller = title();
  await controller.prepare();
  const select = document.getElementById('dominant-hand') as HTMLSelectElement;
  const actors: Character[] = [];
  controller.setNewWorldLauncher((creation) => {
    expect(Object.isFrozen(creation)).toBe(true);
    actors.push(new Character(buildRegistry([]).registry, creation));
    return Promise.resolve({ enter: () => undefined });
  });
  select.value = 'invalid fixture value';
  document.getElementById('go')!.click();
  expect(actors).toHaveLength(0);
  select.value = 'left';
  document.getElementById('go')!.click();
  expect(actors).toHaveLength(1);
  expect(actors[0]!.handedness).toBe('left');
  select.value = 'right';
  document.getElementById('go')!.click();
  expect(actors).toHaveLength(1);
  expect(actors[0]!.handedness).toBe('left');
  await Promise.resolve();
});

it('acknowledges only the won checkpoint and keeps a failed completion visible for retry', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  const calendar =
    fixtureSnapshot.character.simulation.clock.start +
    fixtureSnapshot.character.simulation.time * fixtureSnapshot.character.simulation.clock.ratio;
  const run = new ScenarioRun([...saveFixtureRegistry.scenarios.keys()][0]!, calendar);
  let snapshot = { ...fixtureSnapshot, character: { ...fixtureSnapshot.character, scenarioRun: run.snapshot() } };
  stubLiveRecord(controller, await recordOf(snapshot, identity));
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  controller.bindSession(
    () => snapshot,
    () => 0,
    fixtureWorldOptions(BUNDLED_CONTENT, run.snapshot().scenario),
    { checkpointSimSeconds: 1 },
  );
  const acknowledgements = Array.from({ length: 3 }, () => {
    let resolve!: (value: { generation: number; slot: 'a'; backend: 'indexeddb' }) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<{ generation: number; slot: 'a'; backend: 'indexeddb' }>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  });
  let writes = 0;
  let secondStarted!: () => void;
  const queuedStarted = new Promise<void>((resolve) => {
    secondStarted = resolve;
  });
  vi.spyOn(controller.storage, 'save').mockImplementation(() => {
    const index = writes;
    writes += 1;
    if (index === 1) {
      secondStarted();
    }
    return acknowledgements[index]!.promise;
  });
  controller.beforeSleep();
  run.complete(calendar);
  snapshot = { ...snapshot, character: { ...snapshot.character, scenarioRun: run.snapshot() } };
  controller.finishWin();
  expect(controller.winCheckpointStatus).toBe('pending');
  acknowledgements[0]!.resolve({ generation: 2, slot: 'a', backend: 'indexeddb' });
  await queuedStarted;
  expect(controller.winCheckpointStatus).toBe('pending');
  acknowledgements[1]!.reject(new Error('fixture storage refusal'));
  await acknowledgements[1]!.promise.catch(() => undefined);
  expect(controller.winCheckpointStatus).toBe('failed');
  expect(document.getElementById('save-recovery')!.hidden).toBe(false);
  const winRoot = document.getElementById('death')!;
  showWin(winRoot, {
    seed: 13,
    run: run.snapshot(),
    checkpoint: controller.winCheckpointStatus,
    checkpointMessages: screenText.winCheckpointMessages,
    text: screenText.win,
    newWorld: () => undefined,
    exportRun: () => undefined,
  });
  expect(winRoot.querySelectorAll('button').length).toBeGreaterThan(0);
  document.getElementById('save-retry')!.click();
  acknowledgements[2]!.resolve({ generation: 3, slot: 'a', backend: 'indexeddb' });
  await vi.waitFor(() => expect(controller.winCheckpointStatus).toBe('saved'));
  expect(document.getElementById('save-recovery')!.hidden).toBe(true);
  expect(controller.lastCompletedSaveRealTimestamp).toBeDefined();
});

it('continues a save made under a different day length', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  stubLiveRecord(controller, await recordOf(fixtureSnapshot, identity));
  requestContinue(controller);
  await controller.prepare();
  const dayCycle = { ...saveFixtureRegistry.dayCycle!, clockRatio: saveFixtureRegistry.dayCycle!.clockRatio * 2 };
  const restored = await controller.validateContent({ ...saveFixtureRegistry, dayCycle });
  expect(restored?.character.simulation.clock).toEqual(fixtureSnapshot.character.simulation.clock);
  expect(controller.isRestored).toBe(true);
});

it('continues won and dead records as terminal characters', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const calendar =
    fixtureSnapshot.character.simulation.clock.start +
    fixtureSnapshot.character.simulation.time * fixtureSnapshot.character.simulation.clock.ratio;
  const run = new ScenarioRun([...saveFixtureRegistry.scenarios.keys()][0]!, calendar);
  run.complete(calendar);
  const won = { ...fixtureSnapshot, character: { ...fixtureSnapshot.character, scenarioRun: run.snapshot() } };
  const controller = title();
  stubLiveRecord(controller, await recordOf(won, identity));
  requestContinue(controller);
  await controller.prepare();
  expect((await controller.validateContent(saveFixtureRegistry))!.character.scenarioRun).toEqual(run.snapshot());
  expect(controller.isEntered).toBe(true);
  expect(controller.winCheckpointStatus).toBe('saved');
  sessionStorage.clear();
  const dead = createRuntime();
  dead.sim.hurt(1000, 'fixture injury');
  dead.session.frame(1 / 60);
  expect(dead.sim.dead).toBeDefined();
  const deadController = title();
  const deadSnapshot = structuredClone(capture(dead));
  deadSnapshot.world.id = worldAddress(deadSnapshot.world.id);
  stubLiveRecord(deadController, await recordOf(deadSnapshot, identity));
  requestContinue(deadController);
  await deadController.prepare();
  expect((await deadController.validateContent(saveFixtureRegistry))?.character.simulation.dead).toEqual(dead.sim.dead);
  expect(deadController.isEntered).toBe(true);
});

it('shows a save failure that escapes the write handler and still accepts the next save', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const controller = title();
  stubLiveRecord(controller, await recordFor('fixture-world', identity));
  requestContinue(controller);
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  controller.bindSession(
    () => fixtureSnapshot,
    () => 0,
    formatWorldOptions,
    { checkpointSimSeconds: 1 },
  );
  const save = vi
    .spyOn(controller.storage, 'save')
    .mockResolvedValue({ generation: 2, slot: 'a', backend: 'indexeddb' });
  const render = vi.spyOn(controller as unknown as { render: () => void }, 'render');
  render.mockImplementationOnce(() => {
    throw new Error('fixture presentation failure');
  });
  controller.beforeSleep();
  await vi.waitFor(() => expect(document.getElementById('save-status')!.textContent).toContain('fixture presentation'));
  controller.beforeSleep();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
});

/** Real commit protocol over in-memory slots; records downloads, launch and commits in order. */
const freshStartFixture = (controller: SaveController, raw: RawSaveSlots) => {
  const events: string[] = [];
  const downloads: Promise<Uint8Array>[] = [];
  let slots: SaveSlotPair = { a: null, b: null };
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    downloads.push((blob as Blob).arrayBuffer().then((buffer) => new Uint8Array(buffer)));
    return 'blob:fixture';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  document.getElementById('save-download')!.addEventListener('click', (event) => {
    event.preventDefault();
    events.push('download');
  });
  vi.spyOn(controller.storage, 'readRawSlots').mockResolvedValue(raw);
  vi.spyOn(controller.storage, 'encodeSnapshot').mockResolvedValue(new Uint8Array([1]));
  const driver = {
    readSlots: async () => slots,
    commit: (request: { slot: 'a' | 'b'; payload: Uint8Array }) => {
      slots = { ...slots, [request.slot]: request.payload.slice().buffer };
      events.push('commit');
      return Promise.resolve();
    },
  };
  vi.spyOn(controller.storage, 'save').mockImplementation(async (namespace, encode, options) => ({
    ...(await commitSavePayload(driver, namespace, encode, options)),
    backend: 'indexeddb',
  }));
  controller.setNewWorldLauncher(() => {
    events.push('launch');
    let captured: SaveSnapshot;
    const ids = controller.bindSession(
      () => captured,
      () => 0,
      formatWorldOptions,
      { checkpointSimSeconds: 1 },
    );
    captured = {
      ...fixtureSnapshot,
      world: { ...fixtureSnapshot.world, id: ids.worldId },
      character: { ...fixtureSnapshot.character, id: ids.characterId },
    };
    return Promise.resolve({ enter: () => undefined });
  });
  return { events, downloads };
};

const startFresh = async (controller: SaveController, download: boolean) => {
  const box = document.getElementById('save-fresh-download') as HTMLInputElement | null;
  if (box) {
    box.checked = download;
  }
  document.getElementById('go')!.click();
  await vi.waitFor(() => {
    if (!controller.isEntered) {
      throw new Error('The fresh world has not entered');
    }
  });
  controller.beforeSleep();
};

it.each([true, false])(
  'starts fresh over only-corrupt records and commits; download %s fetches the old bytes first',
  async (download) => {
    enableSaveEnvironment();
    const encode = (value: string) => new TextEncoder().encode(value);
    const old = { a: encode('truncated-a'), b: encode('truncated-b') };
    const controller = title();
    stubLiveRecord(controller, undefined as unknown as SaveLoadResult);
    vi.spyOn(controller.storage, 'load').mockRejectedValue(new SaveCorruptionError('fixture corruption', old));
    const { events, downloads } = freshStartFixture(controller, old);
    await controller.prepare();
    await controller.validateContent(saveFixtureRegistry);
    await startFresh(controller, download);
    await vi.waitFor(() => expect(events).toContain('commit'));
    expect(events.lastIndexOf('download')).toBeLessThan(events.indexOf('launch'));
    expect(await Promise.all(downloads)).toEqual(download ? [old.a, old.b] : []);
  },
);

it.each([false, true])('preserves refused evidence on fresh saves (marked dead %s)', async (markedDead) => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const record = await recordFor('fixture-refused-world', identity);
  const controller = title();
  stubLiveRecord(controller, record);
  sessionStorage.setItem(`skelly.restore-refusal:${recordAddress(record)}:${record.generation}`, 'fixture refusal');
  const storedRecord = await sealSaveSlot(recordAddress(record), record.generation, record.payload);
  const { events } = freshStartFixture(controller, { a: storedRecord, b: null });
  if (markedDead) {
    localStorage.setItem(markerKey(recordAddress(record)), deathMarker);
  }
  await controller.prepare();
  expect(await controller.validateContent(saveFixtureRegistry)).toBeUndefined();
  const overlay = document.getElementById('overlay')!;
  expect(overlay.classList.contains('save-refused')).toBe(true);
  expect(['save-fresh', 'save-export'].map((id) => document.getElementById(id)!.hidden)).toEqual([false, false]);
  if (!markedDead) {
    expect(document.getElementById('save-status')!.textContent).toContain('fixture refusal');
  }
  await startFresh(controller, false);
  await vi.waitFor(() => expect(events).toContain('commit'));
  expect(overlay.classList.contains('save-refused')).toBe(false);
  expect(vi.mocked(controller.storage.save).mock.calls[0]![2]?.retirement).toBeUndefined();
  expect(controller.storage.retire).not.toHaveBeenCalled();

  const reopened = title();
  stubLiveRecord(reopened, record);
  await reopened.prepare();
  expect(await reopened.validateContent(saveFixtureRegistry)).toBeUndefined();
  expect(document.getElementById('continue')!.hidden).toBe(true);
});

/** A read that answers only when the case says so. */
const lateRead = () => {
  let release!: (record: SaveLoadResult) => void;
  const pending = new Promise<SaveLoadResult>((resolve) => {
    release = resolve;
  });
  return { pending, release };
};

const openPage = (page: string) => {
  mountMenuPages(document.getElementById('overlay')!, screenText.menu);
  document.querySelector<HTMLElement>(`[data-menu-open="${page}"]`)!.click();
};

const onScreen = (id: string): boolean => document.getElementById(id)!.closest('[hidden]') === null;

it.each(['validation', 'Continue'] as const)(
  'brings the card back to its first view when a late %s refuses the saved world',
  async (read) => {
    enableSaveEnvironment();
    const record = await recordFor('late-refusal', await currentSaveVersionIdentity());
    const controller = title();
    stubLiveRecord(controller, record);
    await controller.prepare();
    if (read === 'Continue') {
      await controller.validateContent(saveFixtureRegistry);
    }
    const late = lateRead();
    vi.mocked(controller.storage.load).mockReturnValue(late.pending);
    const validating = read === 'validation' ? controller.validateContent(saveFixtureRegistry) : undefined;
    if (read === 'Continue') {
      document.getElementById('continue')!.click();
    }
    openPage('settings');
    expect(document.getElementById('overlay')!.dataset.page).toBe('settings');
    // Another session committed meanwhile, so the world this title offered is gone.
    late.release({ ...record, generation: record.generation + 1 });
    await validating;
    await vi.waitFor(() => expect(document.getElementById('overlay')!.dataset.page).toBeUndefined());
    expect(onScreen('save-status')).toBe(true);
    expect(document.getElementById('save-status')!.classList).toContain('save-problem');
    expect(document.activeElement).toBe(document.getElementById('save-status'));
    if (read === 'validation') {
      expect(onScreen('save-fresh')).toBe(true);
      expect(onScreen('save-export')).toBe(true);
    }
  },
);

it('brings the card back again when a second Continue fails with the same words, and stays put otherwise', async () => {
  enableSaveEnvironment();
  const controller = title();
  stubLiveRecord(controller, await recordFor('failing-read', await currentSaveVersionIdentity()));
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const overlay = document.getElementById('overlay')!;
  const failContinueBehind = async (page: string) => {
    let fail!: (error: Error) => void;
    vi.mocked(controller.storage.load).mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    document.getElementById('continue')!.click();
    openPage(page);
    fail(new Error('fixture read failed'));
    await vi.waitFor(() => expect(overlay.dataset.page).toBeUndefined());
    return document.getElementById('save-status')!.textContent;
  };
  const first = await failContinueBehind('settings');
  expect(await failContinueBehind('settings')).toBe(first);

  // The standing failure is no news to a player who then opens a page.
  openPage('storage');
  controller.setNewWorldLauncher(async () => ({ enter: () => undefined }));
  expect(overlay.dataset.page).toBe('storage');
});

it('replaces the eviction warning and storage state on a grant, apart from the save state', async () => {
  enableSaveEnvironment();
  const controller = title();
  stubLiveRecord(controller, await recordFor('persisted', await currentSaveVersionIdentity()));
  await controller.prepare();
  await controller.validateContent(saveFixtureRegistry);
  const state = document.getElementById('save-storage-state')!;
  const warning = document.getElementById('save-eviction-warning')!;
  const saveState = document.getElementById('save-status')!.textContent;
  expect([state.dataset.persistent, warning.hidden]).toEqual(['false', false]);
  const before = state.textContent!;
  expect(before).not.toBe('');
  expect(saveState).not.toContain(before);
  vi.spyOn(controller.storage, 'requestPersistence').mockResolvedValue(true);
  vi.mocked(controller.storage.status).mockResolvedValue({
    backend: 'indexeddb',
    persistent: true,
    quota: { supported: false },
  });
  document.getElementById('save-persist')!.click();
  await vi.waitFor(() => expect(state.dataset.persistent).toBe('true'));
  expect(warning.hidden).toBe(true);
  expect(state.textContent).not.toBe(before);
  expect(document.getElementById('save-status')!.textContent).toBe(saveState);
  // Moving between the card's views must not bring the warning back.
  openPage('storage');
  document.querySelector<HTMLElement>('[data-menu-back]')!.click();
  expect(onScreen('save-eviction-warning')).toBe(false);
});

it('names the only saved world before the replace button, and leaves naming to the list when there are two', async () => {
  enableSaveEnvironment();
  const identity = await currentSaveVersionIdentity();
  const saved = await Promise.all(
    ['lone-name', 'second-name'].map((id, index) => {
      const base = snapshotForWorld(id);
      return recordOf({ ...base, world: { ...base.world, name: `Camp ${id}` } }, identity, 1, index + 1);
    }),
  );
  const name = () => document.getElementById('save-world-name')!;
  const lone = title();
  stubWorlds(lone, saved.slice(0, 1));
  await lone.prepare();
  await lone.validateContent(saveFixtureRegistry);
  expect([name().hidden, name().textContent]).toEqual([false, 'Camp lone-name']);
  expect(name().compareDocumentPosition(document.getElementById('go')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

  const two = title();
  stubWorlds(two, saved);
  await two.prepare();
  await two.validateContent(saveFixtureRegistry);
  expect(name().hidden).toBe(true);
});
