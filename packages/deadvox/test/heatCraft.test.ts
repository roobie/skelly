// Recipes that need heat, alone and beside a powered machine (`docs/heat.md`, "Heat for recipes").

import type { Registry } from '@skelly/engine/content';
import { requirementStatus } from '@skelly/engine/internal/core/crafting.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { gameSeconds, simSeconds, simTimestamp } from '@skelly/engine/internal/core/time.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import { decodeSave } from '@skelly/engine/save';
import { dayPhaseAt } from '@skelly/engine/sim';
import type { BlockEntity, Vec3 } from '@skelly/engine/world';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { overlayContent } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { bashStrikeFixture } from './fixtures/bodyStrike.ts';
import { MACHINE, MILL_MINUTES, machine, machineContent, machineSession } from './fixtures/machineSession.ts';
import { batteryType, device, generator, generatorType, plantLamp } from './powerCableFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const STOVE = 'heat_fixture_stove';
const KILN = 'heat_fixture_kiln';
const LONG = 'heat_fixture_long_stove';
const WOOD = 'heat_fixture_wood';
const STARTER = 'heat_fixture_starter';
const CHARCOAL = 'heat_fixture_charcoal';
/** A consumer the generator cannot carry beside the machine, admitted after it. */
const LATE = 'heat_fixture_late';
/** A panel that gives nothing at night and, from dawn, more than the machine draws. */
const SUN = 'heat_fixture_sun';
const SUN_WATTS = 1800;
/** Heat alone, by hand. */
const ROAST = 'heat_fixture_roast';
const SLIVER = 'heat_fixture_sliver';
/** Heat and the powered machine together. */
const FIRE_MILL = 'heat_fixture_fire_mill';
/** Heat only the kiln gives. */
const SMELT = 'heat_fixture_smelt';
/** Game seconds one unit of fuel burns. */
const UNIT = 60;
const ROAST_SECONDS = 300;
const MILL_SECONDS = MILL_MINUTES * 60;

const heatSource = (id: string, level: number, breach = { minimumStrength: 1, durability: 100_000 }) => ({
  id,
  name: id,
  size: [1, 1, 1],
  color: '#777777',
  material: 'steel',
  massKg: 80,
  breach,
  container: { pockets: [{ grid: [4, 4], handlingSimSeconds: 0.5 }] },
  heatSource: { level, pocket: 0, fuels: ['wood'] },
  ruin: { debris: [] },
});
const recipe = (id: string, seconds: number, extra: object) => ({
  id,
  category: 'materials',
  tags: ['wood'],
  searchTerms: [],
  result: { item: 'wooden_plank', count: 1 },
  qualities: {},
  skills: {},
  timeGameMinutes: gameSeconds(seconds),
  components: [[{ item: 'stick', count: 2 }]],
  ...extra,
});

const content: Registry = overlayContent(
  {
    ...machineContent,
    recipes: new Map(machineContent.recipes)
      .set(ROAST, recipe(ROAST, ROAST_SECONDS, { heat: { level: 1 } }))
      // Half a microsecond longer than the roast.
      .set(SLIVER, recipe(SLIVER, ROAST_SECONDS + 0.000_000_5, { heat: { level: 1 } }))
      .set(FIRE_MILL, recipe(FIRE_MILL, MILL_SECONDS, { heat: { level: 1 }, workstation: 'fixture_machine' }))
      .set(SMELT, recipe(SMELT, ROAST_SECONDS, { heat: { level: 2 } })),
  },
  [
    {
      source: 'heat-fixture',
      data: {
        items: [
          {
            id: WOOD,
            name: WOOD,
            category: 'material',
            size: [1, 1],
            weight: 1,
            stack: 99,
            workInProgress: false,
            fuel: { kind: 'wood', burnTimeGameMinutes: UNIT / 60 },
          },
          {
            id: CHARCOAL,
            name: CHARCOAL,
            category: 'material',
            size: [1, 1],
            weight: 1,
            workInProgress: false,
            fuel: { kind: 'charcoal', burnTimeGameMinutes: UNIT / 60 },
          },
          {
            id: STARTER,
            name: STARTER,
            category: 'tool',
            workInProgress: false,
            size: [1, 1],
            weight: 1,
            igniter: { capacity: 9, perIgnition: 1 },
          },
        ],
        furniture: [
          // A single blow ruins the stove.
          heatSource(STOVE, 1, { minimumStrength: 0.1, durability: 1 }),
          heatSource(KILN, 2),
          { ...heatSource(LONG, 1), size: [1, 3, 6] },
          {
            id: SUN,
            name: SUN,
            size: [1, 1, 1],
            color: '#777777',
            material: 'steel',
            massKg: 80,
            breach: { minimumStrength: 0.1, durability: 100_000 },
            power: { device: SUN, fuelLitres: 0, enabled: true },
          },
          {
            id: LATE,
            name: LATE,
            size: [1, 1, 1],
            color: '#777777',
            material: 'steel',
            massKg: 80,
            breach: { minimumStrength: 0.1, durability: 100_000 },
            power: { device: LATE, fuelLitres: 0, enabled: false },
          },
        ],
        powerDevices: [
          { id: LATE, kind: 'consumer', priority: 5, demandWatts: 900 },
          { id: SUN, kind: 'solar', priority: 0, outputWatts: { night: 0, dawn: SUN_WATTS, day: SUN_WATTS, dusk: 0 } },
        ],
      },
    },
  ],
);

