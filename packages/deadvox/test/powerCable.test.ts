import type { FurnitureDef } from '@skelly/engine/content';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { exactUnits, POWER_UNITS } from '@skelly/engine/internal/core/powerContent.ts';
import { slotPlacement } from '@skelly/engine/internal/core/showroom.ts';
import { type PlacedPowerDevice, placementPower } from '@skelly/engine/internal/core/sitePower.ts';
import { placedPieces } from '@skelly/engine/internal/core/templates.ts';
import { applyReplayActionPayload, type ReplayCommandOwners } from '@skelly/engine/internal/game/replayCommands.ts';
import { claimed } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { fillText } from '@skelly/engine/text';
import { type BlockEntity, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { cablePanels } from '@skelly/presentation/internal/ui/cablePanel.ts';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const base = startupContent().registry;
const kindOf = (type: string) => base.powerDevices.get(base.furniture.get(type)!.power!.device)!.kind;
/** The piece a placement recipe builds. */
const builtType = (recipe: string) => {
  const { result } = base.recipes.get(recipe) ?? registry.recipes.get(recipe)!;
  if (!('entity' in result)) {
    throw new Error(`${recipe} builds no piece`);
  }
  return result.entity;
};
const FLOODLIGHT = 'build_floodlight';
const SIREN = 'build_siren';
/** The first admitted powered furniture type whose definition passes `test`. */
const poweredType = (test: (id: string, power: NonNullable<FurnitureDef['power']>) => boolean) =>
  [...base.furniture.values()].find(({ id, power }) => power && test(id, power))!.id;
// The generator carries fuel, so switching it on powers its building. The lamps are found switched on, and are not the
// piece the floodlight recipe builds, so a built floodlight stays apart from them.
const generatorType = poweredType((id, { fuelLitres }) => kindOf(id) === 'generator' && fuelLitres > 0);
const lampType = poweredType(
  (id, { light, enabled }) => light !== undefined && enabled && id !== builtType(FLOODLIGHT),
);
/** Whether a furniture type's power device is a switch the player works only by its cables. */
const cableOnlySwitch = (type: string) => {
  const device = base.powerDevices.get(base.furniture.get(type)?.power?.device ?? '');
  return device?.kind === 'switch' && device.cableOnly === true;
};
/** The placement recipe that builds a cable-only switch box. */
const SWITCH_BOX_BUILD = [...base.recipes.values()].find(
  ({ result }) => 'entity' in result && cableOnlySwitch(result.entity),
)!.id;
const switchBoxType = builtType(SWITCH_BOX_BUILD);
const breakerType = poweredType((id) => kindOf(id) === 'switch' && id !== switchBoxType);
/** The floodlight's recipe building a breaker, so a ruined breaker can be rebuilt where it stood. */
const BREAKER_BUILD = 'fixture_build_breaker';
const CABLE = [...base.items.values()].find((def) => def.cable)!.id;
const SHORT_CABLE = 'fixture_short_cable';
const FUELLED = [...base.furniture.values()].find(({ power }) => (power?.fuelLitres ?? 0) > 0)!.id;

// Two buildings beside the spawn: a plant with a generator, a breaker and a lamp, and a shed with only a lamp; a lamp
// in the far corner of the yard, beyond the player's reach; and a floodlight on its own porch grid. Every piece is one
// cell, so a box gap counts whole cells; the short cable spans one cell's gap and no more.
const plant = { min: [2, 1, 3] as Vec3, max: [5, 4, 8] as Vec3 };
const shed = { min: [6, 1, 3] as Vec3, max: [9, 4, 8] as Vec3 };
const regions = [
  { grid: 'plant', ...plant },
  { grid: 'shed', ...shed },
];
const device = (type: string, pos: Vec3, grid: string): PlacedPowerDevice => ({
  type,
  pos,
  grid,
  entitySpec: { type, pos, size: [1, 1, 1], facing: 'n' },
});
const devices = [
  device(generatorType, [3, 1, 4], 'plant'),
  device(lampType, [3, 1, 6], 'plant'),
  device(lampType, [7, 1, 6], 'shed'),
  device(breakerType, [3, 1, 7], 'plant'),
  device(lampType, [14, 1, 14], 'yard'),
  device(builtType(FLOODLIGHT), [5, 1, 8], 'porch'),
];
/** A switch box a placement authors into the plant, outside the fixture's usual devices. */
const authoredBox = device(switchBoxType, [4, 1, 6], 'plant');
const [generator, plantLamp, shedLamp, breaker, farLamp, porchLight] = devices as [
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
];
const batteryType = poweredType((id) => kindOf(id) === 'battery');
/** The shed's own store, for cases whose shed holds energy. */
const shedBattery = device(batteryType, [8, 1, 6], 'shed');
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
  items: new Map([
    ...base.items,
    [SHORT_CABLE, { ...cableDef, id: SHORT_CABLE, cable: { ...cableDef.cable!, lengthMetres: blockSize } }],
  ]),
  recipes: new Map([
    ...base.recipes,
    [BREAKER_BUILD, { ...base.recipes.get(FLOODLIGHT)!, id: BREAKER_BUILD, result: { entity: breakerType, count: 1 } }],
  ]),
};

