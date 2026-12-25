// Taking hold of a live fence piece to repair, move or take it apart (#2317).
import type { SaveSnapshot } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { overlayContent } from './baseRegistry.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { arrange, breaker, devices, fixture, registry } from './powerCableFixture.ts';

// Any event the fixture never plays on its own.
const ZAP = 'siren_wail';
const STOCK = 'scrap_steel';
const REPAIR = 'fixture_repair';
const SHOCK = { damage: 5, kind: 'heat', sound: ZAP };

const piece = (id: string, massKg: number, extra: object = {}) => ({
  id,
  name: id,
  size: [1, 1, 1],
  color: '#777777',
  material: 'steel',
  massKg,
  breach: { minimumStrength: 0.1, durability: 80 },
  fence: true,
  takeApart: {
    yield: {
      timeGameMinutes: 5,
      skill: 'crafting',
      yields: [{ item: STOCK, count: 1, fractions: [0.5, 0.6, 0.7, 0.8, 0.9, 1], rounding: 'floor' }],
    },
  },
  ...extra,
});

const contentWith = (shock: typeof SHOCK) =>
  overlayContent(
    {
      ...registry,
      furniture: new Map(registry.furniture),
      powerDevices: new Map(registry.powerDevices),
      recipes: new Map(registry.recipes),
      contentOrigins: new Map(registry.contentOrigins),
    },
    [
      {
        source: 'fence-handling-fixture',
        data: {
          powerDevices: [{ id: 'fixture_energiser', kind: 'consumer', priority: 1, demandWatts: 1, shock }],
          furniture: [
            piece('fixture_energiser', 5, { power: { device: 'fixture_energiser', fuelLitres: 0, enabled: true } }),
            piece('fixture_heavy', 80),
            piece('fixture_light', 5),
          ],
          recipes: [
            {
              id: REPAIR,
              kind: 'repair',
              category: 'fixtures',
              tags: [],
              searchTerms: [],
              result: { item: STOCK, count: 1 },
              repair: { entity: 'fixture_heavy', skill: 'crafting', amount: 20, perSkill: 0 },
              timeGameMinutes: 60,
              skills: {},
              qualities: {},
              components: [[{ item: STOCK, count: 1 }]],
            },
          ],
        },
      },
    ],
  );

const spec = (type: string, x: number) => ({
  type,
  pos: [x, 1, 3] as Vec3,
  size: [1, 1, 1] as Vec3,
  facing: 'n' as const,
});
// A row across the yard two cells in front of the spawn, the energiser at one end. The last panel is out of reach.
const ENERGISER = 3;
const LIGHT = 4;
const HEAVY = 5;
const FAR = 13;
const row = [
  spec('fixture_energiser', ENERGISER),
  spec('fixture_light', LIGHT),
  ...[5, 6, 7, 8, 9, 10, 11, 12, 13].map((x) => spec('fixture_heavy', x)),
];

/** The wired yard with its live row and stock at the feet; every zap is counted. */
const fencedYard = (shock: typeof SHOCK = SHOCK, restore?: SaveSnapshot) => {
  let zaps = 0;
  const energiser = row[0]!;
  const placements = [...devices, { type: energiser.type, pos: energiser.pos, grid: 'plant', entitySpec: energiser }];
  const [start] = [...registry.starts.values()];
  const yard = fixture(
    restore,
    {
      ...start!,
      recipes: [REPAIR],
      skills: {},
      kit: [{ id: 'stock', item: STOCK, count: 4, destination: { kind: 'pile', pos: [5, 1, 5] } }],
    },
    placements,
    {
      content: contentWith(shock),
      piecesSolid: true,
      furniture: [...placements.map(({ entitySpec }) => entitySpec!), ...row.slice(1)],
      audio: {
        play: ({ event }) => {
          zaps += event === ZAP ? 1 : 0;
        },
      },
    },
  );
  const { session } = yard;
  const at = (x: number) => session.entities.atOrigin([x, 1, 3])!;
  const damaged = (x: number) => {
    const outcome = session.bashFurniture(at(x), bluntBlowLanding(registry, 'siren', 40));
    arrange(outcome === 'damaged' ? undefined : outcome, 'damage the piece');
    return at(x).uid;
  };
  const armDamage = () => session.sim.body.regionDamage.leftArm + session.sim.body.regionDamage.rightArm;
  return { ...yard, at, damaged, armDamage, zaps: () => zaps };
};
type Yard = ReturnType<typeof fencedYard>;

const ACTS: Record<string, (yard: Yard) => unknown> = {
  repair: ({ session, damaged }) => session.crafting.repairEntity(REPAIR, damaged(HEAVY)),
  'take apart': ({ session, at }) => session.crafting.takeApartEntity(at(HEAVY).uid),
  lift: ({ session, at }) => session.liftFurniture(at(LIGHT).uid),
  'lift of the energiser': ({ session, at }) => session.liftFurniture(at(ENERGISER).uid),
  drag: ({ session, at }) => session.liftFurniture(at(HEAVY).uid, true),
  push: ({ session, at }) => session.slideFurniture(at(HEAVY).uid, 'push'),
};