const piece = (type: string, pos: Vec3) => ({ type, pos, size: [1, 1, 1] as Vec3, facing: 'n' as const });
const stove = piece(STOVE, [6, 1, 5]);
const otherStove = piece(STOVE, [6, 1, 4]);
const late = device(LATE, [4, 1, 3], 'plant');
const cell: PlacedPowerDevice = { ...device(batteryType, [4, 1, 6], 'plant'), stored: 1 };

const bench = ({
  restore,
  pieces = [stove],
  extra = [],
  litres,
  startAt,
  base = content,
  piecesSolid,
}: {
  piecesSolid?: boolean;
  /** The fixture's content, or a variant of it. */
  base?: Registry;
  startAt?: number;
  restore?: SaveSnapshot;
  pieces?: ReturnType<typeof piece>[];
  extra?: PlacedPowerDevice[];
  /** What the generator's tank holds, so that it runs dry at a known time. */
  litres?: number;
} = {}) => {
  const supplier = base.furniture.get(generatorType)!;
  const made = machineSession({
    ...(restore ? { restore } : {}),
    content:
      litres === undefined
        ? base
        : {
            ...base,
            furniture: new Map(base.furniture).set(generatorType, {
              ...supplier,
              power: { ...supplier.power!, fuelLitres: litres },
            }),
          },
    recipes: [ROAST, FIRE_MILL, SMELT, SLIVER],
    pieces,
    extra,
    ...(startAt === undefined ? {} : { startAt }),
    ...(piecesSolid === undefined ? {} : { piecesSolid }),
  });
  const { session } = made;
  const { inventory } = session;
  const stoveAt = (at: { pos: Vec3 }): BlockEntity => session.entities.atOrigin(at.pos)!;
  /** Puts `units` of wood in a firebox and lights it with an igniter taken in hand and put down again. */
  const light = (units: number, at: { pos: Vec3 } = stove) => {
    if (
      units > 0 &&
      !inventory.add(inventory.create(WOOD, units), { kind: 'furniture', entity: stoveAt(at), pocket: 0 })
    ) {
      throw new Error('Could not stock the firebox');
    }
    const starter = inventory.create(STARTER);
    const held = inventory.add(starter, { kind: 'hand', side: 'left' });
    const refusal = session.survival.setFire(stoveAt(at), true);
    if (!(held && refusal === undefined && inventory.move(starter, { kind: 'pile', pos: [5, 1, 5] }).ok)) {
      throw new Error(`Could not light the fire: ${refusal}`);
    }
  };
  const start = (id: string) => {
    const refused = session.crafting.start(id);
    if (refused !== undefined) {
      throw new Error(`The job did not start: ${JSON.stringify(refused)}`);
    }
  };
  const work = () => made.work()!.work!;
  /**
   * Holds a job just started until the fires already lit have only its own length left to burn, so that both end
   * together. `units` is what the only fire was lit with.
   */
  const endWithFire = (units: number) => {
    session.sim.actions.stop();
    session.sim.scheduler.advance((units * UNIT - work().duration) / session.sim.clock.ratio);
    const refused = session.crafting.act(made.work()!.uid, 'continue');
    if (refused !== undefined) {
      throw new Error(`The job did not continue: ${JSON.stringify(refused)}`);
    }
  };
  return {
    ...made,
    endWithFire,
    light,
    start,
    work,
    elapsed: () => work().elapsed,
    stopped: () => session.sim.actions.job!.stopped,
    continueWork: () => session.crafting.act(made.work()!.uid, 'continue'),
    run: (seconds: number) => session.sim.scheduler.advance(seconds / session.sim.clock.ratio),
    planks: () => [...inventory.items()].filter(({ item }) => item.type === 'wooden_plank').length,
  };
};

