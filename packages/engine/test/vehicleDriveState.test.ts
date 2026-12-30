import { describe, expect, it } from 'vitest';
import type { VehicleEngine, VehicleGearbox } from '../src/core/schema.ts';
import { simSeconds } from '../src/core/time.ts';
import type { DriveControlsState } from '../src/core/vehicleDriveInput.ts';
import { type DrivePlan, Powertrain, type PowertrainState } from '../src/core/vehicleDriveline.ts';
import { passCommands } from '../src/core/vehicleWheelDrive.ts';
import { DriveControls, type DriveKeys, LOCKS_HOLD_STEPS } from '../src/game/driverControls.ts';
import { STEP_SECONDS } from '../src/game/throttlePedal.ts';

const ENGINE: VehicleEngine = {
  idleRevs: 800,
  redlineRevs: 6000,
  torqueCurve: [
    [800, 100],
    [3000, 160],
    [6000, 120],
  ],
  brakingNm: 40,
  startSimSeconds: simSeconds(0.5),
  fuel: 'gasoline',
  idleLitresPerSimHour: 1,
  litresPerKilowattHour: 0.3,
  startWattHours: 1,
  chargingWatts: 100,
};
const STEERING = { turnPerSimSecond: 2.5, centrePerSimSecond: 4 };
const MANUAL: VehicleGearbox = {
  shift: 'manual',
  ratios: [3.5, 2, 1.3],
  reverseRatio: 3.2,
  shiftSimSeconds: simSeconds(0.25),
  slipSimSeconds: simSeconds(1.5),
};
/** One axle with a wheel at each end, and a low range to change to. */
const PLAN: DrivePlan = {
  engine: ENGINE,
  gearbox: MANUAL,
  lowRange: 2,
  legs: [{ fittingId: 'axle', share: 1, finalDrive: 4, carries: new Set() }],
  couplings: [],
  // A lock it comes with, so releasing it differs from the factory setting.
  locks: {
    factory: 'rear',
    ends: ['near', 'far'],
    steps: [
      {
        role: 'rear',
        dividers: [
          {
            fittingId: 'axle',
            outputs: [
              { leg: 0, end: 'near' },
              { leg: 0, end: 'far' },
            ],
          },
        ],
        couplings: [],
      },
    ],
  },
};
const LEGS = [0, 0];
const WHEEL_RADIUS = 0.3;
const MASS_KG = 1200;
const BRAKE_METRES_PER_SECOND_SQUARED = 5;
const START_STEPS = Math.ceil(ENGINE.startSimSeconds / STEP_SECONDS);

type Held = Partial<DriveKeys>;
/** What the driver does before one step: keys pressed and released, then the keys held on it. */
interface Turn {
  readonly press?: readonly string[];
  readonly release?: readonly string[];
  readonly held: Held;
}

/** `steps` turns with `held` down, the first of them with `once` pressed and released. */
const turns = (steps: number, held: Held = {}, once: Omit<Turn, 'held'> = {}): Turn[] =>
  Array.from({ length: steps }, (_, at) => ({ held, ...(at === 0 ? once : {}) }));

interface Car {
  readonly controls: DriveControls;
  readonly powertrain: Powertrain;
  metresPerSecond: number;
}

const NONE: DriveKeys = { throttle: false, brake: false, left: false, right: false, starter: false };

const act = (car: Car, { press = [], release = [] }: Turn): void => {
  for (const action of press) {
    car.controls.press(action);
  }
  for (const action of release) {
    car.controls.release(action);
  }
};

/** One step of the car as a contact model drives it, on wheels that only roll. */
const step = (car: Car, { held }: Turn) => {
  const { controls, powertrain } = car;
  const input = controls.step({ ...NONE, ...held });
  const speeds = LEGS.map(() => car.metresPerSecond / WHEEL_RADIUS);
  passCommands(powertrain, input, () => speeds);
  const reading = powertrain.step(input, { speeds, weights: [1, 1], answer: () => speeds });
  const pull = reading.torques.reduce((sum, torque) => sum + torque / WHEEL_RADIUS, 0) / MASS_KG;
  const braked = Math.max(input.brake, input.handbrake ? 1 : 0) * BRAKE_METRES_PER_SECOND_SQUARED;
  const moved = car.metresPerSecond + pull * STEP_SECONDS;
  car.metresPerSecond = Math.sign(moved) * Math.max(0, Math.abs(moved) - braked * STEP_SECONDS);
  return { input, reading, setting: controls.throttleSettingPercent };
};

interface Saved {
  readonly controls: DriveControlsState;
  readonly powertrain: PowertrainState;
}

const newCar = (running: boolean): Car => ({
  controls: new DriveControls(STEERING),
  powertrain: new Powertrain(PLAN, LEGS, STEP_SECONDS, { running }),
  metresPerSecond: 0,
});

/**
 * Drives `script` with the car saved after the presses of turn `at` and before its step, and returns that save, the
 * clutch and gear it showed and what the car did from there on, as it went on and as the save made it go on.
 */
const savedAt = (script: readonly Turn[], running: boolean, at: number) => {
  const car = newCar(running);
  for (const turn of script.slice(0, at)) {
    act(car, turn);
    step(car, turn);
  }
  act(car, script[at]!);
  const saved: Saved = { controls: car.controls.state(), powertrain: car.powertrain.state() };
  const stored: Saved = JSON.parse(JSON.stringify(saved));
  const restored: Car = {
    controls: new DriveControls(STEERING, stored.controls),
    powertrain: new Powertrain(PLAN, LEGS, STEP_SECONDS, stored.powertrain),
    metresPerSecond: car.metresPerSecond,
  };
  const run = (of: Car) => {
    const shown = of.powertrain.selected;
    const steps = script.slice(at).map((turn, after) => {
      if (after > 0) {
        act(of, turn);
      }
      return step(of, turn);
    });
    return { shown, steps };
  };
  return { saved, expected: run(car), actual: run(restored) };
};

