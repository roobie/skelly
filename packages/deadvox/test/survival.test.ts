import { readFileSync } from 'node:fs';
import { buildRegistry, type ContentSource } from '@skelly/engine/content';
import { simSecondsPerHour } from '@skelly/engine/internal/core/clock.ts';
import { swapConsumable } from '@skelly/engine/internal/core/consumableSlot.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { freshnessWord, isRotten, spoilage } from '@skelly/engine/internal/core/food.ts';
import { chargeOf, darkLightReason, drainLight } from '@skelly/engine/internal/core/lights.ts';
import { canSprint, consume, stepNeeds, stepStamina } from '@skelly/engine/internal/core/needs.ts';
import { gameHours, gameSeconds } from '@skelly/engine/internal/core/time.ts';
import { freshDropTarget, Inventory, type Item, ItemFactory, type Target, toggleLight } from '@skelly/engine/inventory';
import { Body, type Needs } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureFood, foodFixtureRegistry } from './foodFixture.ts';
import { BODY_TUNING_FIXTURE, Simulation } from './simulationFixture.ts';

const HOUR = simSecondsPerHour(BASE_CLOCK); // 450 simulation seconds
const fixtureBody = new Body(BODY_TUNING_FIXTURE);
const SPAWN_NEEDS: Needs = fixtureBody.spawnNeeds;
const STAMINA = fixtureBody.staminaRules;
const base = (file: string): ContentSource => {
  const source = `mods/skelly.deadvox.actors/${file}`;
  const data = JSON.parse(readFileSync(source, 'utf8'));
  return { source, data };
};
const firearmsFile = (file: string): ContentSource => {
  const source = `skelly.firearms/${file}`;
  const data = JSON.parse(readFileSync(`../mods/${source}`, 'utf8'));
  if (file === 'items-attachments.json') {
    data.items = data.items.filter((item: { id: string }) => item.id !== 'weapon_sling');
  }
  return { source, data };
};
const wearablesWithoutArmourInputs = (): ContentSource => {
  const source = 'skelly.wearables/wearables-items.json';
  const data = JSON.parse(readFileSync(`../mods/${source}`, 'utf8'));
  data.items = data.items.filter((item: { id: string }) => item.id !== 'taped_armour');
  return { source, data };
};
const electricItemsWithoutCrafting = (): ContentSource => {
  const source = 'skelly.electric-power/electric-power-items.json';
  const data = JSON.parse(readFileSync(`../mods/${source}`, 'utf8'));
  data.items = data.items.filter((item: { id: string }) => item.id !== 'headlamp');
  data.recipes = [];
  return { source, data };
};
const { registry } = buildRegistry(
  ['actors-sounds.json', 'actors-items.json']
    .map(base)
    .concat(
      [
        'firearms-items.json',
        'models-firearm-things.json',
        'sounds-firearms.json',
        'sounds-pump.json',
        'sounds-weapons.json',
        'items-ammunition.json',
        'items-attachments.json',
        'items-gun-parts.json',
        'models-gun-parts.json',
        'models-firearms.json',
        'models-attachments.json',
      ].map(firearmsFile),
    )
    .concat(
      [
        'skelly.ui/ui.json',
        'skelly.ui/ui-sounds.json',
        'skelly.melee-classes/damage-kinds.json',
        'skelly.melee-classes/melee-classes.json',
        'skelly.melee-classes/melee-sounds.json',
        'skelly.inventory/item-wear.json',
        'skelly.inventory/inventory.json',
        'skelly.materials/materials-items.json',
        'skelly.materials/models-materials.json',
        'skelly.medicine/medicine-items.json',
        'skelly.medicine/models-medicine.json',
        'skelly.basic-foods/basic-foods-items.json',
        'skelly.basic-foods/models-basic-foods.json',
        'skelly.packaged-foods/packaged-foods-items.json',
        'skelly.body/models-body.json',
        'skelly.body/wear-slots.json',
        'skelly.wearables/wearables-sounds.json',
        'skelly.wearables/models-wearables.json',
        'skelly.fuel/fuel-items.json',
        'skelly.containers/models-containers.json',
        'skelly.electronics/models-electronics.json',
        'skelly.light-sources/models-light-sources.json',
      ]
        .map((file) => ({
          source: file,
          data: JSON.parse(readFileSync(`../mods/${file}`, 'utf8')),
        }))
        .concat(wearablesWithoutArmourInputs(), electricItemsWithoutCrafting()),
    ),
);

