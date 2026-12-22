import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { exactUnits, POWER_UNITS } from '@skelly/engine/internal/core/powerContent.ts';
import { slotPlacement } from '@skelly/engine/internal/core/showroom.ts';
import { placementPower } from '@skelly/engine/internal/core/sitePower.ts';
import { placedPieces } from '@skelly/engine/internal/core/templates.ts';
import { decodeSave } from '@skelly/engine/save';
import type { BlockEntity, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { buildFixtureRegistry } from './economyFixtures.ts';
import {
  arrange,
  authoredBox,
  BREAKER_BUILD,
  blockSize,
  breaker,
  builder,
  builderOf,
  builtType,
  CABLE,
  device,
  devices,
  FLOODLIGHT,
  FUELLED,
  farLamp,
  fixture,
  generator,
  generatorType,
  kindOf,
  plantLamp,
  porchLight,
  REMOTE,
  rebuilder,
  registry,
  SIREN,
  SWITCH_BOX_BUILD,
  shedBattery,
  shedLamp,
} from './powerCableFixture.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

it('refuses content that would stack a cable, whose lead names one coil', () => {
  const issues = (patch: object) =>
    buildFixtureRegistry([
      { source: 'cable.json', data: { items: [{ ...registry.items.get(CABLE)!, id: 'fixture_cable', ...patch }] } },
    ]).issues.filter(({ path }) => path === 'items[0].stack' || path === 'items[0].stockpileStack');
  expect(issues({})).toEqual([]);
  expect(issues({ stack: 2 }).map(({ path }) => path)).toEqual(['items[0].stack']);
  expect(issues({ stockpileStack: 2 }).map(({ path }) => path)).toEqual(['items[0].stockpileStack']);
});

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
    const far = f.endOf(cable.uid, 'far');
    arrange(f.unplug(far.entity, far.socket), 'unplug');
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

  it('feeds another building through a laid cable, and gives the same cable back when both ends come out', () => {
    const f = fixture();
    const { cable, refusal } = f.lay(generator, shedLamp);
    expect(refusal).toBeUndefined();
    expect(f.supply(shedLamp)).toBe('powered');
    const far = f.endOf(cable.uid, 'far');
    const near = f.endOf(cable.uid, 'host');
    expect(f.unplug(far.entity, far.socket)).toBeUndefined();
    expect(f.supply(shedLamp)).toBe('noSupply');
    expect(f.unplug(near.entity, near.socket)).toBeUndefined();
    expect(f.session.inventory.carriedByUid(cable.uid)).toBe(cable);
    expect([near, far].map(({ entity, socket }) => f.session.entities.plugAt(entity, socket))).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('works a siren through a switch box from afar, keeping intent across a blackout and a save', async () => {
    const f = fixture(undefined, builderOf([SIREN], 1), [...devices, authoredBox]);
    const siren = f.build([7, 1, 4], SIREN);
    const box = f.piece(authoredBox);
    const home = f.piece(generator);
    const key = f.power.control(siren)!.id;
    arrange(f.lay(generator, authoredBox).refusal, 'lay to the box');
    f.holdCable();
    arrange(f.plug(box), 'plug into the box');
    arrange(f.plug(siren), 'plug into the siren');
    const remote = f.holdCable(REMOTE);
    const press = (aimed?: BlockEntity) => {
      arrange(f.session.cables.pressRemote('right', remote, aimed), 'press the remote');
      f.finish();
    };
    press(box);
    arrange(f.session.powerControl(box.uid, false), 'switch the box off at the box');
    arrange(f.session.powerControl(siren.uid, true), 'ask the siren to sound');
    expect(f.power.control(siren)?.supply).not.toBe('powered');
    f.walkHome(siren);
    expect(f.session.inventory.canReachEntity(siren)).toBe(false);
    arrange(f.session.powerControl(home.uid, false), 'stop the generator');
    press();
    expect(f.power.control(box)?.enabled).toBe(true);
    expect(f.power.sounds()).toEqual([]);
    arrange(f.session.powerControl(home.uid, true), 'restart the generator');
    const sound = f.power.sounds().find((source) => source.key === key);
    expect(sound).toBeDefined();
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot, undefined, [...devices, authoredBox]);
    expect(restored.power.sounds()).toContainEqual(sound);
    press();
    expect(f.supply(plantLamp)).toBe('powered');
    expect(f.power.sounds()).not.toContainEqual(sound);
  });

  it('keeps a laid cable and its link through a save', async () => {
    const f = fixture();
    const { cable } = f.lay(generator, shedLamp);
    const decoded = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture(decoded.snapshot);
    expect(restored.supply(shedLamp)).toBe('powered');
    expect(restored.endOf(cable.uid, 'far').entity.uid).toBe(restored.piece(shedLamp).uid);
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
    f.holdCable();
    arrange(f.plug(f.piece(generator)), 'plug the generator');
    expect(f.plug(floodlight)).toBeUndefined();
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

  it('refuses to plug a piece out of reach, keeping the lead', () => {
    const f = fixture();
    const { refusal } = f.lay(generator, farLamp);
    expect(refusal).toBe(coreMessage(registry, 'tooFar'));
    expect(f.session.entities.leadPiece()?.entity).toBe(f.piece(generator));
    expect(f.session.entities.plugAt(f.piece(farLamp), 0)).toBeUndefined();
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
