// Every driven build's drive on the bench against what its parts say it should do (`tractionOf`), in every range and
// gear its driver can hold: the launch on the level and the steepest grade. The raycast model is held to the bands;
// the arcade model's launch is reported beside it. Every build's rollover on the tilt table is held to its stance
// (`stanceOf`) beside them. See `docs/vehicle-feasibility.md`, "Traction probe", and
// `docs/vehicle-feasibility.md`, "Rollover probe".
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { decimalText, percentText } from '@skelly/engine/text';
import type { GearTraction } from '@skelly/engine/vehicles';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { onTiltTable, STANDS_UP_TO, stanceOfCar, TIPS_BY } from './driveSpikeRollover.ts';
import { driveSpikeRegistry, type ParkedCar, parkedCars } from './driveSpikeSupport.ts';
import { climbs, gradesAround, LAUNCH_BAND, launchOf, type ProbedCar, predictionOf } from './driveSpikeTraction.ts';
import { sweepGroup } from './sweeps.ts';

const LIFT_METRES = 0.2;

/** The gears a probe can hold: every one of a manual box, and the first of an automatic one, which picks the rest. */
const heldGears = ({ model }: ParkedCar): GearTraction[] =>
  predictionOf({ model }).filter(({ gear }) => model.drive?.gearbox.shift === 'manual' || gear === 1);

const launchText = (measured: number | undefined): string => (measured === undefined ? 'none' : decimalText(measured));

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

sweepGroup('traction probe', () => {
  it('holds every driven build’s launch and steepest grade, in each range and gear, to its parts’ prediction', () => {
    const driven = parkedCars(driveSpikeRegistry()).filter(({ model }) => model.drive !== undefined);
    expect(driven.length, 'driven builds').toBeGreaterThan(0);
    const report = [
      '| build | range | gear | pull (N) | launch (m/s²) predicted, raycast, arcade | limit | grade predicted | limit | climbs below, above |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const car of driven) {
      const probed: ProbedCar = { model: car.model, placement: car.placement, liftMetres: LIFT_METRES };
      const gears = heldGears(car);
      if (gears.length === 0) {
        report.push(`| ${car.blueprint} | none | none | none | no prediction | | | | |`);
        continue;
      }
      for (const traction of gears) {
        const { range, gear, pullNewtons, launchAcceleration, launchLimit, gradeability, gradeLimit } = traction;
        const cell = `${car.blueprint} | ${range} | ${gear}`;
        const raycast = launchOf(probed, 'raycast', traction);
        const arcade = launchOf(probed, 'arcade', traction);
        const { climbed, failed } = gradesAround(traction);
        const below = climbed !== undefined && climbs(probed, 'raycast', traction, climbed);
        const above = climbs(probed, 'raycast', traction, failed);
        report.push(
          `| ${cell} | ${Math.round(pullNewtons)} | ${decimalText(launchAcceleration)}, ${launchText(raycast)}, ` +
            `${launchText(arcade)} | ${launchLimit} | ${percentText(gradeability * 100)} | ${gradeLimit} | ${below}, ${above} |`,
        );
        expect.soft(raycast, cell).toBeDefined();
        expect.soft(Math.abs((raycast ?? 0) / launchAcceleration - 1), cell).toBeLessThan(LAUNCH_BAND);
        expect.soft(below, cell).toBe(climbed !== undefined);
        expect.soft(above, cell).toBe(false);
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });

  it('holds every build’s rollover on the tilt table to its stance', () => {
    // A build with no wheels fitted has no stance to stand on.
    const builds = parkedCars(driveSpikeRegistry()).filter(({ model }) => model.wheels.length > 0);
    expect(builds.length, 'builds on wheels').toBeGreaterThan(0);
    const report = [
      '| build | side slope predicted, left, right | short of it, left, right | past it, left, right |',
      '| --- | --- | --- | --- |',
    ];
    for (const car of builds) {
      const probed: ProbedCar = { model: car.model, placement: car.placement, liftMetres: LIFT_METRES };
      const { leftDown, rightDown } = stanceOfCar(car);
      const [shortOf, pastIt] = [STANDS_UP_TO, TIPS_BY].map((share) =>
        (['left', 'right'] as const).map((side) => onTiltTable(probed, 'raycast', share, side)),
      );
      report.push(
        `| ${car.blueprint} | ${decimalText(leftDown)}, ${decimalText(rightDown)} | ${shortOf!.join(', ')} | ${pastIt!.join(', ')} |`,
      );
      for (const outcome of shortOf!) {
        expect.soft(outcome, car.blueprint).toBe('stands');
      }
      for (const outcome of pastIt!) {
        expect.soft(outcome, car.blueprint).toBe('tips');
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