/** Steps needs every simulation second, as the needs system does at 1×. */
const bodyAtHealth = (health: number): Body => {
  const body = new Body(BODY_TUNING_FIXTURE);
  body.damageHealth(100 - health);
  return body;
};
const tickLive = (needs: Needs, body: Body, hours: number): void => {
  const step = 1 / HOUR;
  for (let t = 0; t < hours - 1e-9; t += step) {
    stepNeeds(needs, body, Math.min(step, hours - t));
  }
};

describe('need rates', () => {
  it('drain calories and hydration and build fatigue over a game hour', () => {
    const sim = new Simulation({ seed: 1 });
    for (let i = 0; i < HOUR; i++) {
      sim.frame(1);
    }
    expect(sim.needs.calories).toBeLessThan(SPAWN_NEEDS.calories);
    expect(sim.needs.hydration).toBeLessThan(SPAWN_NEEDS.hydration);
    expect(sim.needs.fatigue).toBeGreaterThan(SPAWN_NEEDS.fatigue);
    expect(sim.body.health).toBe(100);
  });

  it('bring health back while needs are met, and take it while starving or parched', () => {
    const fed: Needs = {
      calories: 80,
      hydration: 80,
      fatigue: 10,
      stamina: 100,
      staminaRegenDelayRemainingSimSeconds: 0,
    };
    const fedBody = bodyAtHealth(50);
    stepNeeds(fed, fedBody, 5);
    expect(fedBody.health).toBeGreaterThan(50);

    const starving: Needs = {
      calories: 0,
      hydration: 80,
      fatigue: 10,
      stamina: 100,
      staminaRegenDelayRemainingSimSeconds: 0,
    };
    const starvingBody = bodyAtHealth(50);
    stepNeeds(starving, starvingBody, 5);
    expect(starvingBody.health).toBeLessThan(50);

    const both: Needs = {
      calories: 0,
      hydration: 0,
      fatigue: 10,
      stamina: 100,
      staminaRegenDelayRemainingSimSeconds: 0,
    };
    const bothBody = bodyAtHealth(50);
    stepNeeds(both, bothBody, 2);
    expect(bothBody.health).toBeLessThan(starvingBody.health);
  });
});

describe('catch-up', () => {
  it('lands where ticking every second does, across every threshold', () => {
    const caught = { ...SPAWN_NEEDS };
    const live = { ...SPAWN_NEEDS };
    const caughtBody = new Body(BODY_TUNING_FIXTURE);
    const liveBody = new Body(BODY_TUNING_FIXTURE);
    caughtBody.impact(10, 'torso');
    liveBody.impact(10, 'torso');
    const initialRegionDamage = caughtBody.regionDamage.torso;
    stepNeeds(caught, caughtBody, 16);
    tickLive(live, liveBody, 16);
    for (const need of ['calories', 'hydration', 'fatigue'] as const) {
      expect(caught[need]).toBeCloseTo(live[need], 6);
    }
    expect(caughtBody.health).toBeCloseTo(liveBody.health, 6);
    expect(caughtBody.health).toBeLessThan(100);
    expect(caughtBody.regionDamage.torso).toBeCloseTo(liveBody.regionDamage.torso, 6);
    expect(caughtBody.regionDamage.torso).toBeLessThan(initialRegionDamage);
  });

  it('starts and stops health coming back at the right moment', () => {
    const start: Needs = {
      calories: 31,
      hydration: 90,
      fatigue: 0,
      stamina: 100,
      staminaRegenDelayRemainingSimSeconds: 0,
    };
    const caught = { ...start };
    const live = { ...start };
    const caughtBody = bodyAtHealth(40);
    const liveBody = bodyAtHealth(40);
    stepNeeds(caught, caughtBody, 6);
    tickLive(live, liveBody, 6);
    expect(caughtBody.health).toBeGreaterThan(40);
    expect(liveBody.health).toBeCloseTo(caughtBody.health, 6);
  });
});

