import { carModelOf, type WheelPose } from '@skelly/engine/vehicles';
import { carryOf } from '@skelly/presentation/vehicles';
import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createRuntime, registry } from './snapshotTestSupport.ts';
import { GROUND_BLOCK, type ParkedCar, parkedCars } from './vehicleTestSupport.ts';

const spinningOf = (blueprint: string) =>
  registry.vehicleBlueprints.get(blueprint)!.fittings.flatMap(({ id, spin }) => (spin === true ? [id] : []));

const hubPartsOf = ({ model }: ParkedCar) => model.wheels.flatMap(({ hubParts = [] }) => hubParts);

/** The car's parts as drawn with its wheels steered, turned by `spinRadians` and lifted. */
const drawnParts = ({ model, placement }: ParkedCar, spinRadians: number) => {
  // Each wheel lifted by its own amount, so a beam under them tips as well as rises.
  const poses: WheelPose[] = model.wheels.map((_, index) => ({
    steer: { sin: Math.sin(0.4), cos: Math.cos(0.4) },
    spinRadians,
    suspensionMetres: 0.02 * (index + 1),
    inContact: true,
  }));
  const carry = carryOf(placement, { ...model, steeringWheels: [], pedals: [], gauges: [] });
  // biome-ignore lint/style/useNamingConvention: the released quantity's name.
  const cab = { steer: 0, pedals: { clutch: 0, brake: 0, throttle: 0 }, gauges: { speed: 0, fuel_level: 0 } };
  return carry({ position: new Vector3(3, 4, 5), rotation: new Quaternion() }, poses, cab).parts;
};

describe('the parts at a wheel’s hub', () => {
  it('claims every turning part that is no wheel for exactly one wheel, on every shipped build', () => {
    const claimed = parkedCars().flatMap((car) => {
      const wheels = new Set(car.model.wheels.map(({ fittingId }) => fittingId));
      const loose = spinningOf(car.blueprint).filter((id) => !wheels.has(id));
      for (const id of loose) {
        const claims = hubPartsOf(car).filter(({ fittingId }) => fittingId === id);
        expect(claims, `${car.blueprint} ${id}`).toEqual([{ fittingId: id, spins: true }]);
      }
      return loose;
    });
    expect(claimed.length).toBeGreaterThan(0);
  });

  it('leaves the hub parts of a wheel taken off with no wheel', () => {
    const { inventory } = createRuntime(undefined, false, undefined, { registry });
    const parkedWithout = (absent: string[]) => {
      const id = inventory.registerVehicle(
        {
          placementKey: `hubs.${absent.length}`,
          blueprint: 'hatchback',
          origin: [0, GROUND_BLOCK + 1, absent.length * 20],
          facing: 'n',
        },
        absent,
      );
      const { wheels } = carModelOf(registry, inventory.vehicles.get(id)!);
      return wheels.flatMap(({ hubParts = [] }) => hubParts.map(({ fittingId }) => fittingId));
    };
    const whole = parkedWithout([]);
    const stripped = parkedWithout(['front_wheel_near']);
    const orphaned = whole.filter((id) => !stripped.includes(id));
    expect(orphaned.length).toBeGreaterThan(0);
    expect(orphaned.every((id) => id.startsWith('front_wheel_') && id.endsWith('_near'))).toBe(true);
  });

  it('draws a turning part with its wheel and a still one with its steer and lift but no spin', () => {
    const seen = new Set<boolean>();
    for (const car of parkedCars()) {
      const turned = drawnParts(car, 1.3);
      const unturned = drawnParts(car, 0);
      for (const { fittingId: wheel, hubParts = [] } of car.model.wheels.filter((each) => each.hubParts?.length)) {
        expect(turned.get(wheel!)!.elements).not.toEqual(unturned.get(wheel!)!.elements);
        for (const { fittingId, spins } of hubParts) {
          const expected = (spins ? turned : unturned).get(wheel!)!;
          expect(turned.get(fittingId)?.elements, `${car.blueprint} ${fittingId}`).toEqual(expected.elements);
          seen.add(spins);
        }
      }
    }
    expect(seen).toEqual(new Set([true, false]));
  });
});
