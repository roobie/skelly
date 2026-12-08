import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { claimed } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, makeConfig } from '@skelly/engine/session';
import { fillText } from '@skelly/engine/text';
import { type BlockEntity, Chunk, createWorldSetup, makeScale, type Vec3, World } from '@skelly/engine/world';
import { cablePanel } from '@skelly/presentation/internal/ui/cablePanel.ts';
import { ChunkMeshes } from '@skelly/presentation/render';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

const content = startupContent();
const base = content.registry;
const config = { ...makeConfig(7, 16, content), site: 'testHouse' };
const house = createWorldSetup(config, new ChunkMeshes(config.scale.blockSize, base), quietMesherSource()).powerDevices;
const kindOf = (type: string) => base.powerDevices.get(base.furniture.get(type)!.power!.device)!.kind;
const generatorType = house.find(({ type }) => kindOf(type) === 'generator')!.type;
const lampType = house.find(({ type }) => base.furniture.get(type)!.power!.light)!.type;
const breakerType = house.find(({ type }) => kindOf(type) === 'switch')!.type;
const FLOODLIGHT = 'build_floodlight';
const CABLE = [...base.items.values()].find((def) => def.cable)!.id;
const SHORT_CABLE = 'fixture_short_cable';

// Two buildings beside the spawn: a plant with a generator, a breaker and a lamp, and a shed with only a lamp; and a lamp
// in the far corner of the yard, beyond the player's reach. Every piece is one cell, so a box gap counts whole cells;
// the short cable spans one cell's gap and no more.
const plant = { min: [2, 1, 3] as Vec3, max: [5, 4, 8] as Vec3 };
const shed = { min: [6, 1, 3] as Vec3, max: [9, 4, 8] as Vec3 };
const device = (type: string, pos: Vec3, grid: string, site?: typeof plant): PlacedPowerDevice => ({
  type,
  pos,
  grid,
  ...(site ? { site } : {}),
  entitySpec: { type, pos, size: [1, 1, 1], facing: 'n' },
});
const devices = [
  device(generatorType, [3, 1, 4], 'plant', plant),
  device(lampType, [3, 1, 6], 'plant', plant),
  device(lampType, [7, 1, 6], 'shed', shed),
  device(breakerType, [3, 1, 7], 'plant', plant),
  device(lampType, [14, 1, 14], 'yard'),
];
const [generator, plantLamp, shedLamp, breaker, farLamp] = devices as [
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
];
const cableText = claimed(base.ui, 'interface')!.screenText.cable;
const nameOf = (placed: PlacedPowerDevice) => base.furniture.get(placed.type)!.name;
const blockSize = 0.5;
const FLOOR = base.blockIds.get('concrete')!;
const cableDef = base.items.get(CABLE)!;
const registry = {
  ...base,
  furniture: new Map(
    [...base.furniture].map(([id, def]) => [id, { ...def, size: [1, 1, 1] as Vec3, shape: undefined }]),
  ),
  items: new Map([...base.items, [SHORT_CABLE, { ...cableDef, id: SHORT_CABLE, cable: { lengthMetres: blockSize } }]]),
};

/**
 * A builder's start: the floodlight's recipe, the skill it asks, and its inputs and every quality's tool at the feet,
 * so the build runs the way a player starts it.
 */
const builder = (() => {
  const recipe = base.recipes.get(FLOODLIGHT)!;
  const feet: Vec3 = [5, 1, 5];
  const tools = Object.keys(recipe.qualities).map(
    (quality) => [...base.items.values()].find((def) => (def.tool?.qualities[quality] ?? 0) > 0)!.id,
  );
  const inputs: { item: string; count: number }[] = [
    ...recipe.components.map((options) => options.find((option) => 'item' in option)!),
    ...tools.map((item) => ({ item, count: 1 })),
  ];
  const start = [...base.starts.values()][0]!;
  return {
    ...start,
    recipes: [FLOODLIGHT],
    skills: { ...recipe.skills },
    kit: inputs.map(({ item, count }, index) => ({
      id: `input_${index}`,
      item,
      count,
      destination: { kind: 'pile' as const, pos: feet },
    })),
  };
})();