/**
 * A builder's start: the given recipes, the skill the first asks, and inputs for as many of its builds and every
 * quality's tool at the feet, so a build runs the way a player starts it.
 */
const builderOf = (recipes: readonly string[], builds: number) => {
  const recipe = base.recipes.get(recipes[0]!)!;
  const feet: Vec3 = [5, 1, 5];
  const tools = Object.keys(recipe.qualities).map(
    (quality) => [...base.items.values()].find((def) => (def.tool?.qualities[quality] ?? 0) > 0)!.id,
  );
  const inputs: { item: string; count: number }[] = [
    ...recipe.components.map((options) => {
      const { item, count } = options.find((option) => 'item' in option)!;
      return { item, count: count * builds };
    }),
    ...tools.map((item) => ({ item, count: 1 })),
  ];
  const start = [...base.starts.values()][0]!;
  return {
    ...start,
    recipes: [...recipes],
    skills: { ...recipe.skills },
    kit: inputs.map(({ item, count }, index) => ({
      id: `input_${index}`,
      item,
      count,
      destination: { kind: 'pile' as const, pos: feet },
    })),
  };
};
const builder = builderOf([FLOODLIGHT], 1);
/** Two builds, either recipe; a save cannot carry the fixture's breaker recipe, so only unsaved cases use it. */
const rebuilder = builderOf([FLOODLIGHT, BREAKER_BUILD], 2);

/** A fixture step that must succeed for the case to mean anything; a refusal names the step. */
const arrange = (refusal: unknown, step: string) => {
  if (refusal !== undefined) {
    throw new Error(`Could not ${step}: ${JSON.stringify(refusal)}`);
  }
};

