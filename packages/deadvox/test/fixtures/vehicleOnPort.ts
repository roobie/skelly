// What a car on the port takes besides the port itself: its powertrain, the motion owner's way of stepping it, and for a
// made-up car the build and hull no content describes. A browser page imports it too, so nothing here needs Node or the
// test runner.

import {
  type CarModel,
  type DriveInput,
  type MotionStep,
  type MovingBuild,
  type ParkedPlacement,
  Powertrain,
  type PowertrainState,
  passCommands,
  type VehicleEnvelope,
  type VehicleInstance,
  type VehicleMotionPort,
} from '@skelly/engine/vehicles';
import { STEP_SECONDS } from '../../src/vehicleMotion/contactModel.ts';
import {
  CONTACT_MODELS,
  type ContactModelName,
  type NamedContactModel,
} from '../../src/vehicleMotion/contactModels.ts';

/** A contact model as the port takes one. */
export const contactModelNamed = (name: ContactModelName): NamedContactModel => ({
  name,
  create: CONTACT_MODELS[name],
});

/** `car`'s gearbox and engine as `from` leaves them; none for a build whose links reach no wheel. */
export const powertrainFor = (
  { drive, wheels }: CarModel,
  from: PowertrainState | { readonly running: boolean },
): Powertrain | undefined =>
  drive &&
  new Powertrain(
    drive,
    wheels.map(({ leg }) => leg),
    STEP_SECONDS,
    from,
  );

/**
 * One step of the car on `port` as the motion owner steps it (`packages/engine/src/game/vehicleMotion.ts`, `advance`): a
 * shift, a change of range and a change of locks reach the powertrain once, and the port is stepped with none.
 */
export const stepAsOwner = (
  port: VehicleMotionPort,
  powertrain: Powertrain | undefined,
  input: DriveInput,
): MotionStep => {
  passCommands(powertrain, input, () => port.wheelSpeeds());
  const {
    shift: _shift,
    changeRange: _changeRange,
    changeLocks: _changeLocks,
    releaseLocks: _releaseLocks,
    ...held
  } = input;
  return port.step({ input: held, powertrain, stepSimSeconds: STEP_SECONDS });
};

/** A made-up car's solid shape: the hull of each of its hull boxes. */
export const hullEnvelopes = ({ car }: MovingBuild): VehicleEnvelope[] =>
  car.hullBoxes.map(({ min, max }, index) => ({
    fittingId: `hull-${index}`,
    part: 'hull',
    points: [min[0], max[0]].flatMap((x) =>
      [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z) => [x, y, z] as const)),
    ),
  }));

/** The instance behind a made-up car, which nothing but the port's build asks for. */
const NO_INSTANCE: VehicleInstance = {
  placementKey: 'madeUp',
  origin: [0, 0, 0],
  facing: 'n',
  sites: [],
  fittings: [],
};

export const madeUpBuild = (car: CarModel, parked: ParkedPlacement): MovingBuild => ({
  vehicleId: 1,
  vehicle: NO_INSTANCE,
  car,
  parked,
});