/** A fixture step that must succeed for the case to mean anything; a refusal names the step. */
const arrange = (refusal: unknown, step: string) => {
  if (refusal !== undefined) {
    throw new Error(`Could not ${step}: ${JSON.stringify(refusal)}`);
  }
};

const fixture = (restore?: SaveSnapshot, start?: typeof builder) => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      chunk.set(x, 0, z, FLOOR);
    }
  }
  world.addChunk(chunk);
  const scale = makeScale(blockSize);
  const source = { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] };
  const session = createSession({
    registry: { ...registry, dayCycle: BASE_DAY_CYCLE },
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    terrainDestruction: { terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })), source },
    seed: 7,
    start: 43_200,
    ...(restore ? { restore } : {}),
    ...(start ? { startState: { def: start } } : {}),
    spawn: [5, 1, 5],
    ready: () => true,
    isSolid: (_x, y) => y === 0,
    isOpaque: () => false,
    powerDevices: devices,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  if (!restore) {
    for (const placed of devices) {
      session.inventory.furnishSpawn({ spec: placed.entitySpec!, loot: [] });
    }
  }
  session.sim.paused = false;
  const { power } = session;
  const piece = (placed: PlacedPowerDevice): BlockEntity => session.entities.atOrigin(placed.pos)!;
  const supply = (placed: PlacedPowerDevice) => power!.control(piece(placed))?.supply;
  const move = (placed: PlacedPowerDevice, to: Vec3) => {
    arrange(session.liftFurniture(piece(placed).uid), 'lift the piece');
    arrange(session.placeFurniture(to), 'set the piece down');
  };
  const holdCable = (type = CABLE) => {
    const cable = session.inventory.create(type);
    if (!session.inventory.add(cable, { kind: 'hand', side: 'right' })) {
      throw new Error('Could not hold fixture cable');
    }
    return cable;
  };
  const lay = (from: PlacedPowerDevice, to: PlacedPowerDevice, type = CABLE) => {
    const cable = holdCable(type);
    arrange(session.cableControl({ operation: 'payOut', entityUid: piece(from).uid, itemUid: cable.uid }), 'pay out');
    return { cable, refusal: session.cableControl({ operation: 'connect', entityUid: piece(to).uid }) };
  };
  /** Builds a floodlight by its recipe at `pos` and runs the work to its end. */
  const build = (pos: Vec3): BlockEntity => {
    arrange(session.crafting.place(FLOODLIGHT, { kind: 'entity', pos, facing: 'n' }), 'start the build');
    const work = [...session.inventory.items()].find(({ item }) => item.work?.kind === 'craft')!.item.work!;
    session.sim.scheduler.advance((work.duration - work.elapsed) / session.sim.clock.ratio + 1);
    return session.entities.atOrigin(pos)!;
  };
  return {
    session,
    power: power!,
    piece,
    supply,
    move,
    holdCable,
    lay,
    build,
    snapshot: () => session.snapshot({ worldId: 'cable-fixture', characterId: 'survivor' }),
  };
};