describe('food', () => {
  const foods = foodFixtureRegistry(registry);
  const beans = foods.items.get('fixture_keeps')!;

  it('projects freshness purely across the fixture shelf-life boundaries', () => {
    const item = new ItemFactory().create(foods, fixtureFood.id, 1, { madeAt: 100 });
    const before = structuredClone(item);
    expect(freshnessWord(fixtureFood, item, 109)).toBe('fresh');
    expect(freshnessWord(fixtureFood, item, 110)).toBe('going off');
    expect(isRotten(fixtureFood, item, 119.999)).toBe(false);
    expect(isRotten(fixtureFood, item, 120)).toBe(true);
    expect(spoilage(fixtureFood, item, 140)).toBeGreaterThan(1);
    expect(item).toEqual(before);
    const keeps = new ItemFactory().create(foods, beans.id);
    expect(spoilage(beans, keeps, 1e9)).toBeUndefined();
    expect(keeps.foodExposure).toBeUndefined();
  });

  it('feeds you', () => {
    const needs = { ...SPAWN_NEEDS };
    const full = fixtureBody.nourishmentScale;
    consume(needs, beans.food!, full);
    expect(needs.calories).toBeCloseTo(SPAWN_NEEDS.calories + (beans.food!.calories / full.kcal) * 100, 9);
    expect(needs.hydration).toBeCloseTo(SPAWN_NEEDS.hydration + (beans.food!.water / full.ml) * 100, 9);
  });
});

