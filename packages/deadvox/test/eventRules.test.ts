import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { advanceEventRules } from '@skelly/engine/internal/core/eventRules.ts';
import { populationOutfitMix } from '@skelly/engine/internal/core/populationOutfits.ts';
import { ScenarioRun } from '@skelly/engine/internal/core/scenarioRun.ts';
import type { EventRuleDef } from '@skelly/engine/internal/core/schema.ts';
import { gameHours } from '@skelly/engine/internal/core/time.ts';
import { decodeSave, encodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { ACTIVE_ACTOR_RATE, dayPhaseAt } from '@skelly/engine/sim';
import { BlockEntities, Chunk, makeScale, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { fixtureActorFigures } from './fixtures/actorFigures.ts';
import { fixtureScenario, fixtureScenarioSources } from './fixtures/scenario.ts';
import { fixtureWorldOptions, formatVersion } from './snapshotTestSupport.ts';

const content = startupContent();
const { registry } = content;
const profile = [...registry.scenarios.values()][0]!;
const actor = [...registry.actors.values()][0]!;
/** A fused mass beside a humanoid, so the larger body takes the spread first though it is listed second. */
const mass = [...registry.actors.values()].find((type) => type.agent && type.model === 'fused-mass')!;
const humanoid = [...registry.actors.values()].find((type) => type.agent && type.model !== 'fused-mass')!;
const worldOptions = fixtureWorldOptions(content, profile.id);
const AFTER = gameHours(2);
/** Inside the one loaded chunk, beside the player. */
const NEAR: Vec3 = [4, 1, 4];
/** Far outside every loaded chunk and the active radius. */
const FAR: Vec3 = [320, 1, 320];

const waveRule = (
  at: Vec3,
  conditions: EventRuleDef['conditions'] = [],
  members: EventRuleDef['effects'][number]['members'] = [{ actor: actor.id, count: 2 }],
): EventRuleDef => ({
  id: 'fixture_wave',
  trigger: { kind: 'elapsed', afterGameHours: AFTER },
  conditions,
  effects: [{ kind: 'releaseHorde', members, at }],
});

const mixedRule = (at: Vec3) =>
  waveRule(
    at,
    [],
    [
      { actor: humanoid.id, count: 24 },
      { actor: mass.id, count: 2 },
    ],
  );

const fixture = (rule: EventRuleDef, restore?: Readonly<SaveSnapshot>, hiddenPlayer = false, pace = 1) => {
  const dayCycle = requireDayCycle(registry);
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      chunk.set(x, 0, z, registry.blockIds.get('concrete')!);
    }
  }
  world.addChunk(chunk);
  const entities = new BlockEntities(registry);
  const solid = worldSolid(world, registry, entities);
  const session = createSession({
    registry: { ...registry, dayCycle: { ...dayCycle, clockRatio: dayCycle.clockRatio * pace } },
    actorFigureFiles: stackActorFigureFiles(registry),
    scenario: { ...profile, eventRules: [rule] },
    world,
    entities,
    scale: makeScale(0.5),
    isSolid: solid,
    isOpaque: hiddenPlayer ? () => true : solid,
    ready: () => true,
    seed: 13,
    start: 43_200,
    spawn: [8.5, 1, 8.5],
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
    ...(restore ? { restore } : {}),
  });
  const capture = () => session.snapshot({ worldId: 'fixture-world', characterId: 'fixture-character' });
  /** Debug time travel, then a frame long enough for one zombie tick to see the new calendar. */
  const jump = (calendar: number) => {
    session.sim.setDebugCalendarTime(calendar);
    session.frame(1 / ACTIVE_ACTOR_RATE);
  };
  const due = session.scenarioRun!.startedAtGameTimestamp + AFTER;
  const fired = () => capture().character.scenarioRun!.eventsFiredAtGameTimestamp[rule.id];
  const released = () => capture().world.actors.hordes.filter(({ id }) => id.startsWith('event:')).length;
  return { session, capture, jump, due, fired, released };
};

const roundTrip = async (snapshot: Readonly<SaveSnapshot>): Promise<SaveSnapshot> =>
  (
    await decodeSave(await encodeSave(snapshot, { generation: 1, version: formatVersion, worldOptions }), {
      version: formatVersion,
      contentLookup: () => true,
    })
  ).snapshot;