type Bench = ReturnType<typeof bench>;
/** Energy the battery has delivered, in joules, after the network is brought to now. */
const drawn = (f: Bench) => {
  f.session.inventory.settlePower();
  const spec = content.powerDevices.get(batteryType)!;
  if (spec.kind !== 'battery') {
    throw new Error('Not a battery');
  }
  const state = f.session.power!.network.snapshot().devices.find((entry) => entry.type === batteryType)!;
  return (spec.capacityWh * 3600 - state.storedMicrojoules / 1_000_000) * spec.dischargeEfficiency;
};
const watts = (type: string) => {
  const spec = content.powerDevices.get(type)!;
  if (spec.kind !== 'consumer') {
    throw new Error('Not a consumer');
  }
  return spec.demandWatts;
};
/** The plant run from its battery alone, so that what is drawn can be read from it. */
const onBattery = ({ stored = 1, ...options }: Parameters<typeof bench>[0] & { stored?: number } = {}) => {
  const f = bench({ ...options, extra: [{ ...cell, stored }, ...(options.extra ?? [])] });
  if (!options.restore) {
    f.press(generator, false);
    // The plant's lamp would draw from the battery too.
    f.press(plantLamp, false);
  }
  return f;
};

describe('a recipe that needs heat alone', () => {
  it('works only while a fire burns, keeps its inputs when it goes out, and resumes on any fire in reach', () => {
    const f = bench({ pieces: [stove, otherStove] });
    f.light(3);
    f.start(ROAST);
    const loose = f.sticks();
    f.run(ROAST_SECONDS);

    expect(f.stopped()).toBe(true);
    expect(f.elapsed()).toBeCloseTo(3 * UNIT, 2);
    expect(f.work().components.length).toBeGreaterThan(0);
    expect(f.sticks()).toBe(loose);
    expect(f.continueWork()).toMatchObject({ key: 'heatNotLit' });
    f.run(ROAST_SECONDS);
    expect(f.elapsed()).toBeCloseTo(3 * UNIT, 2);

    f.light(5, otherStove);
    f.run(UNIT);
    expect(f.stopped(), 'a fire relit restarts nothing').toBe(true);
    expect(f.continueWork()).toBeUndefined();
    const left = f.work().duration - f.elapsed();
    const from = f.session.sim.calendar;
    while (f.planks() === 0 && f.session.sim.calendar - from < ROAST_SECONDS) {
      f.run(1);
    }
    expect(f.planks()).toBe(1);
    expect(f.session.sim.calendar - from).toBeCloseTo(left, -0.5);
  });

  it('keeps the time worked up to the moment the fire is put out', () => {
    const f = bench();
    f.light(3);
    f.start(ROAST);
    // To a tick of the network, then half way to the next, which would otherwise move the job.
    const tick = f.session.sim.clock.ratio;
    const sinceTick = tick / 2;
    f.run(8 * tick);
    const before = f.elapsed();
    f.run(sinceTick);
    expect(f.session.survival.setFire(f.session.entities.atOrigin(stove.pos)!, false)).toBeUndefined();

    expect(f.elapsed()).toBeCloseTo(before + sinceTick, 2);
  });

  it('goes on when one of two fires goes out', () => {
    const f = bench({ pieces: [stove, otherStove] });
    f.light(2);
    f.light(9, otherStove);
    f.start(ROAST);
    f.run(ROAST_SECONDS + UNIT);
    expect(f.planks()).toBe(1);
  });

  it('is done, not paused, when its fire goes out as it finishes', () => {
    const f = bench();
    const units = ROAST_SECONDS / UNIT + 1;
    f.light(units);
    f.start(ROAST);
    f.endWithFire(units);
    f.run(ROAST_SECONDS + UNIT);
    expect(f.planks()).toBe(1);
  });

  it('is done when its last moments are credited in fractions of a second', () => {
    const f = bench();
    const units = ROAST_SECONDS / UNIT + 1;
    f.light(units);
    f.start(ROAST);
    f.endWithFire(units);
    f.run(f.work().duration - 1);
    for (let step = 0; step < 100 && f.planks() === 0; step += 1) {
      f.run(0.01);
      f.session.inventory.settlePower();
    }
    f.run(UNIT);
    expect(f.planks()).toBe(1);

    // Rounding forgives what adding up loses, never what a job's own length asks for.
    const longer = bench();
    longer.light(units);
    longer.start(SLIVER);
    const whole = Math.floor(longer.work().duration * 1000) / 1000;
    longer.run(whole);
    longer.session.inventory.settlePower();
    expect(longer.elapsed()).toBeCloseTo(whole, 4);
    expect(longer.elapsed()).toBeLessThan(longer.work().duration);
    longer.run(UNIT);
    expect(longer.planks()).toBe(1);
  });
});

