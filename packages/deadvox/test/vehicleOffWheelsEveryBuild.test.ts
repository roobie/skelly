/**
 * A whole build taken off its wheels and put back, through the player's own jobs on the game's own physics
 * (`packages/deadvox/docs/vehicles.md`, "A car without wheels").
 */

import process from 'node:process';
import type { Registry } from '@skelly/engine/content';
import { vehicleSiteName } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { sweepGroup } from './sweeps.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { fleet } from './vehicleFleetSupport.ts';
import {
  finish,
  leftAs,
  misses,
  reloaded,
  type Start,
  type Stood,
  takeOff,
  wheelSites,
} from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';

beforeAll(async () => void (await loadSolver()));

/** A car, a van-sized one, a 4×4 and a truck for the harder ground; the flat is the whole fleet's. */
const BLUEPRINTS = ['saloon', 'hatchback', 'classic_4x4', 'military_cargo_truck'];

const builds = fleet();

const trackRaised = (content: Registry): Registry => ({
  ...content,
  vehiclePartKinds: new Map(
    [...content.vehiclePartKinds].map(([id, row]) => [
      id,
      id === 'track' ? { ...row, handKilograms: Number.MAX_SAFE_INTEGER } : row,
    ]),
  ),
});

/** Takes the rest of the wheels off. */
const stripped = (blueprint: string, start: Start, content: Registry = registry): Stood => {
  const stood = leftAs(blueprint, start, content);
  const rest = stood.ids.filter((id) => !stood.wheels.has(id));
  return { ...stood, wheels: new Map([...stood.wheels, ...takeOff(stood.game, rest)]) };
};

describe('taking a car off its wheels and putting it back', () => {
  it('lays it on its belly, and once loaded from a save raises it, wakes it still and drives', async () => {
    const stood = await reloaded(stripped('hatchback', 'flat'), 'hatchback');
    expect(misses(finish(stood))).toEqual([]);
  });

  it('takes every wheel of a build whose axles repeat, each from its own named place, and puts them back', () => {
    const stood = stripped('apc', 'flat');
    const names = wheelSites(stood.game).map(({ site }) => vehicleSiteName(registry, site!));
    expect(new Set(names).size).toBe(names.length);
    expect(misses(finish(stood))).toEqual([]);
  });
});

/** The bounds the whole off-and-on of a build misses, printing what it measured. */
const missed = (blueprint: string, start: Start, content: Registry) => {
  const figures = finish(stripped(blueprint, start, content));
  process.stdout.write(`figures ${blueprint} ${start} ${JSON.stringify(figures)}\n`);
  return misses(figures);
};

sweepGroup('every vehicle of every pack off its wheels and back, on the flat', () => {
  // A track is too heavy by hand, so its build is taken apart as whoever had the gear would.
  it.each(builds)('holds for $blueprint', ({ blueprint, content }) => {
    expect(missed(blueprint, 'flat', trackRaised(content))).toEqual([]);
  });
});

sweepGroup('cars off their wheels and back, on a slope and left leaning', () => {
  it.each(
    BLUEPRINTS.flatMap((blueprint) => (['slope', 'leaning'] as const).map((start) => [blueprint, start] as const)),
  )('holds for %s from %s', (blueprint, start) => {
    expect(missed(blueprint, start, registry)).toEqual([]);
  });
});
