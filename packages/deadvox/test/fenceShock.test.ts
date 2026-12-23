import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { overlayContent } from './baseRegistry.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { breaker, devices, fixture, generator, registry } from './powerCableFixture.ts';

// Any event the fixture never plays on its own.
const ZAP = 'siren_wail';
const piece = (id: string, extra: object = {}) => ({
  id,
  name: id,
  size: [1, 4, 1],
  color: '#777777',
  material: 'steel',
  massKg: 80,
  breach: { minimumStrength: 0.1, durability: 100_000 },
  fence: true,
  ...extra,
});
const content = overlayContent(
  {
    ...registry,
    furniture: new Map(registry.furniture),
    powerDevices: new Map(registry.powerDevices),
    contentOrigins: new Map(registry.contentOrigins),
  },
  [
    {
      source: 'fence-fixture',
      data: {
        powerDevices: [
          {
            id: 'fixture_energiser',
            kind: 'consumer',
            priority: 1,
            demandWatts: 1,
            shock: { damage: 5, kind: 'heat', sound: ZAP },
          },
        ],
        furniture: [
          piece('fixture_energiser', { power: { device: 'fixture_energiser', fuelLitres: 0, enabled: true } }),
          piece('fixture_panel'),
        ],
      },
    },
  ],
);
const spec = (type: string, x: number) => ({
  type,
  pos: [x, 1, 3] as Vec3,
  size: [1, 4, 1] as Vec3,
  facing: 'n' as const,
});
// A row across the yard two cells in front of the spawn: two energisers in the plant, panels either side.
const energisers = [3, 4].map((x) => spec('fixture_energiser', x));
const panels = [0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12].map((x) => spec('fixture_panel', x));

/** The wired yard with its live fence, the generator running; every zap is counted. */
const fencedYard = () => {
  let zaps = 0;
  const placements = [
    ...devices,
    ...energisers.map((entitySpec) => ({ type: entitySpec.type, pos: entitySpec.pos, grid: 'plant', entitySpec })),
  ];
  const yard = fixture(undefined, undefined, placements, {
    content,
    piecesSolid: true,
    furniture: [...placements.map(({ entitySpec }) => entitySpec!), ...panels],
    audio: {
      play: ({ event }) => {
        zaps += event === ZAP ? 1 : 0;
      },
    },
  });
  const { session } = yard;
  const at = (x: number) => session.entities.atOrigin([x, 1, 3])!;
  const panel = at(5);
  return { ...yard, at, panel, zaps: () => zaps, generatorPiece: yard.piece(generator) };
};

it("shocks the player's arm once for a blow on a live fence, while any energiser of the run is powered", () => {
  const { session, at, panel, zaps } = fencedYard();
  const armDamage = () => session.sim.body.regionDamage.leftArm + session.sim.body.regionDamage.rightArm;
  /** One punch at the panel ahead; what it did to the arms and how often it zapped. */
  const punch = () => {
    session.sim.scheduler.advance(3);
    const before = { arms: armDamage(), zaps: zaps(), panel: panel.damage ?? 0 };
    const hands = { right: null, left: null };
    const swing = {
      origin: session.chest(),
      direction: [0, 0, -1] as Vec3,
      weapon: FISTS_MELEE,
      profile: 'fists' as const,
      twoHanded: false,
      hands,
    };
    expect(session.playerCombat.beginMeleeSwing(swing)).toBeTruthy();
    session.playerCombat.tick(session.playerCombat.activeMeleeAction!.contactAt, hands);
    expect(panel.damage ?? 0).toBeGreaterThan(before.panel);
    return { arms: armDamage() - before.arms, zaps: zaps() - before.zaps };
  };

  const both = punch();
  expect(both.arms).toBeCloseTo(5, 1);
  expect(both.zaps).toBe(1);
  expect(session.powerControl(at(3).uid, false)).toBeUndefined();
  expect(punch()).toMatchObject({ zaps: 1 });
  expect(session.powerControl(at(4).uid, false)).toBeUndefined();
  const dead = punch();
  expect(dead.arms).toBeLessThanOrEqual(0);
  expect(dead.zaps).toBe(0);
});

it('hurts a zombie bashing a live panel, and not once the breaker is open, with every piece left as it was', () => {
  const { session, piece: placed, zaps } = fencedYard();
  const type = content.actors.get('shambler')!;
  const id = session.actors.add(type, [8.5, 1, 1.5], [0, 0, 1]);
  const head = () => session.actorStore.get(id)!.regions.head!;
  const wear = () => [...session.entities.records].reduce((sum, { damage }) => sum + (damage ?? 0), 0);
  const standing = () => [...session.entities.records].map(({ uid, pos }) => `${uid} ${pos.join()}`);
  /** Runs until one more bash lands, and says what it cost the zombie. */
  const nextBash = () => {
    const before = { head: head(), wear: wear(), zaps: zaps() };
    for (let step = 0; step < 600 && wear() === before.wear; step++) {
      session.sim.scheduler.advance(0.1);
    }
    expect(wear()).toBeGreaterThan(before.wear);
    return { hurt: head() < before.head, zapped: zaps() > before.zaps };
  };

  expect(nextBash()).toEqual({ hurt: true, zapped: true });
  const pieces = standing();
  expect(session.powerControl(placed(breaker).uid, false)).toBeUndefined();
  expect(standing()).toEqual(pieces);
  expect(nextBash()).toEqual({ hurt: false, zapped: false });
  expect(session.powerControl(placed(breaker).uid, true)).toBeUndefined();
  expect(nextBash()).toEqual({ hurt: true, zapped: true });
});

it('reports a shocking device on a piece that is not marked fence', () => {
  const unmarked = piece('bare_energiser', {
    fence: undefined,
    power: { device: 'fixture_energiser', fuelLitres: 0, enabled: true },
  });
  const { issues } = buildFixtureRegistry([
    ...baseContentSources(),
    {
      source: 'bare-energiser-fixture',
      data: {
        powerDevices: [
          {
            id: 'fixture_energiser',
            kind: 'consumer',
            priority: 1,
            demandWatts: 1,
            shock: { damage: 5, kind: 'heat', sound: ZAP },
          },
        ],
        furniture: [unmarked],
      },
    },
  ]);

  expect(issues.map(({ message }) => message)).toContain('"fixture_energiser" shocks only from a piece marked fence');
});