describe('what a refusal for heat says', () => {
  it('tells no source from one too weak and from one that is not lit', () => {
    const none = bench({ pieces: [] });
    expect(none.session.crafting.start(SMELT)).toMatchObject({ key: 'heatNotInReach' });

    const weak = bench();
    expect(weak.session.crafting.start(SMELT)).toMatchObject({ key: 'heatTooWeak' });

    const cold = bench();
    expect(cold.session.crafting.start(ROAST)).toMatchObject({ key: 'heatNotLit' });
  });

  it('calls a fire that has burnt out, but is not yet settled, not lit', () => {
    const f = bench();
    f.light(1);
    // Past the fire's end and short of the next tick that would settle it.
    f.run(UNIT + 2);
    expect(f.session.entities.atOrigin(stove.pos)!.fire?.lit).toBe(true);
    const status = requirementStatus(content.recipes.get(ROAST)!, f.session.reach(), f.session.character);
    expect(status.heatRefusal).toMatchObject({ key: 'heatNotLit' });
  });

  it('counts no lower fire towards a hotter one', () => {
    const low = bench();
    low.light(5);
    expect(low.session.crafting.start(SMELT)).toMatchObject({ key: 'heatTooWeak' });

    const both = bench({ pieces: [stove, piece(KILN, [6, 1, 4])] });
    both.light(5);
    expect(both.session.crafting.start(SMELT)).toMatchObject({ key: 'heatNotLit' });
    both.light(5, otherStove);
    expect(both.session.crafting.start(SMELT)).toBeUndefined();
  });

  it('says it is the power that is missing when the fire burns', () => {
    const f = bench();
    f.light(5);
    f.press(generator, false);
    expect(f.session.crafting.start(FIRE_MILL)).toMatchObject({ key: 'machineNoPower' });
  });
});

describe('the content check on a recipe that needs heat', () => {
  /** The same kiln, taking only a fuel the hotter cases can leave out of the world. */
  const kiln = content.furniture.get(KILN)!;
  const checked: Registry = {
    ...content,
    furniture: new Map(content.furniture).set(KILN, {
      ...kiln,
      heatSource: { ...kiln.heatSource!, fuels: ['charcoal'] },
    }),
    recipes: new Map([[SMELT, content.recipes.get(SMELT)!]]),
  };
  const makes = (furniture: string[], items: string[]) => {
    const bounds = createWorldBounds();
    for (const id of furniture) {
      addPlacedToBounds(bounds, { furniture: id, count: 1, removable: false, nonEssential: true, origin: 't' });
    }
    for (const type of ['stick', ...items]) {
      addItemToBounds(bounds, { type, count: 9, minCondition: 1, maxCondition: 1, origin: 't' });
    }
    const input = buildWorldClosureInput({ registry: checked, bounds, startingKnownRecipes: new Set([SMELT]) });
    return computeClosure(input).admittedRecipes.has(SMELT);
  };

  it.each([
    { world: 'a hot enough source with its fuel and an igniter', sources: [KILN], has: [CHARCOAL, STARTER], met: true },
    { world: 'no fuel the hot source takes, beside a low fire', sources: [KILN, STOVE], has: [WOOD, STARTER] },
    { world: 'nothing to light it with', sources: [KILN], has: [CHARCOAL] },
    { world: 'only a low source', sources: [STOVE], has: [WOOD, CHARCOAL, STARTER] },
    { world: 'no source at all', sources: [], has: [CHARCOAL, STARTER] },
  ])('is met or not by $world', ({ sources, has, met = false }) => {
    expect(makes(sources, has)).toBe(met);
  });
});