it.each(Object.entries(ACTS))('a %s shocks an arm once on a live run, and not on a dead one', (_name, act) => {
  const live = fencedYard();
  expect(act(live)).toBeUndefined();
  expect(live.zaps()).toBe(1);
  expect(live.armDamage()).toBeGreaterThan(0);

  const dead = fencedYard();
  arrange(dead.session.powerControl(dead.piece(breaker).uid, false), 'open the breaker');
  expect(act(dead)).toBeUndefined();
  expect(dead.zaps()).toBe(0);
  expect(dead.armDamage()).toBe(0);
});

it('shocks again each time a paused job starts again, and never while it goes on', () => {
  const { session, at, damaged, zaps } = fencedYard();
  arrange(session.crafting.repairEntity(REPAIR, damaged(HEAVY)), 'start the repair');
  const workUid = at(HEAVY).work!.uid;
  const goOn = () => {
    session.sim.actions.resume();
    session.sim.actions.startCraft(workUid);
    session.sim.scheduler.advance(1);
  };

  goOn();
  expect(zaps()).toBe(1);
  session.sim.actions.stop();
  arrange(session.sim.actions.resume(), 'resume the job');
  expect(zaps()).toBe(2);
  goOn();
  expect(zaps()).toBe(2);
  session.sim.actions.stop();
  arrange(session.crafting.act(workUid, 'continue'), 'continue the job from its piece');
  expect(zaps()).toBe(3);
});

it('gives no shock for a start that is refused', () => {
  const { session, at, damaged, zaps } = fencedYard();

  expect(session.crafting.repairEntity(REPAIR, damaged(FAR))).toBeDefined();
  expect(session.crafting.takeApartEntity(at(FAR).uid)).toBeDefined();
  expect(session.liftFurniture(at(HEAVY).uid)).toBeDefined();
  expect(session.slideFurniture(at(LIGHT).uid, 'push')).toBeDefined();
  expect(session.liftFurniture(at(FAR).uid, true)).toBeDefined();
  expect(zaps()).toBe(0);
});

it.each([
  ['knocks the player out', { damage: 60, kind: 'blunt', sound: ZAP }],
  ['kills the player', { damage: 5000, kind: 'blunt', sound: ZAP }],
])('starts no job and moves no piece when the shock %s', (_name, shock) => {
  for (const [name, act] of Object.entries(ACTS)) {
    const yard = fencedYard(shock);
    const { session } = yard;
    const standing = () => [...session.entities.records].map(({ uid, pos }) => `${uid} ${pos.join()}`);
    const before = standing();

    act(yard);
    session.sim.scheduler.advance(5);

    expect(yard.zaps(), name).toBe(1);
    expect(session.sim.dead !== undefined || session.sim.body.unconscious, name).toBe(true);
    expect(session.entities.carrying(), name).toBeUndefined();
    expect(standing(), name).toEqual(before);
    expect(
      [...session.entities.records].filter(({ work }) => work),
      name,
    ).toEqual([]);
    expect(session.sim.actions.job, name).toBeUndefined();
    expect(session.queue.busy, name).toBe(false);
  }
});

it('leaves the job it starts running, even when the shock opens a wound', () => {
  const { session, at, damaged, zaps } = fencedYard({ damage: 30, kind: 'cut', sound: ZAP });
  arrange(session.crafting.repairEntity(REPAIR, damaged(HEAVY)), 'start the repair');
  expect(session.sim.body.worstBleedingTier).toBeDefined();

  for (let frame = 0; frame < 20; frame++) {
    session.frame(0.1);
  }

  expect(session.sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });
  expect(at(HEAVY).work!.work!.elapsed).toBeGreaterThan(0);
  expect(zaps()).toBe(1);
});

it('ends in the same state when the same handling is played again', () => {
  const play = () => {
    const { session, at, damaged, zaps } = fencedYard();
    arrange(session.crafting.repairEntity(REPAIR, damaged(HEAVY)), 'start the repair');
    for (let frame = 0; frame < 20; frame++) {
      session.frame(0.1);
    }
    session.sim.actions.stop();
    arrange(session.liftFurniture(at(LIGHT).uid), 'lift the light piece');
    session.frame(0.1);
    return { zaps: zaps(), state: session.snapshot({ worldId: 'w', characterId: 'c' }) };
  };

  const first = play();
  expect(first.zaps).toBe(2);
  expect(play()).toEqual(first);
});

it('gives no shock for loading a job, and one for continuing a job loaded paused', () => {
  const { session, at, damaged } = fencedYard();
  arrange(session.crafting.repairEntity(REPAIR, damaged(HEAVY)), 'start the repair');
  const play = (played: Yard['session']) => {
    for (let frame = 0; frame < 20; frame++) {
      played.frame(0.1);
    }
  };
  play(session);
  const workUid = at(HEAVY).work!.uid;
  const save = () => session.snapshot({ worldId: 'w', characterId: 'c' });
  const running = save();
  session.sim.actions.stop();
  const paused = save();

  const on = fencedYard(SHOCK, running);
  const before = on.at(HEAVY).work!.work!.elapsed;
  on.session.sim.paused = false;
  play(on.session);
  expect(on.at(HEAVY).work!.work!.elapsed).toBeGreaterThan(before);
  expect(on.zaps()).toBe(0);

  const taken = fencedYard(SHOCK, paused);
  expect(taken.zaps()).toBe(0);
  arrange(taken.session.crafting.act(workUid, 'continue'), 'continue the loaded job');
  play(taken.session);
  expect(taken.session.sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });
  expect(taken.zaps()).toBe(1);
});
