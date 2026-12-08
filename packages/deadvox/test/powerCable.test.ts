import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE, makeConfig } from '@skelly/engine/session';
import { type BlockEntity, Chunk, createWorldSetup, makeScale, type Vec3, World } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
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
const CABLE = [...base.items.values()].find((def) => def.cable)!.id;
const SHORT_CABLE = 'fixture_short_cable';

// Two buildings beside the spawn: a plant with a generator and a lamp, and a shed with only a lamp. Every piece is one
// cell, so a box gap counts whole cells; the short cable spans one cell's gap and no more.
const plant = { min: [2, 1, 3] as Vec3, max: [5, 4, 8] as Vec3 };
const shed = { min: [6, 1, 3] as Vec3, max: [9, 4, 8] as Vec3 };
const OUTSIDE: Vec3 = [5, 1, 3];
const device = (type: string, pos: Vec3, grid: string, site: typeof plant): PlacedPowerDevice => ({
  type,
  pos,
  grid,
  site,
  entitySpec: { type, pos, size: [1, 1, 1], facing: 'n' },
});
const devices = [
  device(generatorType, [3, 1, 4], 'plant', plant),
  device(lampType, [3, 1, 6], 'plant', plant),
  device(lampType, [7, 1, 6], 'shed', shed),
];
const [generator, plantLamp, shedLamp] = devices as [PlacedPowerDevice, PlacedPowerDevice, PlacedPowerDevice];
const blockSize = 0.5;
const FLOOR = base.blockIds.get('concrete')!;
const cableDef = base.items.get(CABLE)!;
const registry = {
  ...base,
  furniture: new Map(
    [...base.furniture].map(([id, def]) => [id, { ...def, size: [1, 1, 1] as Vec3, shape: undefined }]),
  ),
  items: new Map([
    ...base.items,
    [SHORT_CABLE, { ...cableDef, id: SHORT_CABLE, cable: { lengthMetres: blockSize } }],
  ]),
};

const fixture = (restore?: SaveSnapshot) => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      chunk.set(x, 0, z, FLOOR);
    }
  }
  world.addChunk(chunk);
  const session = createSession({
    registry: { ...registry, dayCycle: BASE_DAY_CYCLE },
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale: makeScale(blockSize),
    seed: 7,
    start: 43_200,
    ...(restore ? { restore } : {}),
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
    expect(session.liftFurniture(piece(placed).uid)).toBeUndefined();
    expect(session.placeFurniture(to)).toBeUndefined();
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
    expect(
      session.cableControl({ operation: 'payOut', entityUid: piece(from).uid, itemUid: cable.uid }),
    ).toBeUndefined();
    return { cable, refusal: session.cableControl({ operation: 'connect', entityUid: piece(to).uid }) };
  };
  return {
    session,
    power: power!,
    piece,
    supply,
    move,
    lay,
    snapshot: () => session.snapshot({ worldId: 'cable-fixture', characterId: 'survivor' }),
  };
};

describe('placed consumers and cable', () => {
  it('wires a lamp into the grid of the building it is set down in, and into none outside every building', () => {
    const f = fixture();
    expect(f.supply(shedLamp)).toBe('noSupply');
    f.move(shedLamp, [4, 1, 7]);
    expect(f.supply(shedLamp)).toBe('powered');
    f.move(shedLamp, OUTSIDE);
    expect(f.power.control(f.piece(shedLamp))).toMatchObject({ enabled: true, supply: 'unwired' });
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
});