describe('flashlight', () => {
  const lit = () => {
    const inventory = new Inventory(registry);
    const light = inventory.create('flashlight');
    toggleLight(registry, light);
    return { inventory, light };
  };
  /** The registry's drain rate, the charge of a fresh battery and how long that charge lasts on. */
  const drain = () => {
    const { light } = lit();
    const rate = registry.items.get(light.type)!.consumableSlot!.drainPerGameHour;
    const full = chargeOf(registry, light)!;
    return { rate, full, lifetime: full / rate, batteryType: light.slots!.consumable!.type };
  };

  it('drains the registry rate in one step as ticking every second, and goes out when the battery dies', () => {
    const { rate, full, lifetime } = drain();
    expect(full).toBeGreaterThan(0);
    const caught = lit().light;
    const live = lit().light;
    expect([caught.on, live.on]).toEqual([true, true]);
    const span = lifetime * 0.75;
    expect(drainLight(registry, caught, gameSeconds(span))).toBeUndefined();
    const second = BASE_CLOCK.ratio;
    for (let t = 0; t < span - 1e-9; t += second) {
      drainLight(registry, live, gameSeconds(Math.min(second, span - t)));
    }
    expect(chargeOf(registry, caught)).toBeCloseTo(full - rate * span, 9);
    expect(chargeOf(registry, live)).toBeCloseTo(full - rate * span, 6);

    expect(drainLight(registry, caught, gameSeconds(lifetime))).toBeCloseTo(lifetime - span, 6);
    expect(caught.on).toBe(false);
    expect(chargeOf(registry, caught)).toBe(0);
    expect(toggleLight(registry, caught)).toBe(darkLightReason(registry, caught));
  });

  it('takes a fresh battery from a stack, and gives back the old one if it had charge left', () => {
    const { full, lifetime, batteryType } = drain();
    const { inventory, light } = lit();
    drainLight(registry, light, gameSeconds(lifetime / 2));
    const batteries = inventory.create(batteryType, 3);
    inventory.add(batteries, { kind: 'hand', side: 'left' });
    const feet = (): Target => ({ kind: 'pile', pos: [0, 0, 0] });
    expect(swapConsumable(inventory, light, batteries, feet)).toBeUndefined();
    expect(batteries.count).toBe(2);
    expect(chargeOf(registry, light)).toBe(full);
    const spent = inventory.pileAt([0, 0, 0])!.items[0]!.item;
    expect(spent.type).toBe(batteryType);
    expect(chargeOf(registry, spent)).toBeCloseTo(full / 2, 9);

    drainLight(registry, light, gameSeconds(lifetime * 2)); // dead
    expect(swapConsumable(inventory, light, batteries, feet)).toBeUndefined();
    expect(inventory.pileAt([0, 0, 0])!.items).toHaveLength(1); // the dead one is thrown away
    expect(swapConsumable(inventory, light, light, feet)).toBe(
      coreMessage(registry, 'wrongConsumable', { item: inventory.name(light).toLowerCase() }),
    );
  });

  const halfSpent = () => {
    const { inventory, light } = lit();
    drainLight(registry, light, gameHours(2));
    const old = light.slots!.consumable!;
    const batteries = inventory.create('aa_battery', 3);
    inventory.add(batteries, { kind: 'hand', side: 'left' });
    return { inventory, light, old, batteries };
  };

  it('refuses a swap when the old battery has no ground to land on, and keeps it fitted', () => {
    const { inventory, light, old, batteries } = halfSpent();
    inventory.landing = () => undefined;
    const spent = (item: Item) => freshDropTarget(inventory, item, [0, 0, 0]);
    expect(swapConsumable(inventory, light, batteries, spent)).toBe(coreMessage(inventory.registry, 'noLanding'));
    expect(light.slots!.consumable).toBe(old);
    expect(batteries.count).toBe(3);
  });

  it('plans where the old battery lands with the charge it comes out with', () => {
    const { inventory, light } = lit();
    const old = light.slots!.consumable!;
    const batteries = inventory.create('aa_battery', 3);
    inventory.add(batteries, { kind: 'hand', side: 'left' });
    // The feet pile has room only by merging into fresh batteries; the old one's charge, once written, won't merge.
    const feetPile: Target = { kind: 'pile', pos: [0, 0, 0] };
    expect(inventory.add(inventory.create('aa_battery'), feetPile)).toBe(true);
    while (inventory.add(inventory.create('flashlight'), feetPile)) {
      // Fill the pile until it refuses.
    }
    const partCharged = () => Object.assign(inventory.create('aa_battery'), { charges: chargeOf(registry, old)! / 2 });
    while (inventory.add(partCharged(), feetPile)) {
      // Fill the cells left between the lights.
    }
    const spent = (item: Item) => freshDropTarget(inventory, item, [0, 0, 0]);
    expect(swapConsumable(inventory, light, batteries, spent)).toBeUndefined();
    const at = inventory.locate(old);
    expect(at?.kind).toBe('pile');
    expect(at?.kind === 'pile' && at.pile.pos).not.toEqual([0, 0, 0]);
  });

  it('refuses a swap when the piles nearby are full, rather than losing the old battery', () => {
    const { inventory, light, old, batteries } = halfSpent();
    const pile: Target = { kind: 'pile', pos: [0, 0, 0] };
    const filler = () => Object.assign(inventory.create('aa_battery'), { charges: old.charges });
    while (inventory.add(filler(), pile)) {
      // Fill with the displaced footprint, without merging charged batteries.
    }
    expect(swapConsumable(inventory, light, batteries, () => pile)).toBe(
      coreMessage(inventory.registry, 'noGroundRoom'),
    );
    expect(light.slots!.consumable).toBe(old);
    expect(batteries.count).toBe(3);
  });
});

