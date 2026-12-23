import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { HOG, hog, MILL, machine, machineSession } from './fixtures/machineSession.ts';
import { generator } from './powerCableFixture.ts';

describe('a powered workstation as a crafting station', () => {
  it('counts only while it has power, though the player has not moved', () => {
    const f = machineSession();
    f.press(generator, false);
    expect(f.session.crafting.start(MILL)).toMatchObject({ key: 'machineNoPower' });
    f.press(generator, true);
    expect(f.session.crafting.start(MILL)).toBeUndefined();
  });

  it('says it is switched off', () => {
    const f = machineSession();
    f.press(machine, false);
    expect(f.session.crafting.start(MILL)).toMatchObject({ key: 'machineOff' });
  });

  it('refuses a start the grid cannot carry, taking no inputs and leaving the other consumers powered', () => {
    const f = machineSession();
    f.press(hog, true);
    const others = () =>
      [...f.session.entities.records].filter((entity) => f.session.power!.control(entity)?.supply === 'powered');
    const before = others().map((entity) => entity.uid);
    expect(before).toContain(f.piece(hog).uid);
    const stock = f.sticks();

    expect(f.session.crafting.start(MILL)).toMatchObject({ key: 'machineOverloaded' });

    expect(f.work()).toBeUndefined();
    expect(f.sticks()).toBe(stock);
    expect(others().map((entity) => entity.uid)).toEqual(before);
  });
});

it('reports a powered workstation that is not a consumer or that lends tool qualities', () => {
  const { issues } = buildFixtureRegistry([
    ...baseContentSources(),
    {
      source: 'bad-machine-fixture',
      data: {
        powerDevices: [{ id: HOG, kind: 'switch', priority: 0 }],
        furniture: [
          {
            id: HOG,
            name: HOG,
            size: [1, 1, 1],
            color: '#777777',
            material: 'steel',
            massKg: 80,
            breach: { minimumStrength: 0.1, durability: 100 },
            workstation: { id: HOG, qualities: { sawing: 1 }, workFactorBonus: 0 },
            power: { device: HOG, fuelLitres: 0, enabled: true },
          },
        ],
      },
    },
  ]);

  expect(issues.map(({ message }) => message)).toEqual(
    expect.arrayContaining([
      'a powered workstation draws on a consumer',
      'a powered workstation lends no tool qualities',
    ]),
  );
});
