/**
 * A part taken off stops doing its job: a wheel short of a brake part isn't braked, and a car short of its steering gear
 * doesn't steer, through the player's own jobs (`packages/deadvox/docs/vehicles.md`, "Every part of a kind comes off").
 */

import { claimed } from '@skelly/engine/inventory';
import { fillText } from '@skelly/engine/text';
import { carModelOf, vehicleSiteName } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { registry } from './vehicleDriveReplaySupport.ts';
import { type CarGame, carGame, putOn, takeOff } from './vehicleOffWheelsSupport.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';

beforeAll(async () => void (await loadSolver()));

const text = claimed(registry.ui, 'interface')!.screenText.vehicle;
const vehicleOf = (game: CarGame) => game.inventory.vehicles.get(game.id)!;
const placeName = (game: CarGame, id: string): string =>
  vehicleSiteName(registry, vehicleOf(game).sites.find((site) => site.id === id)!.site!);
const modelOf = (game: CarGame) => carModelOf(registry, vehicleOf(game));
const brakesByWheel = (game: CarGame) => {
  const { wheels, brakes } = modelOf(game);
  return Object.fromEntries(wheels.map(({ fittingId }, index) => [fittingId!, brakes[index]!]));
};
const steeredWheels = (game: CarGame) =>
  modelOf(game)
    .wheels.filter(({ steered }) => steered)
    .map(({ fittingId }) => fittingId!);
const statusOf = (game: CarGame) => listedVehicle(game.inventory, game.id).status;

describe('a part taken off', () => {
  it('costs the wheel it brakes its braking, pedal and handbrake, and no other wheel any', () => {
    const game = carGame('saloon');
    const whole = brakesByWheel(game);
    expect(whole.rear_wheel_near!.pedal).toBeGreaterThan(0);
    expect(whole.rear_wheel_near!.handbrake).toBeGreaterThan(0);
    const part = 'rear_wheel_caliper_near';
    const taken = takeOff(game, [part]);
    const unbraked = new Map(Object.entries(whole)).set('rear_wheel_near', { pedal: 0, handbrake: 0 });
    expect(brakesByWheel(game)).toEqual(Object.fromEntries(unbraked));
    expect(statusOf(game)).toContain(fillText(text.noBrakes, { parts: placeName(game, part) }));
    putOn(game, [part], taken);
    expect(brakesByWheel(game)).toEqual(whole);
  });

  it('leaves a car without its steering gear holding its wheels straight', () => {
    const game = carGame('classic_4x4');
    const whole = steeredWheels(game);
    expect(whole).not.toEqual([]);
    const taken = takeOff(game, ['steering']);
    expect(steeredWheels(game)).toEqual([]);
    expect(statusOf(game)).toContain(fillText(text.noSteering, { parts: placeName(game, 'steering') }));
    putOn(game, ['steering'], taken);
    expect(steeredWheels(game)).toEqual(whole);
  });
});