const fixture = (
  restore?: SaveSnapshot,
  start?: ReturnType<typeof builderOf>,
  placements: readonly PlacedPowerDevice[] = devices,
  { powerRegions, furniture } = { powerRegions: regions, furniture: placements.map(({ entitySpec }) => entitySpec!) },
) => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      chunk.set(x, 0, z, FLOOR);
    }
  }
  world.addChunk(chunk);
  const scale = makeScale(blockSize);
  // Every placement stands in column 0,0, which arrives with them, so a gone piece reads gone rather than not streamed
  // in. Column 1,0 furnishes one fuelled piece that no placement names, as content furnishes a city's.
  const source = {
    furnitureIn: (cx: number, cz: number) => {
      if (cx === 0 && cz === 0) {
        return furniture.map((spec) => ({ spec, loot: [] }));
      }
      return cx === 1 && cz === 0
        ? [
            {
              spec: { type: FUELLED, pos: [20, 1, 4] as Vec3, size: [1, 1, 1] as Vec3, facing: 'n' as const },
              loot: [],
            },
          ]
        : [];
    },
    lootPointsIn: () => [],
    supplySourcesIn: () => [[0, 0] as const],
    actorsIn: () => [],
  };
  let walkingHome = false;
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
    powerDevices: placements,
    powerRegions,
    controls: {
      active: () => true,
      intent: () => (walkingHome ? { ...IDLE, right: -1, walk: true } : IDLE),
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
    session.onColumn(0, 0, source);
  }
  session.sim.paused = false;
  const { power } = session;
  const piece = (placed: Pick<PlacedPowerDevice, 'pos'>): BlockEntity => session.entities.atOrigin(placed.pos)!;
  const supply = (placed: PlacedPowerDevice) => power!.control(piece(placed))?.supply;
  const move = (placed: PlacedPowerDevice, to: Vec3) => {
    arrange(session.liftFurniture(piece(placed).uid), 'lift the piece');
    arrange(session.placeFurniture(to), 'set the piece down');
  };
  const ruin = (entity: BlockEntity) => {
    const { durability } = registry.furniture.get(entity.type)!.breach;
    if (session.bashFurniture(entity, bluntBlowLanding(registry, entity.type, durability)) !== 'ruined') {
      throw new Error('Could not ruin the piece');
    }
  };
  const holdCable = (type = CABLE) => {
    const cable = session.inventory.create(type);
    if (!session.inventory.add(cable, { kind: 'hand', side: 'right' })) {
      throw new Error('Could not hold fixture cable');
    }
    return cable;
  };
  const lay = (from: PlacedPowerDevice, to: Pick<PlacedPowerDevice, 'pos'>, type = CABLE) => {
    const cable = holdCable(type);
    arrange(session.cableControl({ operation: 'payOut', entityUid: piece(from).uid, itemUid: cable.uid }), 'pay out');
    return { cable, refusal: session.cableControl({ operation: 'connect', entityUid: piece(to).uid }) };
  };
  /** Builds a piece by its recipe at `pos` and runs the work to its end. */
  const build = (pos: Vec3, recipe = FLOODLIGHT): BlockEntity => {
    arrange(session.crafting.place(recipe, { kind: 'entity', pos, facing: 'n' }), 'start the build');
    const work = [...session.inventory.items()].find(({ item }) => item.work?.kind === 'craft')!.item.work!;
    session.sim.scheduler.advance((work.duration - work.elapsed) / session.sim.clock.ratio + 1);
    const built = session.entities.atOrigin(pos);
    if (!built || built.type !== builtType(recipe)) {
      throw new Error(`The build left no ${recipe} piece at ${pos.join()}`);
    }
    return built;
  };
  // The generator is found off, so a fresh fixture switches it on as the player would.
  if (!restore) {
    arrange(session.powerControl(piece(generator).uid, true), 'switch the generator on');
  }
  return {
    session,
    power: power!,
    walkHome: (away: BlockEntity) => {
      walkingHome = true;
      for (let frame = 0; frame < 120 && session.inventory.canReachEntity(away); frame++) {
        session.frame(1 / 60);
      }
      walkingHome = false;
    },
    piece,
    supply,
    move,
    holdCable,
    ruin,
    arrive: (cx: number, cz: number) => session.onColumn(cx, cz, source),
    lay,
    build,
    snapshot: () => session.snapshot({ worldId: 'cable-fixture', characterId: 'survivor' }),
  };
};