describe('stamina', () => {
  it('requires enough breath back to start another sprint after exhausting stamina', () => {
    const needs = { ...SPAWN_NEEDS };
    stepStamina(needs, needs.stamina / STAMINA.sprintPerSimSecond, true, STAMINA);
    expect(needs.stamina).toBe(0);
    expect(canSprint(needs, true, STAMINA)).toBe(false);
    stepStamina(needs, needs.staminaRegenDelayRemainingSimSeconds, false, STAMINA);
    const halfRecovery = STAMINA.windedBelow / STAMINA.recoverPerSimSecond / 2;
    stepStamina(needs, halfRecovery, false, STAMINA);
    expect(canSprint(needs, false, STAMINA)).toBe(false);
    stepStamina(needs, halfRecovery, false, STAMINA);
    expect(canSprint(needs, false, STAMINA)).toBe(true);
  });

  it('waits out the remaining simulation-time delay before stamina recovers', () => {
    const needs = { ...SPAWN_NEEDS };
    const delayed = { ...STAMINA, staminaRegenDelaySimSeconds: BODY_TUNING_FIXTURE.staminaRegenDelaySimSeconds };
    stepStamina(needs, needs.stamina / STAMINA.sprintPerSimSecond, true, delayed);
    expect(needs.stamina).toBe(0);
    const remaining = needs.staminaRegenDelayRemainingSimSeconds;
    expect(remaining).toBeGreaterThan(0);

    stepStamina(needs, remaining / 2, false, delayed);
    expect(needs.stamina).toBe(0);
    stepStamina(needs, remaining, false, delayed);
    expect(needs.stamina).toBeGreaterThan(0);
  });

  it('comes back at half speed when you are worn down', () => {
    const needs = { ...SPAWN_NEEDS, stamina: 0, hydration: 5 };
    stepStamina(needs, 1, false, STAMINA);
    expect(needs.stamina).toBe(STAMINA.recoverPerSimSecond * STAMINA.wornRecoveryFactor);
  });
});

describe('death', () => {
  /** Runs until death, continuing through interruptions if compressed; returns the simulation time. */
  const untilDeath = (sim: Simulation, compressed: boolean): number => {
    for (let frames = 0; !sim.dead; frames++) {
      if (compressed && !sim.compression.active) {
        sim.compress();
      }
      sim.frame(compressed ? 1 / 60 : 1);
      if (frames > 2_000_000) {
        throw new Error('never died');
      }
    }
    return sim.dead.time;
  };

  it('comes from thirst and hunger at the hour the rates say, compressed or not', () => {
    const expected = (40 / 3 + (100 - 8 * (40 / 3 - 7)) / 12) * HOUR; // about 17.4 game hours
    const live = new Simulation({ seed: 1 });
    const fast = new Simulation({ seed: 1 });
    const events = live.events.reader();
    expect(untilDeath(live, false)).toBeCloseTo(expected, -1);
    expect(untilDeath(fast, true)).toBeCloseTo(expected, -2);
    const cause = coreMessage(live.registry, 'causeThirstAndHunger');
    expect(live.dead!.cause).toBe(cause);
    expect(fast.dead!.cause).toBe(cause);
    // Nothing moves after death.
    const at = live.time;
    expect(live.frame(1)).toBe(0);
    expect(live.time).toBe(at);
    expect(events.read().filter((e) => e.kind === 'death')).toHaveLength(1);
  });

  it('comes from an injury, which interrupts until then', () => {
    const sim = new Simulation({ seed: 1 });
    sim.hurt(30, 'a fall');
    expect(sim.body.health).toBe(70);
    expect(sim.dead).toBeUndefined();
    sim.hurt(80, 'a fall');
    expect(sim.dead?.cause).toBe('a fall');
  });
});
