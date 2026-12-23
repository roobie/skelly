import process from 'node:process';
import { gunzipSync, gzipSync } from 'node:zlib';
import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import type { MeleeWeapon } from '@skelly/engine/internal/core/actorSystem.ts';
import { canonicalJson, NEGATIVE_ZERO_TAG } from '@skelly/engine/internal/core/canonicalJson.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { InventoryState } from '@skelly/engine/internal/core/inventory.ts';
import { restoreItem } from '@skelly/engine/internal/core/items.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MIN } from '@skelly/engine/internal/core/skillLevels.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { meleeWeaponFromContent, startPlayerMelee } from '@skelly/engine/internal/game/melee.ts';
import { Inventory, PILE_GRID, SLING_SLOT } from '@skelly/engine/inventory';
import { actorPoseInputFor } from '@skelly/engine/pose';
import { decodeSave, encodeSave, SaveCompatibilityError, type SaveSnapshot } from '@skelly/engine/save';
import { CHUNK, chunksFor, toChunk } from '@skelly/engine/world';
import { contentLookup as registryContentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles, startupContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { bodyWithFixtureKind } from './fixtures/damageKinds.ts';
import { PLAYER } from './playerFixture.ts';
import { withFixtureBody } from './simulationFixture.ts';
import {
  advance,
  blockId,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  fixtureActorColumn,
  formatVersion,
  formatWorldOptions,
  inspect,
  prepareAudioContinuation,
  registry,
  scale,
  startRest,
} from './snapshotTestSupport.ts';
import { wearSlotsLookRegistry } from './wearSlotsLookFixture.ts';

it('round-trips an authored saved body and its nested kit through the save envelope', async () => {
  const baseBody = [...registry.furniture.values()].find((def) => def.corpse)!;
  const body = {
    ...baseBody,
    id: 'fixture_saved_corpse',
    corpse: { figure: baseBody.corpse!.figure, worn: ['jacket'] },
  };
  const content = { ...registry, furniture: new Map(registry.furniture).set(body.id, body) };
  const source = createRuntime(undefined, false, undefined, { registry: content });
  const { inventory } = source;
  inventory.furnish(
    { type: body.id, pos: [100, 3, 100], size: body.size, facing: 'n' },
    [{ type: 'bandage', count: 1, condition: 1 }],
    [],
    1,
  )!;
  const corpse = inventory.authoredBodyAt([100, 3, 100])!;
  const garment = Object.values(corpse.worn!)[0]!;
  expect(garment.pockets!.flat()).toHaveLength(1);
  const saved = capture(source);
  const decoded = await decodeSave(await encodeFixture(saved), {
    version: formatVersion,
    contentLookup: (...query) => registryContentLookup(content, ...query),
  });
  const restored = Inventory.restoreState(content, decoded.snapshot.character.inventory);
  expect(restored.deadBodies.get(corpse.id)!.worn).toEqual(corpse.worn);
  expect(restored.itemByUid(garment.uid)).toEqual(garment);
  expect(restored.snapshotState()).toEqual(saved.character.inventory);
});

// The envelope is put together from the payload's text rather than written over again.
it('writes a save file that is the canonical JSON of what it holds', async () => {
  const written = gunzipSync(await encodeFixture(capture(createRuntime()))).toString('utf8');
  expect(written).toBe(canonicalJson(JSON.parse(written), { acceptTaggedNegativeZero: true }));
});

// Bounds the decompressed envelope, which tracks saved-state growth; compression would hide it.
const TEN_HOUR_SAVE_BUDGET_BYTES = 5 * 1024 * 1024;
// biome-ignore lint/style/noProcessEnv: timings print only under the bench script.
const benchmarking = process.env.SKELLY_BENCH === '1';
// biome-ignore lint/style/noProcessEnv: distinguish local measurements from the named CI runner.
const measurementRunner = process.env.GITHUB_ACTIONS === 'true' ? 'ubuntu-latest' : 'local';

const editBudgetChunk = (runtime: ReturnType<typeof createRuntime>, cx: number, cy: number, cz: number): void => {
  for (let cell = 0; cell < 8; cell++) {
    const x = cx * CHUNK + 4 + cell;
    const y = cy * CHUNK + 4;
    const z = cz * CHUNK + 6;
    const current = runtime.world.getBlock(x, y, z);
    runtime.world.setBlock(x, y, z, current === blockId('planks') ? blockId('dirt') : blockId('planks'));
  }
};

// A fixed edited area, not the default view radius: the budget stays comparable when the
// default is retuned. The 25%-edited / 8-cells-per-edited-chunk load is an explicit
// high-side stress assumption.
const applyBudgetWorldEdits = (runtime: ReturnType<typeof createRuntime>) => {
  const radiusChunks = chunksFor(scale, 96);
  const centerX = toChunk(Math.floor(runtime.site.spawn.pos[0] / scale.blockSize));
  const centerZ = toChunk(Math.floor(runtime.site.spawn.pos[2] / scale.blockSize));
  const visitedChunks = (radiusChunks * 2 + 1) ** 2 * (scale.maxCy - scale.minCy + 1);
  let ordinal = 0;
  let editedChunks = 0;
  // One edited vertical layer in four, 8 block changes each.
  for (let cz = centerZ - radiusChunks; cz <= centerZ + radiusChunks; cz++) {
    for (let cx = centerX - radiusChunks; cx <= centerX + radiusChunks; cx++) {
      runtime.session.onColumn(cx, cz, runtime.site);
      for (let cy = scale.minCy; cy <= scale.maxCy; cy++) {
        const editThisChunk = ordinal % 4 === 0;
        ordinal += 1;
        if (!editThisChunk) {
          continue;
        }
        editedChunks += 1;
        editBudgetChunk(runtime, cx, cy, cz);
      }
    }
  }
  return { visitedChunks, editedChunks };
};

// One full floor pile per fixture building each game hour over the ten-hour scenario.
// PILE_GRID is 8x6 and duct_tape is a real 1x1 non-stackable content item.
const applyBudgetPiles = (runtime: ReturnType<typeof createRuntime>) => {
  const baselinePileCount = runtime.inventory.piles.size;
  const baselinePileItems = [...runtime.inventory.piles.values()].reduce((sum, pile) => sum + pile.items.length, 0);
  const pileCount = 10 * runtime.site.placements.length;
  const pileCapacity = PILE_GRID.w * PILE_GRID.h;
  const centerX = toChunk(Math.floor(runtime.site.spawn.pos[0] / scale.blockSize));
  const centerZ = toChunk(Math.floor(runtime.site.spawn.pos[2] / scale.blockSize));
  const pileY = Math.floor(runtime.site.spawn.pos[1] / scale.blockSize);
  let addedItems = 0;
  for (let index = 0; index < pileCount; index++) {
    const pos: [number, number, number] = [
      centerX * CHUNK + 4 + (index % 10) * 2,
      pileY,
      centerZ * CHUNK + 4 + Math.floor(index / 10) * 2,
    ];
    for (let cell = 0; cell < pileCapacity; cell++) {
      const added = runtime.inventory.add(runtime.inventory.create('duct_tape'), {
        kind: 'pile',
        pos,
        at: { x: cell % PILE_GRID.w, y: Math.floor(cell / PILE_GRID.w), rotated: false },
      });
      addedItems += Number(added);
    }
  }
  return { baselinePileCount, baselinePileItems, pileCount, pileCapacity, addedItems };
};

// Exercise idempotent column arrival; one group marker can own several live actors.
const touchBudgetFurnitureAndActors = (runtime: ReturnType<typeof createRuntime>) => {
  const touchedContainers = [...runtime.entities.all].filter((entity) => entity.pockets);
  for (const entity of touchedContainers) {
    runtime.entities.markSearched(entity);
  }
  return {
    touchedContainers: touchedContainers.length,
    spawned: runtime.spawner.snapshotState().length,
    alive: runtime.actors.store.size,
  };
};

const setBudgetClock = (runtime: ReturnType<typeof createRuntime>): void => {
  runtime.sim.setDebugCalendarTime(runtime.sim.clock.start + 4500 * runtime.sim.clock.ratio);
};

const lightCandleWithOffHandMatches = (runtime: ReturnType<typeof createRuntime>) => {
  const pos: import('@skelly/engine/internal/core/coords.ts').Vec3 = [...runtime.session.body.pos];
  const backpack = runtime.inventory.hands.right!;
  if (!runtime.inventory.move(backpack, { kind: 'pile', pos }).ok) {
    throw new Error('Could not clear the right hand for the light fixture');
  }
  const flashlight = runtime.inventory.hands.left!;
  const flashlightReason = runtime.survival.use(flashlight);
  if (flashlightReason || !runtime.inventory.move(flashlight, { kind: 'pile', pos }).ok) {
    throw new Error(flashlightReason ?? 'Could not clear the left hand for the light fixture');
  }
  const candle = runtime.inventory.create('candle');
  if (!runtime.inventory.add(candle, { kind: 'hand', side: 'right' })) {
    throw new Error('Could not place the candle in hand');
  }
  const matches = runtime.inventory.create('matches');
  if (!runtime.inventory.add(matches, { kind: 'hand', side: 'left' })) {
    throw new Error('Could not place the matches in hand');
  }
  const candleReason = runtime.survival.use(candle);
  if (candleReason) {
    throw new Error(candleReason);
  }
  return candle;
};

it('a doused candle keeps its remaining burn through save and relighting', async () => {
  const source = createRuntime();
  const candle = lightCandleWithOffHandMatches(source);
  const duration = registry.items.get('candle')!.light!.burnTimeGameHours!;
  source.sim.setDebugCalendarTime(source.sim.calendar + duration / 2);
  source.sim.scheduler.advance(1);
  expect(candle.on).toBe(true);
  const remaining = candle.burnRemainingGameSeconds!;
  expect(remaining).toBeGreaterThan(0);
  expect(source.survival.use(candle)).toBeUndefined();
  expect(candle.on).toBe(false);
  expect(candle.litAtGameTimestamp).toBeUndefined();

  const decoded = await decodeSave(await encodeFixture(capture(source)), { version: formatVersion, contentLookup });
  const loaded = createRuntime(decoded.snapshot);
  const restored = loaded.inventory.itemByUid(candle.uid)!;
  expect(restored.on).toBe(false);
  expect(restored.burnRemainingGameSeconds).toBeCloseTo(remaining, 9);
  expect(restored.litAtGameTimestamp).toBeUndefined();
  expect(loaded.survival.use(restored)).toBeUndefined();
  expect(restored.on).toBe(true);
  expect(restored.litAtGameTimestamp).toBe(loaded.sim.calendar);
  expect(restored.burnRemainingGameSeconds).toBeCloseTo(remaining, 9);
});

it('a lit light saves its active ignition time and remaining burn', async () => {
  const source = createRuntime();
  const candle = lightCandleWithOffHandMatches(source);

  const decoded = await decodeSave(await encodeFixture(capture(source)), { version: formatVersion, contentLookup });
  const loaded = createRuntime(decoded.snapshot);
  expect(loaded.inventory.itemByUid(candle.uid)).toMatchObject({
    on: true,
    burnRemainingGameSeconds: candle.burnRemainingGameSeconds,
    litAtGameTimestamp: source.sim.calendar,
  });
});

it('the save codec preserves coordinate-free item and furniture pile pockets alongside floor grids', async () => {
  const container = {
    stockpile: true as const,
    accepts: ['fixture_saved_stock'],
    maxCount: 4,
    pockets: [{ layout: 'pile' as const, handlingSimSeconds: simSeconds(1) }],
  };
  const material = { ...registry.items.get('duct_tape')!, id: 'fixture_saved_stock', stack: 4, stockpileStack: 4 };
  const bag = {
    id: 'fixture_saved_bag',
    workInProgress: false,
    name: 'Fixture pile bag',
    category: 'tool' as const,
    weight: 1,
    size: [1, 1] as [number, number],
    container,
  };
  const furniture = {
    ...registry.furniture.get('board_stack')!,
    id: 'fixture_saved_pile',
    stockAppearance: undefined,
    container,
  };
  const content = {
    ...registry,
    items: new Map(registry.items).set(material.id, material).set(bag.id, bag),
    furniture: new Map(registry.furniture).set(furniture.id, furniture),
  };
  const source = createRuntime(undefined, false, undefined, { registry: content });
  const { inventory } = source;
  const owner = inventory.create(bag.id);
  expect(inventory.add(owner, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const entity = inventory.furnish({ type: furniture.id, pos: [30, 0, 30], size: [...furniture.size], facing: 'n' })!;
  expect(entity).toBeDefined();
  inventory.entities.markSearched(entity);
  expect(inventory.add(inventory.create(material.id, 2), { kind: 'pocket', owner, pocket: 0 })).toBe(true);
  expect(inventory.add(inventory.create(material.id, 2), { kind: 'furniture', entity, pocket: 0 })).toBe(true);
  const snapshot = capture(source);
  const decoded = await decodeSave(await encodeFixture(snapshot), {
    version: formatVersion,
    contentLookup: (...query) => registryContentLookup(content, ...query),
  });
  expect(decoded.snapshot.character.inventory).toEqual(snapshot.character.inventory);
  const restored = createRuntime(decoded.snapshot, false, undefined, { registry: content });
  expect(restored.inventory.itemByUid(owner.uid)!.pockets).toEqual(owner.pockets);
  expect(restored.inventory.entities.byUid(entity.uid)!.pockets).toEqual(entity.pockets);
  expect(Object.keys(owner.pockets![0]![0]!)).toEqual(['item']);
  expect(Object.keys(entity.pockets![0]![0]!)).toEqual(['item']);
  expect(restored.inventory.pileAt([0, 0, 0])!.items[0]).toMatchObject({ x: 0, y: 0, rotated: false });
});

it("a hit's acute pain and a painkiller dose under way survive the save codec", async () => {
  // The test's own painkiller and body tuning on the base world, so the round trip never leans on base content's.
  const fixture = buildRegistry([
    {
      source: 'painkiller-fixture',
      data: {
        items: [
          {
            id: 'fixture_pill',
            name: 'Fixture pill',
            category: 'medical',
            weight: 1,
            size: [1, 1],
            analgesic: {
              takeSimSeconds: 2,
              reliefPerDose: 1,
              maxRelief: 1,
              onsetGameMinutes: 30,
              peakGameMinutes: 120,
              fadeGameMinutes: 60,
            },
          },
        ],
      },
    },
  ]);
  expect(fixture.issues).toEqual([]);
  const pill = fixture.registry.items.get('fixture_pill')!;
  const content = withFixtureBody({ ...registry, items: new Map(registry.items).set(pill.id, pill) });
  const source = createRuntime(undefined, false, undefined, { registry: content });
  source.sim.body.impact(10, 'leftArm', { kind: 'cut' });
  source.sim.body.takeAnalgesic(pill.id);
  source.sim.body.advance(0, true, 60);
  const saved = source.sim.body.snapshotState().pain;
  expect(saved.acute).toBeGreaterThan(0);
  expect(saved.doses).toHaveLength(1);
  expect(saved.doses[0]!.elapsedGameSeconds).toBeGreaterThan(0);

  const decoded = await decodeSave(await encodeFixture(capture(source)), {
    version: formatVersion,
    contentLookup: (...query) => registryContentLookup(content, ...query),
  });
  expect(
    createRuntime(decoded.snapshot, false, undefined, { registry: content }).sim.body.snapshotState().pain,
  ).toEqual(saved);
});

it('requires a finite nonnegative saved depletion delay at codec admission', async () => {
  const saved = structuredClone(capture(createRuntime()));
  const pool = registry.body.get('player')!.resources.exertion;
  saved.character.progression.pools[pool]!.depletionDelayRemainingSimSeconds = -1;
  await expect(encodeFixture(saved)).rejects.toThrow('depletionDelayRemainingSimSeconds');
  const envelope = parseEnvelope(await encodeFixture(capture(createRuntime())));
  const { pools } = getObject(getObject(getObject(envelope.payload).character).progression);
  Reflect.deleteProperty(getObject(getObject(pools)[pool]), 'depletionDelayRemainingSimSeconds');
  await expect(decodeSave(await sealEnvelope(envelope), { version: formatVersion, contentLookup })).rejects.toThrow(
    'depletionDelayRemainingSimSeconds',
  );
});

it('refuses a restored actor missing its required body pool instead of refilling it', async () => {
  const saved = structuredClone(capture(createRuntime()));
  delete saved.character.progression.pools[registry.body.get('player')!.resources.exertion];
  const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
  expect(() => createRuntime(decoded.snapshot)).toThrow('missing its body resource');
});

it('a declared non-melee kind keeps its exposure threshold, accumulated damage and tail through the save codec', async () => {
  const kind = 'fixture_exposure_kind';
  const fixture = withFixtureBody(registry);
  const content = {
    ...fixture,
    damageKinds: new Map(fixture.damageKinds).set(kind, { id: kind, class: 'non-melee' as const }),
    body: new Map([...fixture.body].map(([id, body]) => [id, bodyWithFixtureKind(body, kind)])),
  };
  const source = createRuntime(undefined, false, undefined, { registry: content });
  source.sim.hit(1, 'fixture glob', 'leftArm', { kind });
  source.sim.frame(simSeconds(0.25));
  const exposure = source.sim.exposures.snapshotState();
  expect(exposure.exposures).toHaveLength(1);
  expect(exposure.exposures[0]!.damage).toBeGreaterThan(1);
  const bytes = await encodeFixture(capture(source));
  await expect(
    decodeSave(bytes, {
      version: formatVersion,
      contentLookup: (...query) =>
        query[0] === 'damageKind' ? contentLookup(...query) : registryContentLookup(content, ...query),
    }),
  ).rejects.toThrow(`Unknown damageKind content id "${kind}"`);
  const decoded = await decodeSave(bytes, {
    version: formatVersion,
    contentLookup: (...query) => registryContentLookup(content, ...query),
  });
  const restored = createRuntime(decoded.snapshot, false, undefined, { registry: content });
  expect(restored.sim.exposures.snapshotState()).toEqual(exposure);
  restored.sim.paused = false;
  for (const runtime of [source, restored]) {
    runtime.sim.frame(simSeconds(0.25));
  }
  expect(restored.sim.exposures.snapshotState()).toEqual(source.sim.exposures.snapshotState());
  expect(restored.sim.body.snapshotState()).toEqual(source.sim.body.snapshotState());
});

it('admitted unfamiliar and prototype-named wear slots round-trip occupied, broken and populated equipment', async () => {
  const containerSlot = '__proto__';
  const slots = ['fixture_saved_sash', 'constructor', containerSlot];
  const content = wearSlotsLookRegistry([
    {
      source: 'saved-wear-slots-fixture.json',
      data: {
        wearSlots: [...slots, 'fixture_empty_slot'].map((id) => ({
          id,
          label: `Fixture ${id}`,
          attachmentFrames: ['clothing_body'],
          inventory: { visibility: 'occupied', order: 0 },
          selfView: 'frame',
        })),
        items: [
          ...slots.map((slot) => ({
            id: `fixture_item_${slot}`,
            workInProgress: false,
            name: `Fixture ${slot}`,
            category: 'clothing',
            weight: 1,
            size: [1, 1],
            wearable: { slot, encumbrance: 0, protects: { blunt: 0.5 } },
            container: { pockets: [{ grid: [2, 2], handlingSimSeconds: 1 }] },
          })),
          {
            id: 'fixture_saved_stock',
            name: 'Fixture stock',
            workInProgress: false,
            category: 'tool',
            weight: 1,
            size: [1, 1],
          },
        ],
      },
    },
  ]);
  const source = createRuntime(undefined, false, undefined, { registry: content });
  const { inventory } = source;
  expect(Object.getPrototypeOf(inventory.worn)).toBeNull();
  expect(inventory.worn.constructor).toBeUndefined();
  expect(inventory.worn[containerSlot]).toBeUndefined();
  expect(inventory.move(inventory.hands.right!, { kind: 'pile', pos: [...source.player.body.pos] }).ok).toBe(true);
  for (const slot of slots) {
    const item = inventory.create(`fixture_item_${slot}`);
    expect(inventory.add(item, { kind: 'hand', side: 'right' })).toBe(true);
    expect(inventory.move(item, { kind: 'worn' }).ok).toBe(true);
  }
  const authored = inventory.create('fixture_survey_pack');
  expect(inventory.add(authored, { kind: 'hand', side: 'right' })).toBe(true);
  expect(inventory.move(authored, { kind: 'worn' }).ok).toBe(true);
  const armour = inventory.worn.fixture_saved_sash!;
  expect(inventory.changeCondition(armour.uid, -1)).toBe(true);
  const container = inventory.worn[containerSlot]!;
  const stock = inventory.create('fixture_saved_stock');
  expect(inventory.add(stock, { kind: 'pocket', owner: container, pocket: 0 })).toBe(true);
  const saved = capture(source);
  const bytes = await encodeFixture(saved);
  const decoded = await decodeSave(bytes, {
    version: formatVersion,
    contentLookup: (...query) => registryContentLookup(content, ...query),
  });
  const restored = Inventory.restoreState(content, decoded.snapshot.character.inventory);
  expect(restored.snapshotState()).toEqual(saved.character.inventory);
  expect(Object.getPrototypeOf(restored.worn)).toBeNull();
  for (const slot of slots) {
    expect(Object.hasOwn(decoded.snapshot.character.inventory.worn, slot)).toBe(true);
    expect(restored.worn[slot]?.type).toBe(`fixture_item_${slot}`);
  }
  expect(restored.worn.fixture_carry_bay?.uid).toBe(authored.uid);
  expect(restored.worn.fixture_saved_sash?.condition).toBe(0);
  expect(restored.worn[containerSlot]?.pockets?.[0]?.[0]?.item.uid).toBe(stock.uid);
  expect(restored.worn.fixture_empty_slot).toBeUndefined();
  expect(restored.worn.toString).toBeUndefined();
});

it.each(['unknown slot', 'mismatched occupant', 'missing sling'] as const)(
  'strict save lookup refuses worn equipment with %s at its snapshot path',
  async (defect) => {
    const source = createRuntime();
    const saved = structuredClone(capture(source));
    let slot: string;
    if (defect === 'missing sling') {
      const gun = source.inventory.create('pump_shotgun');
      source.inventory.fitSlot(gun, SLING_SLOT, source.inventory.create('weapon_sling'));
      expect(source.inventory.add(gun, { kind: 'worn' })).toBe(true);
      Object.assign(saved, structuredClone(capture(source)));
      [slot] = Object.entries(saved.character.inventory.worn).find(([, item]) => item?.uid === gun.uid)!;
      delete saved.character.inventory.worn[slot]!.slots![SLING_SLOT];
    } else {
      const occupant = saved.character.inventory.hands.right!;
      const intendedSlot = registry.items.get(occupant.type)!.wearable!.slot;
      const otherWearable = [...registry.items.values()].find(
        (item) => item.wearable && item.wearable.slot !== intendedSlot,
      )!;
      slot = defect === 'unknown slot' ? 'fixture_unknown_slot' : otherWearable.wearable!.slot;
      saved.character.inventory.worn = { [slot]: occupant };
      Reflect.deleteProperty(saved.character.inventory.hands, 'right');
    }
    const bytes = await encodeFixture(saved);
    await expect(decodeSave(bytes, { version: formatVersion, contentLookup })).rejects.toThrow(
      `character.inventory.worn.${slot}`,
    );
  },
);

it('worn save keys must follow content ID syntax before registry lookup', async () => {
  const saved = structuredClone(capture(createRuntime()));
  saved.character.inventory.worn = { 'invalid-slot': saved.character.inventory.hands.right! };
  Reflect.deleteProperty(saved.character.inventory.hands, 'right');
  await expect(encodeFixture(saved)).rejects.toThrow('snapshot.character.inventory.worn.invalid-slot');
});

// Built at collection: a full content build inside the case made its time limit depend on host load.
const vestFixture = buildRegistry([
  ...startupContentSources(),
  {
    source: 'vest-fixture.json',
    data: {
      items: [
        {
          id: 'fixture_save_vest',
          name: 'Fixture vest',
          category: 'clothing',
          weight: 1,
          size: [1, 1],
          wearable: { slot: 'vest', encumbrance: 0 },
        },
      ],
    },
  },
]);

it('restoring a left character ignores a fresh right choice and retains the physical inventory slots, including shoulder and vest', async () => {
  const fixture = vestFixture;
  expect(fixture.issues).toEqual([]);
  const content = fixture.registry;
  const source = createRuntime(undefined, 'left', undefined, { registry: content });
  expect(source.inventory.add(source.inventory.create('fixture_save_vest'), { kind: 'worn' })).toBe(true);
  const shotgun = source.inventory.create('pump_shotgun');
  source.inventory.fitSlot(shotgun, SLING_SLOT, source.inventory.create('weapon_sling'));
  if (!source.inventory.add(shotgun, { kind: 'worn' })) {
    throw new Error('Could not sling the shotgun for the shoulder fixture');
  }
  const saved = capture(source);
  const decoded = await decodeSave(await encodeFixture(saved), {
    version: formatVersion,
    contentLookup: (...query) => registryContentLookup(content, ...query),
  });
  const restored = createRuntime(decoded.snapshot, 'right', undefined, { registry: content });
  expect(restored.session.character.handedness).toBe('left');
  expect(restored.inventory.character).toBe(restored.session.character);
  expect(restored.inventory.snapshotState()).toEqual(saved.character.inventory);
  expect(restored.inventory.worn.shoulder?.slots?.[SLING_SLOT]).toBeDefined();
  expect(restored.inventory.worn.vest?.type).toBe('fixture_save_vest');
});

it.each([undefined, 'ambidextrous'])(
  'the save encoder refuses handedness %s rather than inventing character identity',
  async (handedness) => {
    const saved = structuredClone(capture(createRuntime()));
    Reflect.set(saved.character.progression, 'handedness', handedness);
    await expect(encodeFixture(saved)).rejects.toThrow();
  },
);

it('a door lock survives the save codec and fresh native entity owner, independently of the source object', async () => {
  const source = createRuntime();
  const definition = [...registry.furniture.values()].find((entity) => entity.door)!;
  const door = source.entities.add({
    type: definition.id,
    pos: [source.player.body.pos[0] + 8, source.player.body.pos[1], source.player.body.pos[2]],
    size: definition.size,
    facing: 'n',
    lock: { id: 'test_shed', locked: true },
  })!;
  expect(door).toBeDefined();
  const snapshot = capture(source);
  expect(source.entities.setLocked(door, false, ['test_shed'])).toBeUndefined();
  const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
  const loaded = createRuntime(decoded.snapshot);
  const restored = loaded.entities.byUid(door.uid)!;
  expect(restored.lock).toEqual({ id: 'test_shed', locked: true });
  expect(loaded.entities.setOpen(restored, true)).toBe(coreMessage(registry, 'locked'));
  expect(loaded.entities.setLocked(restored, false, ['test_shed'])).toBeUndefined();
  expect(loaded.entities.setOpen(restored, true)).toBeUndefined();
});

const jsonCanonical = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(jsonCanonical).join(',')}]`;
  }
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${jsonCanonical(object[key])}`).join(',')}}`;
};
const sealEnvelope = async (envelope: Record<string, unknown>, preserveLength = false): Promise<Uint8Array> => {
  const { payload } = envelope;
  const payloadBytes = new TextEncoder().encode(jsonCanonical(payload));
  if (!preserveLength) {
    envelope.payloadByteLength = payloadBytes.byteLength;
  }
  const digest = await crypto.subtle.digest('SHA-256', payloadBytes.slice().buffer as ArrayBuffer);
  envelope.checksum = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return gzipSync(jsonCanonical(envelope));
};
const parseEnvelope = (bytes: Uint8Array): Record<string, unknown> =>
  JSON.parse(gunzipSync(bytes).toString('utf8')) as Record<string, unknown>;
const getObject = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
const reverseObjectKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(reverseObjectKeys);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, child]) => [key, reverseObjectKeys(child)]),
  );
};
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: recursive matcher explicitly checks every primitive with Object.is.
const assertNumbersObjectIs = (expected: unknown, actual: unknown, path = '$'): void => {
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Object.is(actual, expected)) {
      throw new Error(`Number differs at ${path}`);
    }
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      throw new Error(`Array differs at ${path}`);
    }
    for (const [index, value] of expected.entries()) {
      assertNumbersObjectIs(value, actual[index], `${path}[${index}]`);
    }
    return;
  }
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
      throw new Error(`Object differs at ${path}`);
    }
    const left = Object.keys(expected).sort();
    const right = Object.keys(actual).sort();
    if (left.join('\\u0000') !== right.join('\\u0000')) {
      throw new Error(`Object keys differ at ${path}`);
    }
    for (const key of left) {
      assertNumbersObjectIs(
        (expected as Record<string, unknown>)[key],
        (actual as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
    }
    return;
  }
  if (!Object.is(actual, expected)) {
    throw new Error(`Value differs at ${path}`);
  }
};

describe('canonical save format', () => {
  it('round-trips a hesitating and refused actor through the save envelope', async () => {
    const source = capture(createRuntime());
    const hesitation = structuredClone(source);
    const hesitating = hesitation.world.actors.actors[0]!.actor;
    hesitating.agent!.mode = 'hesitate';
    hesitating.chaseStance = false;
    hesitating.agent!.hesitationFrom = 'idle';
    const refused = structuredClone(source);
    const refusing = refused.world.actors.actors[0]!.actor;
    refusing.agent!.refusedAt = 1;
    refusing.agent!.leanTarget = [1, 2, 3];

    const roundTrips = await Promise.all(
      [hesitation, refused].map(async (snapshot) => ({
        snapshot,
        decoded: await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup }),
      })),
    );
    for (const { snapshot, decoded } of roundTrips) {
      expect(decoded.snapshot.world.actors.actors[0]!.actor).toEqual(snapshot.world.actors.actors[0]!.actor);
    }
  });

  it('yields a saved carried root before reading world-owned item roots', () => {
    const carried = { uid: 1, type: 'rag', count: 1, condition: 1 };
    const state = {
      nextItemUid: 2,
      hands: { right: carried },
      worn: {},
      get deadBodies() {
        throw new Error('Saved carried lookup enumerated world bodies');
      },
      get piles() {
        throw new Error('Saved carried lookup enumerated world piles');
      },
      looted: [],
      quickbarOrigins: [],
      entities: {
        get entities() {
          throw new Error('Saved carried lookup enumerated world entities');
        },
      },
    } as unknown as InventoryState;
    expect(savedItemTree(state).next().value?.item).toBe(carried);
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: integration test couples save round-trip, tick advancement and single-contact restore.
  it('round-trips an active player swing and resolves its one pending hit after restore', async () => {
    const source = createRuntime();
    source.sim.frame(0.049);
    expect(source.sim.time).toBeCloseTo(0.049);
    for (const [id] of [...source.actors.store.entries()]) {
      source.actors.store.remove(id);
    }
    const id = source.actors.add(
      registry.actors.get('shambler')!,
      [source.player.body.pos[0] + 1, source.player.body.pos[1], source.player.body.pos[2]],
      [0, 0, 1],
    );
    const actor = source.actors.store.get(id)!;
    source.actors.setFrozen(true);
    const posed = posedHumanoidRegionBoxes(
      actorPoseInputFor(actor, id, { blockSize: scale.blockSize, actorFigureFiles: stackActorFigureFiles(registry) }),
    );
    const { center } = posed.head.find((box) => box.bone === 'head')!;
    const origin: import('@skelly/engine/internal/core/coords.ts').Vec3 = [
      source.player.body.pos[0],
      source.player.body.pos[1] + PLAYER.eye / scale.blockSize,
      source.player.body.pos[2],
    ];
    const delta: import('@skelly/engine/internal/core/coords.ts').Vec3 = [
      center[0] - origin[0],
      center[1] - origin[1],
      center[2] - origin[2],
    ];
    const length = Math.hypot(...delta);
    const direction = delta.map((value) => value / length) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    const contentWeapon = [...registry.items.values()].find((item) => item.weapon?.melee)?.weapon?.melee;
    expect(contentWeapon).toBeDefined();
    const weapon: MeleeWeapon = meleeWeaponFromContent(contentWeapon!);
    const weaponWithContentFields = {
      ...weapon,
      cooldownSimSeconds: weapon.cooldown,
      wearPerHit: 0.1,
    };
    expect(source.actors.aimAt(origin, direction, weapon)?.inReach).toBe(true);
    const hands = {
      right: source.inventory.hands.right?.uid ?? null,
      left: source.inventory.hands.left?.uid ?? null,
    };
    expect(
      startPlayerMelee(
        source.session.playerCombat,
        source.sim.needs,
        {
          origin,
          direction,
          weapon: weaponWithContentFields,
          profile: 'blunt',
          hand: 'right',
          twoHanded: false,
          hands,
        },
        source.sim.body,
      ),
    ).toBe('started');
    const initialHealth = actor.regions.head!;
    const action = source.session.playerCombat.activeMeleeAction!;
    const step = 1 / 60;
    const contactTick = Math.ceil(action.contactAt / step);
    const endTick = Math.ceil(action.cooldown / step) + 3;
    expect(contactTick).toBeGreaterThan(0);
    const snapshot = capture(source);
    const bytes = await encodeFixture(snapshot);
    const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
    expect(decoded.snapshot.character.playerCombat.meleeAction).toEqual(snapshot.character.playerCombat.meleeAction);
    const loaded = createRuntime(decoded.snapshot);
    loaded.actors.setFrozen(true);
    expect(loaded.session.playerCombat.activeMeleeAction?.elapsed).toBe(0);
    expect(loaded.session.playerCombat.activeMeleeAction?.weapon).toEqual(weapon);

    let restoredContactHealth: number | undefined;
    for (const runtime of [source, loaded]) {
      const held = {
        right: runtime.inventory.hands.right?.uid ?? null,
        left: runtime.inventory.hands.left?.uid ?? null,
      };
      for (let tick = 1; tick < contactTick; tick++) {
        runtime.session.playerCombat.tick(step, held);
        runtime.actors.tick(step, tick * step, held);
        expect(runtime.actors.store.get(id)?.regions.head).toBe(initialHealth);
      }
      runtime.session.playerCombat.tick(step, held);
      runtime.actors.tick(step, contactTick * step, held);
      const contactHealth = runtime.actors.store.get(id)?.regions.head;
      expect(contactHealth).toBeDefined();
      expect(contactHealth!).toBeLessThan(initialHealth);
      if (restoredContactHealth === undefined) {
        restoredContactHealth = contactHealth;
      } else {
        expect(contactHealth).toBe(restoredContactHealth);
      }
      for (let tick = contactTick + 1; tick <= endTick; tick++) {
        runtime.session.playerCombat.tick(step, held);
        runtime.actors.tick(step, tick * step, held);
      }
      expect(runtime.actors.store.get(id)?.regions.head).toBe(restoredContactHealth);
    }
  });

  it('persists severed and damaged actor regions through encode, decode, and restore', async () => {
    const initial = createRuntime();
    const id = initial.actors.add(registry.actors.get('shambler')!, [3, 4, 5]);
    const damaged = structuredClone(capture(initial));
    const { regions } = damaged.world.actors.actors.find((entry) => entry.id === id)!.actor;
    regions.leftArm = 0;
    regions.head! /= 2;
    regions.torso! /= 2;
    const source = createRuntime(damaged);
    const actor = source.actors.store.get(id)!;
    expect(actor.regions).toEqual(regions);

    const snapshot = capture(source);
    const bytes = await encodeFixture(snapshot);
    const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot);
    const restored = loaded.actors.store.get(id)!;

    expect(restored.regions).not.toBe(actor.regions);
    expect(restored.regions).toEqual(actor.regions);
    expect(capture(loaded)).toEqual(decoded.snapshot);
  });

  it('preserves an authored site id through the save codec', async () => {
    const snapshot = capture(createRuntime());
    const bytes = await encodeSave(snapshot, {
      generation: 1,
      version: formatVersion,
      worldOptions: { ...formatWorldOptions, startId: 'lone_house', site: 'lone_house' },
    });
    const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
    expect(decoded.worldOptions.site).toBe('lone_house');
  });

  // An edited fixture column is encoded, restored, continued and canonically re-encoded.
  it('round-trips an edited fixture column byte-exactly and continues deterministically from restored bytes', async () => {
    const columns = [fixtureActorColumn] as const;
    let source = createRuntime(undefined, true, columns);
    expect(startRest(source, 'rest')).toBeUndefined();
    advance(source, 2);
    source.actors.add(registry.actors.get('shambler')!, source.player.body.pos);
    source = prepareAudioContinuation(source);
    const snapshot = capture(source);
    const bytes = await encodeFixture(snapshot);
    const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
    const wirePayload = getObject(parseEnvelope(bytes).payload);
    const wireWorld = getObject(wirePayload.world);
    expect(Object.keys(getObject(wireWorld.regions)).length).toBeGreaterThan(0);

    expect(decoded.generation).toBe(7);
    expect(decoded.worldOptions).toEqual({
      ...formatWorldOptions,
      seed: snapshot.character.simulation.seed,
      clock: snapshot.character.simulation.clock,
    });
    expect(decoded.snapshot).toEqual(snapshot);
    const loaded = createRuntime(decoded.snapshot, true, columns);
    expect(jsonCanonical(decoded.snapshot)).toBe(jsonCanonical(snapshot));
    advance(source, 1);
    advance(loaded, 1);
    expect(inspect(loaded)).toEqual(inspect(source));

    const interruptedSnapshot = structuredClone(capture(createRuntime(undefined, true, columns)));
    interruptedSnapshot.character.simulation.pendingInterrupt = 'format round-trip';
    const interruptedBytes = await encodeFixture(interruptedSnapshot);
    const interruptedDecoded = await decodeSave(interruptedBytes, { version: formatVersion, contentLookup });
    expect(interruptedDecoded.snapshot.character.simulation.pendingInterrupt).toBe('format round-trip');
    expect(interruptedDecoded.snapshot).toEqual(interruptedSnapshot);
    const interruptedLoaded = createRuntime(interruptedDecoded.snapshot, true, columns);
    expect(capture(interruptedLoaded).character.simulation.pendingInterrupt).toBe('format round-trip');

    const reversed = reverseObjectKeys(snapshot) as SaveSnapshot;
    expect(await encodeFixture(reversed)).toEqual(bytes);
  });

  it('checks a representative ten-hour fixture save and records its size and timings', async () => {
    const runtime = createRuntime(undefined, true);
    const worldStats = applyBudgetWorldEdits(runtime);
    const pileStats = applyBudgetPiles(runtime);
    const population = touchBudgetFurnitureAndActors(runtime);
    expect(worldStats.visitedChunks).toBeGreaterThan(0);
    expect(worldStats.editedChunks).toBeGreaterThan(0);
    expect(worldStats.editedChunks).toBeLessThan(worldStats.visitedChunks);
    expect(pileStats.pileCount).toBeGreaterThan(0);
    expect(pileStats.addedItems).toBe(pileStats.pileCount * pileStats.pileCapacity);
    expect(population.touchedContainers).toBeGreaterThan(0);
    expect(population.spawned).toBeGreaterThan(0);

    // 1:8 clock ratio makes 4,500 simulation seconds ten game hours. Advance
    // scheduler cursors without running the fixed-rate physics ticks.
    setBudgetClock(runtime);
    const snapshot = capture(runtime);
    expect(snapshot.world.columns.flatMap(({ chunks }) => chunks).length).toBeGreaterThanOrEqual(
      worldStats.editedChunks,
    );
    expect(snapshot.world.spawned.length).toBe(population.spawned);
    expect(snapshot.world.actors.actors.length).toBe(population.alive);
    expect(snapshot.character.inventory.piles.length).toBe(pileStats.pileCount + pileStats.baselinePileCount);
    expect(snapshot.character.inventory.piles.reduce((sum, pile) => sum + pile.items.length, 0)).toBe(
      pileStats.pileCount * pileStats.pileCapacity + pileStats.baselinePileItems,
    );
    expect(snapshot.character.inventory.entities.entities.filter((entity) => entity.searched).length).toBe(
      population.touchedContainers,
    );
    const encodeStarted = performance.now();
    const bytes = await encodeSave(snapshot, { generation: 1, worldOptions: formatWorldOptions });
    const encodeMs = performance.now() - encodeStarted;
    const inflatedBytes = gunzipSync(bytes).byteLength;
    expect(inflatedBytes).toBeLessThan(TEN_HOUR_SAVE_BUDGET_BYTES);

    const decodeStarted = performance.now();
    const decoded = await decodeSave(bytes, { contentLookup });
    const decodeMs = performance.now() - decodeStarted;
    const loadStarted = performance.now();
    const loaded = createRuntime(decoded.snapshot, true);
    const restoreMs = performance.now() - loadStarted;
    const loadMs = decodeMs + restoreMs;
    expect(capture(loaded)).toEqual(decoded.snapshot);
    if (!benchmarking) {
      return;
    }
    process.stdout.write(
      `SAVE_BUDGET_TEN_HOUR runner=${measurementRunner} visited=${worldStats.visitedChunks} edited=${worldStats.editedChunks} edits=${worldStats.editedChunks * 8} syntheticPiles=${pileStats.pileCount} totalPiles=${snapshot.character.inventory.piles.length} items=${pileStats.pileCount * pileStats.pileCapacity + pileStats.baselinePileItems} touchedContainers=${population.touchedContainers} spawnedKeys=${population.spawned} alive=${population.alive} size=${inflatedBytes} compressedSize=${bytes.byteLength} encodeMs=${encodeMs.toFixed(1)} decodeMs=${decodeMs.toFixed(1)} restoreMs=${restoreMs.toFixed(1)} loadMs=${loadMs.toFixed(1)}\n`,
    );
  });

  it('preserves signed zero, subnormals, the largest safe integer, and ordinary decimal values exactly', async () => {
    const snapshot = structuredClone(capture(createRuntime())) as SaveSnapshot;
    snapshot.character.player.yaw = -0;
    snapshot.character.progression.skills.crafting = -0;
    snapshot.character.progression.pools[registry.body.get('player')!.resources.exertion]!.amount = Number.MIN_VALUE;
    snapshot.character.simulation.needs.calories = 2.225_073_858_507_201e-308;
    snapshot.character.player.body.pos[0] = 0.1 + 0.2;
    snapshot.character.inventory.nextItemUid = Number.MAX_SAFE_INTEGER;
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    assertNumbersObjectIs(snapshot, decoded.snapshot);
    const loaded = createRuntime(decoded.snapshot).session.character;
    expect(Object.is(loaded.skills.crafting, -0)).toBe(true);

    await Promise.all(
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY].map(async (value) => {
        const invalid = structuredClone(snapshot);
        invalid.character.player.yaw = value;
        await expect(encodeFixture(invalid)).rejects.toThrow('snapshot.character.player.yaw');
      }),
    );
  });

  it('rejects user objects that collide with the reserved negative-zero tag', async () => {
    const snapshot = structuredClone(capture(createRuntime())) as SaveSnapshot;
    (snapshot.character.player as unknown as Record<string, unknown>).surprise = { [NEGATIVE_ZERO_TAG]: '-0' };
    await expect(encodeFixture(snapshot)).rejects.toThrow('Reserved number tag');
  });

  it('keeps the Git revision as diagnostic metadata, outside save compatibility', async () => {
    const snapshot = capture(createRuntime());
    const bytes = await encodeSave(snapshot, {
      generation: 1,
      version: formatVersion,
      buildRevision: 'saved-git-revision',
      worldOptions: formatWorldOptions,
    });
    const decoded = await decodeSave(bytes, {
      version: formatVersion,
      buildRevision: 'running-git-revision',
      contentLookup,
    });
    expect(decoded.versionIdentity.buildRevision).toBe('saved-git-revision');
    expect(decoded.versionIdentity.components.simulationHash).toBe(formatVersion.simulationHash);
  });

  it('refuses a tampered self-digest even when the components match the running identity', async () => {
    const bytes = await encodeFixture(capture(createRuntime()));
    const envelope = JSON.parse(gunzipSync(bytes).toString());
    envelope.versionIdentity.digest = '0'.repeat(64);
    await expect(decodeSave(await sealEnvelope(envelope), { version: formatVersion, contentLookup })).rejects.toThrow(
      'identity digest',
    );
  });

  it('refuses an exact version mismatch before content lookup and never mutates the input bytes', async () => {
    const bytes = await encodeSave(capture(createRuntime()), {
      generation: 1,
      version: formatVersion,
      buildRevision: 'saved-git-revision-aaaaaaaa',
      worldOptions: formatWorldOptions,
    });
    const original = bytes.slice();
    let lookups = 0;
    const otherVersion = { ...formatVersion, simulationHash: 'f'.repeat(64) };
    let mismatch: unknown;
    try {
      await decodeSave(bytes, {
        version: otherVersion,
        buildRevision: 'running-git-revision-bbbbbbbb',
        contentLookup: () => {
          lookups += 1;
          return true;
        },
      });
    } catch (error) {
      mismatch = error;
    }
    expect(lookups).toBe(0);
    expect(mismatch).toBeInstanceOf(Error);
    expect((mismatch as Error).message).toContain('Save version mismatch');
    expect((mismatch as Error).message).toContain('saved-git-revision-aaaaaaaa');
    expect((mismatch as Error).message).toContain('running-git-revision-bbbbbbbb');
    expect((mismatch as Error).message).toContain(formatVersion.simulationHash);
    expect((mismatch as Error).message).toContain(otherVersion.simulationHash);
    expect(bytes).toEqual(original);
  });

  it('identifies content-pack-only differences in the refusal message', async () => {
    const savedVersion = {
      ...formatVersion,
      contentPacks: formatVersion.contentPacks.map((pack) => ({ ...pack, canonicalHash: 'f'.repeat(64) })),
    };
    const bytes = await encodeSave(capture(createRuntime()), {
      generation: 1,
      version: savedVersion,
      buildRevision: 'saved-content-revision',
      worldOptions: formatWorldOptions,
    });
    let mismatch: unknown;
    try {
      await decodeSave(bytes, {
        version: formatVersion,
        buildRevision: 'running-content-revision',
        contentLookup: () => true,
      });
    } catch (error) {
      mismatch = error;
    }
    expect(mismatch).toBeInstanceOf(Error);
    expect(mismatch).toBeInstanceOf(SaveCompatibilityError);
    expect((mismatch as SaveCompatibilityError).differences).toEqual(
      savedVersion.contentPacks.map(({ id }) => ({ kind: 'different-mod', id })),
    );
    expect((mismatch as Error).message).toContain(formatVersion.simulationHash);
  });

  it('accepts saved legendary skills and rejects levels outside the character scale', async () => {
    const valid = await encodeFixture(capture(createRuntime()));
    const legendary = parseEnvelope(valid);
    const legendaryPayload = getObject(legendary.payload);
    const legendaryCharacter = getObject(legendaryPayload.character);
    const legendaryProgression = getObject(legendaryCharacter.progression);
    const legendarySkills = getObject(legendaryProgression.skills);
    const skill = Object.keys(legendarySkills)[0]!;
    legendarySkills[skill] = SKILL_LEVEL_LEGENDARY;
    const decoded = await decodeSave(await sealEnvelope(legendary), { version: formatVersion, contentLookup });
    expect(decoded.snapshot.character.progression.skills[skill]).toBe(SKILL_LEVEL_LEGENDARY);

    await Promise.all(
      [SKILL_LEVEL_LEGENDARY + 1, SKILL_LEVEL_MIN - 1].map(async (level) => {
        const envelope = parseEnvelope(valid);
        const invalidPayload = getObject(envelope.payload);
        const invalidCharacter = getObject(invalidPayload.character);
        const invalidProgression = getObject(invalidCharacter.progression);
        const invalidSkills = getObject(invalidProgression.skills);
        const invalidSkill = Object.keys(invalidSkills)[0]!;
        invalidSkills[invalidSkill] = level;
        await expect(
          decodeSave(await sealEnvelope(envelope), { version: formatVersion, contentLookup }),
        ).rejects.toThrow();
      }),
    );
  });

  it('rejects fuse state saved on a non-explosive item with the saved-fuse error', () => {
    expect(() =>
      restoreItem(registry, {
        uid: 1,
        type: 'school_backpack',
        count: 1,
        condition: 1,
        pinPulled: true,
        fuseRemainingSimSeconds: 1,
      }),
    ).toThrow('Invalid saved explosive pin or fuse');
  });

  it('refuses a record that inflates past the cap before inflating it fully', async () => {
    const maxPayloadBytes = 16;
    // Without its trailer the record only fails at the end of inflation, so reaching
    // that error means the size bound was not applied while streaming.
    const inflatesPastCap = gzipSync(new Uint8Array(4 * (maxPayloadBytes + 1024 * 1024))).subarray(0, -8);
    await expect(
      decodeSave(inflatesPastCap, { version: formatVersion, contentLookup, maxPayloadBytes }),
    ).rejects.toThrow('Save envelope exceeds configured limit');
  });

  it('rejects truncated, corrupted, non-canonical, over-limit, invalid-version, and malformed payloads', async () => {
    const valid = await encodeFixture(capture(createRuntime()));
    const malformed: {
      name: string;
      bytes: Promise<Uint8Array> | Uint8Array;
      options?: { maxPayloadBytes?: number };
      message: string;
    }[] = [];
    malformed.push({ name: 'truncated', bytes: valid.slice(0, -1), message: 'truncated' });
    const corrupted = valid.slice();
    corrupted[corrupted.length >> 1]! ^= 0xff;
    malformed.push({ name: 'corrupted', bytes: corrupted, message: 'Invalid or truncated compressed save' });
    malformed.push({ name: 'over limit', bytes: valid, options: { maxPayloadBytes: 16 }, message: 'configured limit' });
    malformed.push({
      name: 'noncanonical',
      bytes: gzipSync(` ${gunzipSync(valid).toString('utf8')}`),
      message: 'Non-canonical',
    });

    const badChecksum = parseEnvelope(valid);
    badChecksum.checksum = `${String(badChecksum.checksum)[0] === '0' ? '1' : '0'}${String(badChecksum.checksum).slice(1)}`;
    malformed.push({
      name: 'checksum',
      bytes: gzipSync(jsonCanonical(badChecksum)),
      message: 'checksum mismatch',
    });
    const badLength = parseEnvelope(valid);
    badLength.payloadByteLength = Number(badLength.payloadByteLength) + 1;
    malformed.push({ name: 'length', bytes: sealEnvelope(badLength, true), message: 'Payload length mismatch' });
    const badMagic = parseEnvelope(valid);
    badMagic.magic = 'NOT_A_SAVE';
    malformed.push({ name: 'magic', bytes: sealEnvelope(badMagic), message: 'Invalid value' });
    const badSchema = parseEnvelope(valid);
    badSchema.schemaVersion = formatVersion.schemaVersion - 1;
    malformed.push({ name: 'schema version', bytes: sealEnvelope(badSchema), message: 'schema mismatch' });

    const badRle = parseEnvelope(valid);
    const rlePayload = getObject(badRle.payload);
    const rleWorld = getObject(rlePayload.world);
    const rleRegions = Object.values(getObject(rleWorld.regions)) as Record<string, unknown>[];
    const rleChunks = rleRegions.find((region) => (region.chunks as unknown[]).length > 0)!.chunks as Record<
      string,
      unknown
    >[];
    const firstChunk = rleChunks[0]!;
    const firstRun = (firstChunk.runs as Record<string, unknown>[])[0]!;
    firstRun.id = (firstChunk.palette as unknown[]).length;
    malformed.push({ name: 'RLE', bytes: sealEnvelope(badRle), message: 'Malformed RLE run' });
    const firstSavedChunk = (envelope: Record<string, unknown>) => {
      const world = getObject(getObject(envelope.payload).world);
      const region = Object.values(getObject(world.regions)).find(
        (candidate) => (getObject(candidate).chunks as unknown[]).length > 0,
      );
      return (getObject(region).chunks as Record<string, unknown>[])[0]!;
    };
    const nonMaximalRle = parseEnvelope(valid);
    const nonMaximalRuns = firstSavedChunk(nonMaximalRle).runs as Record<string, unknown>[];
    const runIndex = nonMaximalRuns.findIndex(({ length }) => Number(length) > 1);
    const maximalRun = nonMaximalRuns[runIndex]!;
    const runStart = Number(maximalRun.start);
    const runLength = Number(maximalRun.length);
    nonMaximalRuns.splice(
      runIndex,
      1,
      { ...maximalRun, length: 1 },
      { ...maximalRun, start: runStart + 1, length: runLength - 1 },
    );
    malformed.push({ name: 'non-maximal RLE', bytes: sealEnvelope(nonMaximalRle), message: 'Non-maximal RLE runs' });
    const shortRle = parseEnvelope(valid);
    const shortRuns = firstSavedChunk(shortRle).runs as Record<string, unknown>[];
    getObject(shortRuns.at(-1)).length = Number(shortRuns.at(-1)!.length) - 1;
    malformed.push({ name: 'short RLE', bytes: sealEnvelope(shortRle), message: 'do not cover the chunk' });

    const duplicate = parseEnvelope(valid);
    const duplicatePayload = getObject(duplicate.payload);
    const duplicateCharacter = getObject(duplicatePayload.character);
    const duplicateInventory = getObject(duplicateCharacter.inventory);
    const hands = getObject(duplicateInventory.hands);
    getObject(hands.left).uid = getObject(hands.right).uid;
    malformed.push({ name: 'duplicate item ID', bytes: sealEnvelope(duplicate), message: 'Duplicate item id' });

    const unknownField = parseEnvelope(valid);
    const unknownPayload = getObject(unknownField.payload);
    const unknownCharacter = getObject(unknownPayload.character);
    getObject(unknownCharacter.player).surprise = true;
    malformed.push({ name: 'unknown field', bytes: sealEnvelope(unknownField), message: 'Unknown field' });
    const missingField = parseEnvelope(valid);
    const missingPayload = getObject(missingField.payload);
    const missingCharacter = getObject(missingPayload.character);
    Reflect.deleteProperty(getObject(missingCharacter.player), 'pitch');
    malformed.push({ name: 'missing field', bytes: sealEnvelope(missingField), message: 'Missing field' });
    const invalidRange = parseEnvelope(valid);
    const invalidPayload = getObject(invalidRange.payload);
    const invalidCharacter = getObject(invalidPayload.character);
    const invalidInventory = getObject(invalidCharacter.inventory);
    getObject(getObject(invalidInventory.hands).right).uid = 0;
    malformed.push({ name: 'invalid item ID range', bytes: sealEnvelope(invalidRange), message: 'Invalid number' });

    const unknownStart = parseEnvelope(valid);
    getObject(getObject(getObject(unknownStart.payload).world).options).startId = 'missing_fixture_start';
    malformed.push({ name: 'unknown start', bytes: sealEnvelope(unknownStart), message: 'Unknown start content id' });
    const unknownId = parseEnvelope(valid);
    const unknownIdPayload = getObject(unknownId.payload);
    const unknownIdCharacter = getObject(unknownIdPayload.character);
    const unknownInventory = getObject(unknownIdCharacter.inventory);
    getObject(getObject(unknownInventory.hands).right).type = 'not_a_real_item';
    malformed.push({ name: 'unknown content ID', bytes: sealEnvelope(unknownId), message: 'Unknown item content id' });
    const unknownSystem = parseEnvelope(valid);
    const unknownSystemPayload = getObject(unknownSystem.payload);
    const unknownSystemCharacter = getObject(unknownSystemPayload.character);
    const unknownSimulation = getObject(unknownSystemCharacter.simulation);
    const unknownScheduler = getObject(unknownSimulation.scheduler);
    (unknownScheduler.systems as Record<string, unknown>[])[0]!.id = 'missing_system';
    (unknownScheduler.registrations as string[])[0] = 'missing_system';
    malformed.push({
      name: 'unknown scheduler system',
      bytes: sealEnvelope(unknownSystem),
      message: 'Unknown scheduler content id',
    });
    const missingLadder = parseEnvelope(valid);
    const missingLadderPayload = getObject(missingLadder.payload);
    getObject(getObject(missingLadderPayload.character).player).ladder = {
      on: false,
      grabbedUid: getObject(missingLadderPayload.world).blockEntitiesNextUid,
    };
    malformed.push({
      name: 'missing grabbed ladder',
      bytes: sealEnvelope(missingLadder),
      message: 'Missing grabbed ladder',
    });

    await Promise.all(
      malformed.map(async (test) => {
        const bytes = await test.bytes;
        let rejection: unknown;
        try {
          await decodeSave(bytes, { version: formatVersion, contentLookup, ...test.options });
        } catch (error) {
          rejection = error;
        }
        expect(rejection, test.name).toBeInstanceOf(Error);
        expect((rejection as Error).message, test.name).toContain(test.message);
      }),
    );
  });
});