describe('placed consumers and cable', () => {
  it('wires two builds together inside an unequipped placement, apart from the live enclosing grid', () => {
    const prop = [...registry.furniture.values()].find(({ power }) => !power)!.id;
    const slots = (id: string, furniture: string, positions: Vec3[], grid?: string) =>
      slotPlacement(registry, {
        ...registry.layouts.values().next().value!,
        id,
        showroom: {
          row: [0, 0, 0],
          facing: 'n',
          spacing: 1,
          capacity: positions.length,
          focusDistance: 1,
          ...(grid ? { grid } : {}),
          slots: positions.map((pos) => ({
            furniture,
            placement: { position: pos.map((cell) => cell * blockSize) as Vec3, facing: 'n' },
          })),
        },
      })!;
    const buildings = [
      slots('pad', generatorType, [generator.pos], 'plant'),
      slots(
        'outer',
        prop,
        [
          [5, 1, 2],
          [9, 1, 7],
        ],
        'plant',
      ),
      slots('inner', prop, [
        [6, 1, 3],
        [8, 1, 6],
      ]),
    ];
    const { powerDevices, powerRegions } = placementPower(registry, buildings);
    expect(powerDevices.map(({ type }) => type)).toEqual([generatorType]);
    const f = fixture(undefined, builderOf([FLOODLIGHT], 2), powerDevices, {
      powerRegions,
      furniture: buildings
        .flatMap(placedPieces)
        .map(({ furniture: type, pos, size, facing }) => ({ type, pos, size, facing })),
    });
    const first = f.build([7, 1, 4]);
    const second = f.build([7, 1, 5]);
    expect(first.uid).not.toBe(second.uid);
    const check = (supply: string) => {
      for (const light of [first, second]) {
        expect(f.power.control(light)).toMatchObject({ enabled: true, supply });
      }
    };
    check('noSupply');
    const { cable, refusal } = f.lay(generator, first);
    arrange(refusal, 'connect');
    check('powered');
    arrange(f.session.cableControl({ operation: 'takeUp', entityUid: first.uid, itemUid: cable.uid }), 'take up');
    check('noSupply');
  });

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

  it('works a built siren from home through its cable and preserves switch intent across a blackout and save', async () => {
    const f = fixture(undefined, builderOf([SIREN], 1));
    const siren = f.build([7, 1, 4], SIREN);
    const home = f.piece(generator);
    const key = f.power.control(siren)!.id;
    const cable = f.holdCable();
    arrange(f.session.cableControl({ operation: 'payOut', entityUid: home.uid, itemUid: cable.uid }), 'pay out');
    arrange(f.session.cableControl({ operation: 'connect', entityUid: siren.uid }), 'connect');
    f.walkHome(siren);
    expect(f.session.inventory.canReachEntity(siren)).toBe(false);
    expect(f.session.powerControl(siren.uid, true)).toBeDefined();
    expect(f.power.control(siren)?.supply).toBe('off');
    const panel = () => cablePanels(f.power, f.session.inventory)(home)!.lines[0]!.remote!;
    const set = panel().payload;
    const dispatch = (payload: typeof set) =>
      applyReplayActionPayload(payload, { cable: f.session.cableControl } as ReplayCommandOwners);
    expect(set).toMatchObject({ kind: 'cable.set', farUid: siren.uid, enabled: true });
    arrange(f.session.powerControl(home.uid, false), 'stop generator');
    arrange(dispatch(set), 'set siren during blackout');
    expect(f.power.control(siren)?.supply).toBe('noSupply');
    expect(f.power.sounds()).toEqual([]);
    const supply = claimed(base.ui, 'interface')!.screenText.consumerSupply;
    expect(panel().status).toBe(supply.noSupply);
    arrange(f.session.powerControl(home.uid, true), 'restart generator');
    expect(panel().status).toBe(supply.powered);
    const sound = f.power.sounds().find((source) => source.key === key);
    expect(sound).toBeDefined();
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot);
    expect(restored.power.sounds()).toContainEqual(sound);
    arrange(dispatch(panel().payload), 'stop siren');
    expect(f.supply(plantLamp)).toBe('powered');
    expect(f.power.sounds()).not.toContainEqual(sound);
    arrange(f.session.cableControl({ operation: 'takeUp', entityUid: home.uid, itemUid: cable.uid }), 'take up');
    expect(dispatch(set)).toBeDefined();
    expect(f.power.control(siren)?.enabled).toBe(false);
  });

  it('checks both ends and span when switching back along a cable paid out at the siren', () => {
    const siren = device(builtType(SIREN), shedLamp.pos, 'shed');
    const f = fixture(
      undefined,
      undefined,
      devices.map((placed) => (placed === shedLamp ? siren : placed)),
    );
    f.move(generator, [5, 1, 6]);
    const { cable, refusal } = f.lay(siren, generator, SHORT_CABLE);
    arrange(refusal, 'connect short cable');
    const set = {
      operation: 'set' as const,
      itemUid: cable.uid,
      entityUid: f.piece(generator).uid,
      farUid: f.piece(siren).uid,
      enabled: true,
    };
    expect(f.session.cableControl({ ...set, farUid: f.piece(plantLamp).uid })).toBeDefined();
    expect(f.session.cableControl({ ...set, entityUid: f.piece(plantLamp).uid })).toBeDefined();
    arrange(f.session.cableControl(set), 'switch on from receiving end');
    expect(f.supply(siren)).toBe('powered');
    f.move(generator, [4, 1, 6]);
    expect(f.session.cableControl({ ...set, enabled: false })).toBeDefined();
    expect(f.supply(siren)).toBe('noSupply');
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
    const [line] = cablePanels(f.power, f.session.inventory)(f.piece(shedLamp))!.lines;
    expect(line?.takeUp.reason).toBe(coreMessage(registry, 'cableTooShort'));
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
    f.ruin(host);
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
    const ids = () => new Set(f.power.network.snapshot().devices.map(({ id }) => id));
    const before = ids();
    const floodlight = f.build([7, 1, 4]);
    const [joined] = [...ids()].filter((id) => !before.has(id));
    expect(joined).toBeDefined();
    f.ruin(floodlight);
    expect(ids().has(joined!)).toBe(false);
    expect(f.supply(plantLamp)).toBe('powered');
  });

  it('keeps the switch of a placement rebuilt where its ruined piece stood, through a save', async () => {
    const f = fixture(undefined, builder);
    expect(f.session.powerControl(f.piece(porchLight).uid, false)).toBeUndefined();
    f.ruin(f.piece(porchLight));
    const rebuilt = f.build(porchLight.pos);
    expect(f.power.control(rebuilt)).toMatchObject({ enabled: false });
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot);
    expect(restored.piece(porchLight).uid).toBe(rebuilt.uid);
    expect(restored.power.control(restored.piece(porchLight))).toMatchObject({ enabled: false });
  });

  it('fuels a piece content furnishes outside every placement as its type says', () => {
    const f = fixture();
    const ids = () => new Set(f.power.network.snapshot().devices.map(({ id }) => id));
    const before = ids();
    f.arrive(1, 0);
    const joined = f.power.network.snapshot().devices.filter(({ id }) => !before.has(id));
    expect(joined).toEqual([
      expect.objectContaining({
        fuelUnits: exactUnits(registry.furniture.get(FUELLED)!.power!.fuelLitres, POWER_UNITS.amount),
      }),
    ]);
  });

  it('finds a furnished generator off and saves no record for it, or for a built piece, until one differs from load', async () => {
    const f = fixture(undefined, builder);
    f.arrive(1, 0);
    const furnished = f.session.entities.atOrigin([20, 1, 4])!;
    expect(kindOf(furnished.type)).toBe('generator');
    // Built in the shed, which has no source, the floodlight asks for power it cannot get, as a city's fridges do.
    const floodlight = f.build([7, 1, 4]);
    expect(f.power.control(floodlight)?.supply).toBe('noSupply');
    // The build's work has run, and the generator found off has burnt nothing.
    expect(f.power.control(furnished)?.enabled).toBe(false);
    const saved = () => new Set(f.power.snapshot().devices.map(({ id }) => id));
    const [generatorId, floodlightId] = [furnished, floodlight].map((piece) => f.power.control(piece)!.id);
    expect(saved().has(generatorId!) || saved().has(floodlightId!)).toBe(false);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot);
    expect(restored.power.network.snapshot()).toEqual(f.power.network.snapshot());
    arrange(f.session.powerControl(floodlight.uid, false), 'switch the floodlight off');
    expect(saved().has(floodlightId!)).toBe(true);
  });

  it("keeps a consumer's wait for full stores through a save", async () => {
    const siren = device(builtType(SIREN), [6, 1, 4], 'shed');
    const placements = [...devices, shedBattery, siren];
    const f = fixture(undefined, builder, placements);
    // Built on the sourceless shed grid, the floodlight is shed at once and must wait for full stores to restart.
    const floodlight = f.build([7, 1, 4]);
    arrange(f.session.powerControl(floodlight.uid, false), 'switch the floodlight off');
    arrange(f.session.powerControl(f.piece(siren).uid, true), 'request the siren without power');
    arrange(f.session.powerControl(f.piece(siren).uid, false), 'switch the siren off');
    arrange(f.session.powerControl(f.piece(shedLamp).uid, false), 'switch the shed lamp off');
    f.lay(generator, shedLamp);
    f.session.sim.scheduler.advance(5);
    arrange(f.session.powerControl(f.piece(generator).uid, false), 'switch the generator off');
    arrange(f.session.powerControl(floodlight.uid, true), 'switch the floodlight on');
    arrange(f.session.powerControl(f.piece(siren).uid, true), 'switch the siren on');
    // The shed's store holds some energy but is not full, so both consumers still wait.
    expect(f.supply(siren)).toBe('overloaded');
    expect(f.power.sounds()).toEqual([]);
    expect(f.power.control(floodlight)?.supply).toBe('overloaded');
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot, undefined, placements);
    expect(restored.power.control(restored.session.entities.byUid(floodlight.uid)!)?.supply).toBe('overloaded');
    expect(restored.power.network.snapshot()).toEqual(f.power.network.snapshot());
  });

  it('cuts what a ruined breaker fed, and a piece of another type built where it stood does not close it', () => {
    const f = fixture(undefined, rebuilder);
    f.ruin(f.piece(breaker));
    expect(f.supply(plantLamp)).toBe('noSupply');
    f.build(breaker.pos);
    expect(f.supply(plantLamp)).toBe('noSupply');
  });

  it("lets a breaker rebuilt where a ruined one stood take over its building's switch", () => {
    const f = fixture(undefined, rebuilder);
    f.ruin(f.piece(breaker));
    const rebuilt = f.build(breaker.pos, BREAKER_BUILD);
    expect(f.power.control(rebuilt)?.enabled).toBe(true);
    expect(f.supply(plantLamp)).toBe('powered');
    expect(f.session.powerControl(rebuilt.uid, false)).toBeUndefined();
    expect(f.supply(plantLamp)).toBe('noSupply');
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
    const panel = (placed: PlacedPowerDevice) => cablePanels(f.power, f.session.inventory)(f.piece(placed));
    // No cable at the piece and none to work: no panel, so a pocketless piece earns no inventory entry.
    expect(panel(generator)).toBeUndefined();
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

describe('a cable-only switch box', () => {
  /** The plant's lamp keeps its supply while the box is off, where an open breaker would cut it. */
  const switchOff = (f: ReturnType<typeof fixture>, box: BlockEntity) => {
    arrange(f.session.powerControl(box.uid, false), 'switch the box off');
    return f.power.control(box);
  };

  it('leaves the building supplied while switched off, when the player sets it down inside', () => {
    const f = fixture(undefined, builderOf([SWITCH_BOX_BUILD], 1));
    const box = f.build([4, 1, 6], SWITCH_BOX_BUILD);
    expect(switchOff(f, box)).toMatchObject({ enabled: false });
    expect(f.supply(plantLamp)).toBe('powered');
  });

  it('leaves the building supplied while switched off, when a placement authors it in', () => {
    const f = fixture(undefined, undefined, [...devices, authoredBox]);
    expect(switchOff(f, f.piece(authoredBox))).toMatchObject({ enabled: false });
    expect(f.supply(plantLamp)).toBe('powered');
  });

  it('leaves its authored building supplied while switched off, after it is set down outside that building', () => {
    const f = fixture(undefined, undefined, [...devices, authoredBox]);
    const { uid } = f.piece(authoredBox);
    f.move(authoredBox, [7, 1, 4]);
    expect(switchOff(f, f.session.entities.byUid(uid)!)).toMatchObject({ enabled: false });
    expect(f.supply(plantLamp)).toBe('powered');
  });
});