describe('placed consumers and cable', () => {
  it('wires a lamp into the grid of the building it is set down in', () => {
    const f = fixture();
    expect(f.supply(shedLamp)).toBe('noSupply');
    f.move(shedLamp, [4, 1, 7]);
    expect(f.supply(shedLamp)).toBe('powered');
  });

  it('supplies the grid a moved generator stands in, never the wiring it was placed on', () => {
    const f = fixture();
    expect(f.supply(plantLamp)).toBe('powered');
    f.move(generator, [8, 1, 4]);
    expect(f.supply(shedLamp)).toBe('powered');
    expect(f.supply(plantLamp)).toBe('noSupply');
    const { uid } = f.piece(generator);
    expect(f.session.powerControl(uid, false)).toBeUndefined();
    expect(f.session.powerControl(uid, true)).toBeUndefined();
    expect(f.supply(plantLamp)).toBe('noSupply');
  });

  it('shines a moved lamp from where it stands', () => {
    const f = fixture();
    f.move(plantLamp, [4, 1, 7]);
    // A lamp's emitter may sit above its cell, so the lamp is found by the body it shines from.
    const lit = f.power.lights();
    const moved = lit.find(({ body }) => body?.min.join() === '4,1,7');
    expect(moved?.pos.map(Math.floor).filter((_, axis) => axis !== 1)).toEqual([4, 7]);
    expect(lit.some(({ body }) => body?.min.join() === plantLamp.pos.join())).toBe(false);
  });

  it('feeds another building through a connected cable, and gives the same cable back when it is taken up', () => {
    const f = fixture();
    const { cable, refusal } = f.lay(generator, shedLamp);
    expect(refusal).toBeUndefined();
    expect(f.supply(shedLamp)).toBe('powered');
    expect(
      f.session.cableControl({ operation: 'takeUp', entityUid: f.piece(shedLamp).uid, itemUid: cable.uid }),
    ).toBeUndefined();
    expect(f.session.inventory.carriedByUid(cable.uid)).toBe(cable);
    expect(f.supply(shedLamp)).toBe('noSupply');
  });

  it('refuses to connect a cable that would not span the gap, leaving it paid out', () => {
    const f = fixture();
    const { refusal } = f.lay(generator, shedLamp, SHORT_CABLE);
    expect(refusal).toBe(coreMessage(registry, 'cableTooShort'));
    expect(f.power.payingOut()?.host).toBe(f.piece(generator));
    expect(f.supply(shedLamp)).toBe('noSupply');
  });

  it('carries power over a cable only while both its pieces stand within its length', () => {
    const f = fixture();
    f.move(generator, [5, 1, 6]);
    expect(f.lay(generator, shedLamp, SHORT_CABLE).refusal).toBeUndefined();
    expect(f.supply(shedLamp)).toBe('powered');
    f.move(generator, [4, 1, 6]);
    expect(f.supply(shedLamp)).toBe('noSupply');
    expect(f.power.cablesAt(f.piece(generator))[0]).toMatchObject({ connected: true, live: false });
  });

  it('refuses to take up a cable at its far piece once the pieces stand beyond its length', () => {
    const f = fixture();
    f.move(generator, [5, 1, 6]);
    const { cable } = f.lay(generator, shedLamp, SHORT_CABLE);
    f.move(generator, [4, 1, 6]);
    expect(f.session.cableControl({ operation: 'takeUp', entityUid: f.piece(shedLamp).uid, itemUid: cable.uid })).toBe(
      coreMessage(registry, 'cableTooShort'),
    );
    expect(f.power.cablesAt(f.piece(shedLamp))[0]?.item.uid).toBe(cable.uid);
  });

  it('keeps a connected cable and its link through a save', async () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot);
    expect(restored.supply(shedLamp)).toBe('powered');
    expect(restored.power.cablesAt(restored.piece(shedLamp))[0]?.item.uid).toBe(cable.uid);
  });

  it("drops a ruined piece's cable whole", () => {
    const f = fixture();
    const { cable } = f.lay(shedLamp, generator);
    const host = f.piece(shedLamp);
    const { durability } = registry.furniture.get(host.type)!.breach;
    expect(f.session.bashFurniture(host, bluntBlowLanding(registry, host.type, durability))).toBe('ruined');
    expect(f.session.inventory.locate(cable)?.kind).toBe('pile');
  });
  it('cuts what a lifted breaker fed, as if it were open, until it stands in its building again', () => {
    const f = fixture();
    expect(f.supply(plantLamp)).toBe('powered');
    expect(f.session.liftFurniture(f.piece(breaker).uid)).toBeUndefined();
    expect(f.supply(plantLamp)).toBe('noSupply');
    expect(f.session.placeFurniture(breaker.pos)).toBeUndefined();
    expect(f.supply(plantLamp)).toBe('powered');
  });

  it('wires a floodlight built in play into the building it stands in, where a cable can feed it', () => {
    const f = fixture(undefined, builder);
    const floodlight = f.build([7, 1, 4]);
    expect(f.power.control(floodlight)).toMatchObject({ enabled: true, supply: 'noSupply' });
    const cable = f.holdCable();
    expect(
      f.session.cableControl({ operation: 'payOut', entityUid: f.piece(generator).uid, itemUid: cable.uid }),
    ).toBeUndefined();
    expect(f.session.cableControl({ operation: 'connect', entityUid: floodlight.uid })).toBeUndefined();
    expect(f.power.control(floodlight)?.supply).toBe('powered');
    expect(f.supply(shedLamp)).toBe('powered');
  });

  it("keeps a built floodlight's switch through a save", async () => {
    const f = fixture(undefined, builder);
    const { uid } = f.build([7, 1, 4]);
    expect(f.session.powerControl(uid, false)).toBeUndefined();
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot);
    expect(restored.power.control(restored.session.entities.byUid(uid)!)).toMatchObject({ enabled: false });
  });

  it('takes a ruined built floodlight out of the network', () => {
    const f = fixture(undefined, builder);
    const floodlight = f.build([7, 1, 4]);
    const { durability } = registry.furniture.get(floodlight.type)!.breach;
    expect(f.session.bashFurniture(floodlight, bluntBlowLanding(registry, floodlight.type, durability))).toBe('ruined');
    expect(f.power.snapshot().devices.some(({ id }) => id.endsWith(`#${floodlight.uid}`))).toBe(false);
    expect(f.supply(plantLamp)).toBe('powered');
  });

  it('refuses to connect at a piece out of reach, leaving the cable paid out', () => {
    const f = fixture();
    const { refusal } = f.lay(generator, farLamp);
    expect(refusal).toBe(coreMessage(registry, 'tooFar'));
    expect(f.power.payingOut()?.host).toBe(f.piece(generator));
    expect(f.power.cablesAt(f.piece(farLamp))).toEqual([]);
  });

  it('refuses to take apart a piece a cable was paid out from', () => {
    const f = fixture();
    f.lay(shedLamp, generator);
    const messages = claimed(registry.ui, 'interface')!.furnitureMoveMessages;
    expect(f.session.removeFurniture(f.piece(shedLamp))).toBe(messages.cabled);
  });

  it('labels each cable on the entries of both its pieces, and offers what the player can do with one there', () => {
    const f = fixture();
    const panel = (placed: PlacedPowerDevice) => cablePanel(f.piece(placed), f.power, f.session.inventory);
    const cable = f.holdCable();
    const cableName = registry.items.get(cable.type)!.name.toLowerCase();
    expect(panel(generator)?.actions.map(({ label }) => label)).toEqual([
      fillText(cableText.payOut, { item: cableName }),
    ]);
    expect(
      f.session.cableControl({ operation: 'payOut', entityUid: f.piece(generator).uid, itemUid: cable.uid }),
    ).toBeUndefined();
    expect(panel(generator)?.lines.map(({ label }) => label)).toEqual([cableText.paidOut]);
    expect(panel(shedLamp)?.actions.map(({ label }) => label)).toEqual([cableText.connect]);
    expect(f.session.cableControl({ operation: 'connect', entityUid: f.piece(shedLamp).uid })).toBeUndefined();
    expect(panel(generator)?.lines.map(({ label }) => label)).toEqual([
      fillText(cableText.to, { piece: nameOf(shedLamp) }),
    ]);
    expect(panel(shedLamp)?.lines.map(({ label }) => label)).toEqual([
      fillText(cableText.to, { piece: nameOf(generator) }),
    ]);
  });
});