interface Drive {
  readonly name: string;
  readonly running: boolean;
  readonly script: readonly Turn[];
  /**
   * A moment the script must be saved in, with what the car did from it, so the case cannot pass without reaching what
   * it is for.
   */
  readonly reaches: (saved: Saved, after: ReturnType<typeof step>[]) => boolean;
}

/** The locks key pressed and let go of between two steps. */
const LOCKS_TAP = { press: ['drive.locks'], release: ['drive.locks'] };

const DRIVES: readonly Drive[] = [
  {
    name: 'a crank, a start held on past and a fresh hold that stops the engine',
    running: false,
    script: [
      ...turns(2 * START_STEPS, { starter: true }),
      ...turns(5),
      ...turns(20, { throttle: true }, { press: ['drive.throttle'] }),
      ...turns(2 * START_STEPS, { starter: true }),
      ...turns(10, { throttle: true }),
    ],
    reaches: ({ powertrain: { running, starterHeld = 0 } }) => !running && starterHeld > 0,
  },
  {
    name: 'pulling away and a gear change',
    running: true,
    script: [
      ...turns(90, { throttle: true }, { press: ['drive.throttle'] }),
      ...turns(60, { throttle: true }, { press: ['drive.gear.2'] }),
      ...turns(30, { brake: true }, { press: ['drive.gear-neutral'] }),
    ],
    reaches: ({ powertrain: { shifting } }) => shifting > 0,
  },
  {
    name: 'a clutch slipping into a stall',
    running: true,
    script: turns(2 * Math.ceil(1.5 / STEP_SECONDS), { throttle: true }, { press: ['drive.gear.3', 'drive.throttle'] }),
    reaches: ({ powertrain: { slipped } }) => slipped > 0.5 && slipped < 1.5,
  },
  {
    name: 'a range change',
    running: true,
    script: [
      ...turns(10),
      ...turns(30, {}, { press: ['drive.range'] }),
      ...turns(60, { throttle: true }, { press: ['drive.throttle'] }),
    ],
    reaches: ({ controls: { rangeAsked } }) => rangeAsked,
  },
  {
    name: 'a lock it came with released and engaged again',
    running: true,
    script: [...turns(10), ...turns(10, {}, LOCKS_TAP), ...turns(10, {}, LOCKS_TAP)],
    // Asked for while the release is kept as differing from what the car came with, and engaged after.
    reaches: ({ controls: { locksAsked }, powertrain: { locks } }, after) =>
      locksAsked === true && locks === 'open' && after.at(-1)!.reading.locks === 'rear',
  },
  {
    name: 'the locks key held until it releases them',
    running: true,
    script: [
      ...turns(LOCKS_HOLD_STEPS + 5, { locks: true }, { press: ['drive.locks'] }),
      ...turns(10, {}, { release: ['drive.locks'] }),
    ],
    reaches: ({ controls: { locksHeld = 0 } }, after) => locksHeld > 0 && after.at(-1)!.reading.locks === 'open',
  },
  {
    name: 'a double press on the throttle',
    running: true,
    script: [
      // A setting below the whole pedal, so the opening shows whether the press was double.
      ...turns(4, {}, { press: ['drive.throttle-down', 'drive.throttle-down'] }),
      ...turns(4, { throttle: true }, { press: ['drive.throttle'] }),
      ...turns(4, {}, { release: ['drive.throttle'] }),
      ...turns(60, { throttle: true }, { press: ['drive.throttle'] }),
    ],
    reaches: ({ controls: { pedal } }) => pedal.presses > 0 && pedal.sinceLastPress !== undefined,
  },
  {
    name: 'the wheel turned, the lever set and the throttle setting stepped',
    running: true,
    script: [
      ...turns(10, { left: true }, { press: ['drive.handbrake', 'drive.throttle-down', 'drive.throttle-down'] }),
      ...turns(10, {}, { press: ['drive.throttle-up'] }),
      ...turns(10, {}, { release: ['drive.throttle-up'] }),
      ...turns(20, { throttle: true }, { press: ['drive.throttle'] }),
    ],
    reaches: ({ controls: { raiseArmed, handbrake } }) => raiseArmed && handbrake,
  },
];

describe('a saved drive', () => {
  it.each(DRIVES)('goes on as it was, saved at any step of $name', ({ running, script, reaches }) => {
    let reached = false;
    for (let at = 0; at < script.length; at++) {
      const { saved, expected, actual } = savedAt(script, running, at);
      reached ||= reaches(saved, expected.steps);
      expect(actual, `saved at step ${at}`).toEqual(expected);
    }
    expect(reached).toBe(true);
  });
});

describe('the handbrake lever', () => {
  it('stays on through everything but its own key, which lets it off', () => {
    const controls = new DriveControls(STEERING);
    const held = () => controls.step({ ...NONE, throttle: true, brake: true }).handbrake;
    controls.press('drive.handbrake');
    controls.release('drive.handbrake');
    expect(held(), 'put on and let go of').toBe(true);

    for (const action of ['drive.throttle', 'drive.throttle', 'drive.gear.1', 'drive.range', 'drive.starter']) {
      controls.press(action);
      expect(held(), action).toBe(true);
    }
    controls.reset();
    expect(held(), 'reset, as getting in or out does').toBe(true);
    expect(new DriveControls(STEERING, controls.state()).step(NONE).handbrake, 'restored').toBe(true);

    controls.press('drive.handbrake');
    expect(held()).toBe(false);
  });
});