describe('a job that needs both heat and a powered machine', () => {
  it('draws no power once its fire is out, and leaves the supply to another consumer', () => {
    const f = bench({ extra: [late] });
    f.light(10);
    f.start(FIRE_MILL);
    f.press(late, true);
    expect(f.supply(late)).not.toBe('powered');
    f.run(12 * UNIT);
    expect(f.stopped()).toBe(true);
    expect(f.elapsed()).toBeCloseTo(10 * UNIT, 2);
    expect(f.supply(late)).toBe('powered');
  });

  it('draws for the time it was heated and no longer, however long the step', () => {
    const f = onBattery();
    f.light(10);
    f.start(FIRE_MILL);
    // Steps of sped-up time that do not end where the fire does.
    for (let frame = 0; frame < 1000 && !f.stopped(); frame += 1) {
      f.session.sim.scheduler.advance(0.7, 30);
    }
    expect(f.elapsed()).toBeCloseTo(10 * UNIT, 2);
    expect(drawn(f)).toBeCloseTo(watts(machine.type) * 10 * UNIT, -1);
  });

  it('counts only the time it had both, with the power back before the fire ends', () => {
    const f = onBattery();
    f.light(15);
    f.start(FIRE_MILL);
    f.run(5 * UNIT);
    f.press(machine, false);
    f.run(4 * UNIT);
    expect(f.stopped()).toBe(true);
    const done = f.elapsed();
    f.press(machine, true);
    f.run(UNIT);
    expect(f.elapsed()).toBe(done);
    expect(f.continueWork()).toBeUndefined();
    f.run(10 * UNIT);
    // Fifteen units of fire, less the five that burned with no work on.
    expect(f.elapsed()).toBeCloseTo(10 * UNIT, 0);
    expect(drawn(f)).toBeCloseTo(watts(machine.type) * f.elapsed(), -1);
  });

  it('counts nothing more when the fire ends before the power is back', () => {
    const f = onBattery();
    f.light(8);
    f.start(FIRE_MILL);
    f.run(5 * UNIT);
    f.press(machine, false);
    f.run(5 * UNIT);
    const done = f.elapsed();
    expect(done).toBeCloseTo(5 * UNIT, 0);
    f.press(machine, true);
    expect(f.continueWork()).toMatchObject({ key: 'heatNotLit' });
    f.run(UNIT);
    expect(f.elapsed()).toBe(done);
    expect(drawn(f)).toBeCloseTo(watts(machine.type) * done, -1);
  });

  it('is done, not paused, when the power and the fire end as it finishes', () => {
    const units = MILL_SECONDS / UNIT + 1;
    // A litre an hour, so the tank lasts as long as the wood does from the start.
    const f = bench({ litres: (units * UNIT) / 3600 });
    f.light(units);
    f.start(FIRE_MILL);
    f.endWithFire(units);
    f.run(MILL_SECONDS + UNIT);
    expect(f.planks()).toBe(1);
  });

  it.each([
    { supply: 'only after the fire is out', units: 8 },
    { supply: 'while the fire still burns', units: 12 },
  ])('counts only the time it had both, with the supply lost and back $supply by itself', ({ units }) => {
    // The battery runs dry under the work, and the panel takes over at dawn.
    const stored = 0.05;
    const spec = content.powerDevices.get(batteryType)!;
    if (spec.kind !== 'battery') {
      throw new Error('Not a battery');
    }
    const { dawn } = dayPhaseAt(BASE_DAY_CYCLE, 0);
    const span = 900;
    // A game starts on a whole second, ten minutes short of dawn.
    const f = onBattery({ stored, startAt: Math.round(dawn) - 600, extra: [device(SUN, [2, 1, 5], 'plant')] });
    const battery = () => f.session.power!.network.snapshot().devices.find((entry) => entry.type === batteryType)!;
    f.light(units);
    f.start(FIRE_MILL);
    const dryAfter = ((battery().storedMicrojoules / 1_000_000) * spec.dischargeEfficiency) / watts(MACHINE);
    const dawnAfter = dawn - f.session.sim.calendar;
    // One advance of the network over the whole span, so nothing looks at the job in between.
    f.session.power!.network.advance(simTimestamp(f.session.sim.time + span / f.session.sim.clock.ratio));

    const both = Math.max(0, units * UNIT - dawnAfter);
    expect(f.elapsed()).toBeCloseTo(dryAfter + both, 1);
    const charged = (SUN_WATTS * (span - dawnAfter) - watts(MACHINE) * both) * spec.chargeEfficiency;
    expect(battery().storedMicrojoules / 1_000_000).toBeCloseTo(charged, -1);
  });

  it('keeps and charges for the work done when its last-unit stove is destroyed between ticks', () => {
    const f = onBattery();
    f.light(1);
    f.start(FIRE_MILL);
    const tick = f.session.sim.clock.ratio;
    f.run(3 * tick);
    const before = f.elapsed();
    f.run(tick / 2);
    const target = f.session.entities.atOrigin(stove.pos)!;
    expect(f.session.bashFurniture(target, { strength: 100, kind: 'blunt' })).toBe('ruined');

    expect(f.elapsed()).toBeCloseTo(before + tick / 2, 2);
    expect(drawn(f)).toBeCloseTo(watts(MACHINE) * f.elapsed(), -1);
  });

  it('keeps and charges for the work done when an actor shoves its fire out of reach', () => {
    const bash = bashStrikeFixture(content, { impulse: 80 });
    // A basher that looks for no way round what stands in it.
    const shambler = content.actors.get('shambler')!;
    const agent = shambler.agent!;
    const wander = { ...agent.wander, wayAroundReachMetres: 0.01 };
    const basher = bash.bashing({ ...shambler, agent: { ...agent, wander } });
    // Long, its near end at the edge of reach, so that a shove along it takes it away; too tall to step onto. The
    // actor comes at the player from the side, meets it near that end and shoves it on.
    const long = { ...piece(LONG, [9, 1, 5]), size: [1, 3, 6] as Vec3 };
    const f = onBattery({
      pieces: [long],
      piecesSolid: true,
      base: {
        ...content,
        meleeClasses: new Map(bash.meleeClasses),
        damageKinds: new Map(bash.damageKinds),
        actors: new Map(content.actors).set(basher.id, basher),
      },
    });
    f.light(10, long);
    f.start(FIRE_MILL);
    const from = f.session.sim.calendar;
    const target = f.session.entities.atOrigin(long.pos)!;
    expect(f.session.inventory.canReachEntity(target)).toBe(true);
    f.session.actors.add(basher, [13, 1, 6], [-1, 0, -0.06]);
    for (let frame = 0; frame < 30 * 60 && target.pos[2] === long.pos[2]; frame += 1) {
      f.session.frame(1 / 60);
    }

    expect(f.session.inventory.canReachEntity(target), 'shoved out of reach').toBe(false);
    const worked = f.session.sim.calendar - from;
    expect(f.elapsed()).toBeCloseTo(worked, 0);
    expect(drawn(f)).toBeCloseTo(watts(MACHINE) * f.elapsed(), -1);
  });

  it('moves neither the work nor the battery when a save takes the next unit of fuel between ticks', () => {
    const [saved, unsaved] = [false, true].map(() => {
      const f = onBattery();
      f.light(2);
      f.start(FIRE_MILL);
      // Past the first unit's end and short of the network's next tick, so the next unit is still in the firebox.
      f.run(UNIT + 2);
      return f;
    }) as [Bench, Bench];
    saved.session.snapshot({ worldId: 'heat-world', characterId: 'miller' });
    const state = (f: Bench) => ({ elapsed: f.elapsed(), power: f.session.power!.network.snapshot().devices });

    expect(state(saved)).toEqual(state(unsaved));
  });

  it('comes back from a save made within a step the fire ends in', async () => {
    const f = onBattery();
    f.light(3);
    f.start(FIRE_MILL);
    f.run(3 * UNIT - 8);
    // Between the power system's ticks, short of the fire's end.
    f.session.sim.frame(simSeconds(0.13));
    const snapshot = f.session.snapshot({ worldId: 'heat-world', characterId: 'miller' });
    const { snapshot: saved } = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => lookupSaveContent(content, ...query),
    });
    const restored = onBattery({ restore: saved });
    expect(restored.elapsed()).toBe(f.elapsed());
    restored.run(2 * UNIT);
    expect(restored.stopped()).toBe(true);
    expect(restored.elapsed()).toBeCloseTo(3 * UNIT, 2);
    expect(drawn(restored)).toBeCloseTo(watts(machine.type) * 3 * UNIT, -1);
  });
});