describe('scenario event rules', () => {
  it('resolves a release horde’s mix at its creation point', () => {
    const rule = waveRule(NEAR);
    const released: { outfitMix?: string | undefined }[] = [];
    advanceEventRules({
      rules: [rule],
      run: new ScenarioRun('fixture', 0, undefined, { rules: [rule.id], dead: false }),
      calendar: AFTER,
      dayPhase: 'day',
      player: [0, 1, 0],
      registry,
      actors: {
        releaseHordes: (_id, _kinds, options) => {
          released.push(options);
        },
      },
      outfitMixAt: (position) =>
        populationOutfitMix(
          position,
          { areas: [{ bounds: { x0: 0, z0: 0, x1: 8, z1: 8 }, bottom: 0, top: 2, outfitMix: 'area' }] },
          [{ x0: 2, z0: 2, x1: 6, z1: 6, outfitMix: 'lot' }],
        ),
    });
    expect(released[0]!.outfitMix).toBe('lot');
  });

  it('preserves an arrived wave’s riled deadline through the save codec and session restore', async () => {
    const rule = waveRule(NEAR);
    const f = fixture(rule, undefined, true);
    f.jump(f.due);
    const walkSimSeconds = (3 * Math.hypot(8.5 - NEAR[0], 8.5 - NEAR[2]) * 0.5) / actor.speed.chaseMetresPerSimSecond;
    for (
      let frame = 0;
      frame < walkSimSeconds * 60 && f.capture().world.actors.hordes[0]?.riledUntilSimSeconds === undefined;
      frame++
    ) {
      f.session.frame(1 / 60);
    }
    const before = f.capture().world.actors.hordes[0]!;
    expect(before.mode).toBe('release');
    expect(before.riledUntilSimSeconds).toBeDefined();
    const restored = fixture(rule, await roundTrip(f.capture()), true);
    expect(restored.capture().world.actors.hordes[0]).toEqual(before);
  });

  it('fires an elapsed-time rule once, on the first tick at its time', () => {
    const f = fixture(waveRule(NEAR));
    f.jump(f.due - 1);
    expect(f.fired()).toBeUndefined();
    expect(f.released()).toBe(0);
    f.jump(f.due);
    const firedAt = f.fired()!;
    expect(firedAt).toBeGreaterThanOrEqual(f.due);
    expect(firedAt).toBeLessThanOrEqual(f.session.sim.calendar);
    expect(f.released()).toBe(1);
    for (let n = 0; n < 30; n++) {
      f.session.frame(1 / 60);
    }
    f.jump(f.due + AFTER);
    expect(f.fired()).toBe(firedAt);
    expect(f.released()).toBe(1);
  });

  it('releases every member kind of one rule in one tick, each as its own horde, with no two members overlapping', () => {
    const rule = mixedRule(FAR);
    const f = fixture(rule);
    f.jump(f.due);
    const { hordes, actors } = f.capture().world.actors;
    const released = hordes.filter(({ id }) => id.startsWith('event:'));
    expect(released.map(({ type }) => type)).toEqual(rule.effects[0]!.members.map((member) => member.actor));
    const members = actors.map((entry) => entry.actor).filter(({ agent }) => agent?.hordeId?.startsWith('event:'));
    expect(members).toHaveLength(rule.effects[0]!.members.reduce((sum, { count }) => sum + count, 0));
    for (const member of members) {
      expect(member.type).toBe(released.find(({ id }) => id === member.agent!.hordeId)!.type);
    }
    // Bodies collide as boxes, and a fused mass is turned to face the release centre, so it can reach any point
    // within its box's half diagonal (`packages/engine/src/core/physics.ts`, `overlapsBody`).
    const turned = (member: (typeof members)[number]) => registry.actors.get(member.type)!.model === 'fused-mass';
    const extents = ({ body }: (typeof members)[number]) => [body.halfWidth, body.halfDepth ?? body.halfWidth] as const;
    const overlap = (one: (typeof members)[number], other: (typeof members)[number]): boolean => {
      const [ax, , az] = one.agent!.hordeOffset!;
      const [bx, , bz] = other.agent!.hordeOffset!;
      const [aw, ad] = extents(one);
      const [bw, bd] = extents(other);
      if (turned(one) && turned(other)) {
        return Math.hypot(ax - bx, az - bz) < Math.hypot(aw, ad) + Math.hypot(bw, bd);
      }
      if (turned(one) || turned(other)) {
        // The turned body's reach, as a circle, against the other's box: the box's nearest point to its centre.
        const [cx, cz, reach, x, z, w, d] = turned(one)
          ? [ax, az, Math.hypot(aw, ad), bx, bz, bw, bd]
          : [bx, bz, Math.hypot(bw, bd), ax, az, aw, ad];
        const nx = Math.min(Math.max(cx, x - w), x + w);
        const nz = Math.min(Math.max(cz, z - d), z + d);
        return Math.hypot(cx - nx, cz - nz) < reach;
      }
      return Math.abs(ax - bx) < aw + bw && Math.abs(az - bz) < ad + bd;
    };
    const overlapping = members.flatMap((one, index) =>
      members.slice(index + 1).filter((other) => overlap(one, other)),
    );
    expect(overlapping).toEqual([]);
  });

  it.each([
    ['before', -1],
    ['after', 0],
  ])('fires exactly once across a save just %s its time', async (_label, offset) => {
    const first = fixture(mixedRule(NEAR));
    first.jump(first.due + offset);
    const restored = fixture(mixedRule(NEAR), await roundTrip(first.capture()));
    // A loaded game waits paused for the player to resume it.
    restored.session.sim.paused = false;
    restored.jump(restored.due + 60);
    expect(restored.released()).toBe(mixedRule(NEAR).effects[0]!.members.length);
    expect(Object.keys(restored.capture().character.scenarioRun!.eventsFiredAtGameTimestamp)).toEqual(['fixture_wave']);
    if (offset === 0) {
      expect(restored.fired()).toBe(first.fired());
    }
  });

  it('keeps a pending rule’s date when the day length changes across a save, and comes to it at the new pace', async () => {
    const pace = 4;
    const gameSecondsLeft = 60;
    const first = fixture(waveRule(NEAR));
    first.jump(first.due - gameSecondsLeft);
    const { due } = first;
    const left = due - first.session.sim.calendar;
    const restored = fixture(waveRule(NEAR), await roundTrip(first.capture()), false, pace);
    const { sim } = restored.session;
    expect(restored.due).toBe(due);
    expect(restored.fired()).toBeUndefined();
    expect(restored.released()).toBe(0);
    sim.paused = false;
    const loadedAt = sim.time;
    const simSecondsLeft = left / (requireDayCycle(registry).clockRatio * pace);
    while (restored.fired() === undefined && sim.time - loadedAt < 2 * simSecondsLeft) {
      restored.session.frame(1 / 60);
    }
    expect(restored.fired()).toBeGreaterThanOrEqual(due);
    expect(restored.released()).toBe(1);
    expect(sim.time - loadedAt).toBeGreaterThanOrEqual(simSecondsLeft - 1 / 60);
    expect(sim.time - loadedAt).toBeLessThan(simSecondsLeft + 2 / ACTIVE_ACTOR_RATE + 1 / 60);
  });

  it('fires at the same time whether its horde arrives in a loaded column near the player or far outside', () => {
    const firing = [NEAR, FAR].map((at) => {
      const f = fixture(waveRule(at));
      f.jump(f.due);
      expect(f.released()).toBe(1);
      return f.fired();
    });
    expect(firing[0]).toBeDefined();
    expect(firing[1]).toBe(firing[0]);
  });

  it('waits after its trigger until its day-phase condition holds', () => {
    const cycle = requireDayCycle(registry);
    const probe = fixture(waveRule(NEAR));
    const duePhase = dayPhaseAt(cycle, probe.due).phase;
    const other = (['night', 'day'] as const).find((phase) => phase !== duePhase)!;
    const f = fixture(waveRule(NEAR, [{ kind: 'dayPhase', phases: [other] }]));
    f.jump(f.due);
    expect(f.fired()).toBeUndefined();
    let calendar = f.due;
    while (dayPhaseAt(cycle, calendar).phase !== other) {
      calendar += 600;
    }
    f.jump(calendar);
    expect(f.fired()).toBeGreaterThanOrEqual(calendar);
    expect(f.released()).toBe(1);
  });

  it.each([
    ['below', 1, true],
    ['at', 2, true],
    ['above', 3, false],
  ] as const)('accepts a release whose members sum %s its scenario pack budget', (_label, second, accepted) => {
    const scenario = fixtureScenario();
    const sources = fixtureScenarioSources(scenario);
    const data = sources[0]!.data as {
      scenarios: unknown[];
      actors: { id: string; capability?: string[] }[];
      actorFigures: unknown[];
    };
    // A second kind that claims no capability, so the two do not compete for the first one's claims.
    const { capability: _claims, ...first } = data.actors[0]!;
    const secondKind = { ...first, id: 'fixture_second_actor' };
    data.actors.push(secondKind);
    data.actorFigures.push(...fixtureActorFigures(secondKind));
    data.scenarios = [
      {
        ...scenario,
        hordeCountBudget: 3,
        eventRules: [
          {
            id: 'fixture_rule',
            trigger: { kind: 'elapsed', afterGameHours: 1 },
            effects: [
              {
                kind: 'releaseHorde',
                members: [
                  { actor: 'fixture_settlement_actor', count: 1 },
                  { actor: 'fixture_second_actor', count: second },
                ],
                at: [0, 1, 0],
              },
            ],
          },
        ],
      },
    ];
    const result = buildRegistry(sources);
    expect(result.registry.scenarios.has(scenario.id)).toBe(accepted);
    expect(result.issues.some((issue) => issue.path.endsWith('.eventRules[0].effects[0].members'))).toBe(!accepted);
  });

  it('requires an authored horde count budget for a wave', () => {
    const scenario = fixtureScenario();
    const sources = fixtureScenarioSources(scenario);
    const data = sources[0]!.data as { scenarios: unknown[] };
    data.scenarios = [
      {
        ...scenario,
        eventRules: [
          {
            id: 'fixture_rule',
            trigger: { kind: 'elapsed', afterGameHours: 1 },
            effects: [
              { kind: 'releaseHorde', members: [{ actor: 'fixture_settlement_actor', count: 1 }], at: [0, 1, 0] },
            ],
          },
        ],
      },
    ];
    const result = buildRegistry(sources);
    expect(result.registry.scenarios.has(scenario.id)).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        source: 'scenario-fixture.json',
        path: 'scenarios[0].eventRules[0].effects[0].members',
        message: 'needs an authored horde count budget',
      }),
    );
  });

  it('rejects an invalid horde count budget in the scenario content', () => {
    const scenario = fixtureScenario();
    const sources = fixtureScenarioSources(scenario);
    const data = sources[0]!.data as { scenarios: unknown[] };
    data.scenarios = [{ ...scenario, hordeCountBudget: 0 }];
    const result = buildRegistry(sources);
    expect(result.registry.scenarios.has(scenario.id)).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ source: 'scenario-fixture.json', path: 'scenarios[0].hordeCountBudget' }),
    );
  });

  it.each([
    ['an unadmitted trigger kind', { trigger: { kind: 'area' } }, '.trigger.kind', 'elapsed'],
    ['a missing actor type', {}, '.members[0].actor', 'no actor type'],
    [
      'a repeated member kind',
      {
        effects: [
          {
            kind: 'releaseHorde',
            members: [
              { actor: 'fixture_settlement_actor', count: 1 },
              { actor: 'fixture_settlement_actor', count: 1 },
            ],
            at: [0, 1, 0],
          },
        ],
      },
      '.members[1].actor',
      'duplicate member',
    ],
    [
      'a member kind without an agent',
      {
        effects: [{ kind: 'releaseHorde', members: [{ actor: 'fixture_passive_actor', count: 1 }], at: [0, 1, 0] }],
      },
      '.members[0].actor',
      'cannot join a horde',
    ],
    ['a duplicate id', 'duplicate', '.id', 'duplicate event rule'],
  ] as const)('rejects a scenario whose rule has %s', (_label, change, pathEnd, message) => {
    const scenario = fixtureScenario();
    const rule = {
      id: 'fixture_rule',
      trigger: { kind: 'elapsed', afterGameHours: 1 },
      effects: [{ kind: 'releaseHorde', members: [{ actor: 'missing_fixture_zombie', count: 1 }], at: [0, 1, 0] }],
    };
    const rules = change === 'duplicate' ? [rule, rule] : [{ ...rule, ...change }];
    const sources = fixtureScenarioSources(scenario);
    const data = sources[0]!.data as {
      scenarios: unknown[];
      actors: { id: string; capability?: string[]; agent?: unknown }[];
      actorFigures: unknown[];
    };
    // A kind that stands passive: no agent to move it, and no capability claims to compete with the first kind's.
    const { capability: _claims, agent: _agent, ...passive } = { ...data.actors[0]!, id: 'fixture_passive_actor' };
    data.actors.push(passive);
    data.actorFigures.push(...fixtureActorFigures(passive));
    data.scenarios = [{ ...scenario, outbreakAgeGameHours: 24, eventRules: rules }];
    const rejected = buildRegistry(sources);
    expect(
      rejected.issues.some(
        (issue) =>
          issue.path.includes('.eventRules') &&
          issue.path.endsWith(pathEnd) &&
          `${issue.path} ${issue.message}`.includes(message),
      ),
    ).toBe(true);
    expect(rejected.registry.scenarios.has(scenario.id)).toBe(false);
  });
});
