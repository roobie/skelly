import { buildRegistry } from '@skelly/engine/content';
import { Inventory, type Item } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { baseContentSources } from './baseContentFiles.ts';
import { registry as base } from './snapshotTestSupport.ts';

// A test-owned rack: a shipped part that opens, and its far twin, given one stowage slot, with an item that seats
// there stowed in both. Shipped content is only found by what it does, so a case holds whatever the vehicles are.
const seatsOf = (type: string) => base.models.get(base.items.get(type)?.model ?? '')?.stowage?.seats ?? [];
export const kitType = [...base.items.values()].find(({ id, container }) => !container && seatsOf(id).length > 0)!.id;
export const kitModel = base.items.get(kitType)!.model!;
export const seat = seatsOf(kitType)[0]!;
const [shipped, near, far] = [...base.vehicleBlueprints.values()].flatMap((blueprint) =>
  blueprint.fittings.flatMap((fitting) => {
    const twin = blueprint.fittings.find((other) => other.part === fitting.part && other.mirror && !fitting.mirror);
    const opens = base.models.get(
      base.items.get(fitting.part)?.vehicle?.opening ? base.items.get(fitting.part)!.model! : '',
    )?.motion;
    return twin && opens ? [[blueprint, fitting, twin] as const] : [];
  }),
)[0]!;

export { far, near };

const rackModel = base.models.get(base.items.get(near.part)!.model!)!;
// The slot faces along the vehicle, so its far twin is turned, not reflected, and the two can be told apart.
export const slot = {
  id: 'fixture_hook',
  accepts: [seat.standard],
  envelope: { min: [0, -1, -1], max: [1, 1, 1] },
  frame: { position: [0.25, 0.5, 0.75] as Vec3, normal: [0, 0, 1] as Vec3, up: [0, 1, 0] as Vec3 },
};
export const stowedRack = { part: 'fixture_rack', stowed: { [slot.id]: kitType } };
const built = buildRegistry([
  ...baseContentSources(),
  {
    source: 'stowed-kit-fixture.json',
    data: {
      models: [{ ...rackModel, id: 'fixture_rack_model', stowage: { slots: [slot] } }],
      items: [
        {
          ...base.items.get(near.part)!,
          id: 'fixture_rack',
          name: 'Fixture rack',
          model: 'fixture_rack_model',
          container: { pockets: [{ name: 'Fixture hook', layout: 'pile', slot: slot.id, handlingSimSeconds: 1 }] },
        },
      ],
      vehicleBlueprints: [
        {
          ...shipped,
          id: 'fixture_kit',
          // Only the rack stows anything, so every kit item is the rack's.
          fittings: shipped.fittings.map(({ stowed: _shipped, ...fitting }) =>
            fitting.id === near.id || fitting.id === far.id ? { ...fitting, ...stowedRack } : fitting,
          ),
        },
      ],
    },
  },
]);
const fixtureIssues = built.issues.filter(({ source }) => source === 'stowed-kit-fixture.json');
if (fixtureIssues.length > 0) {
  throw new Error(`The stowed kit fixture does not build: ${JSON.stringify(fixtureIssues)}`);
}
export const { registry } = built;

/** The fixture parked in a fresh inventory, and a way to reach one of its fittings as it stands. */
export const parkedFixture = (origin: Vec3 = [3, 7, -2]) => {
  const inventory = new Inventory(registry);
  const id = inventory.registerVehicle({ placementKey: 'fixture.kit', blueprint: 'fixture_kit', origin, facing: 'e' });
  const vehicle = () => inventory.vehicles.get(id)!;
  const fitting = (fittingId: string) => vehicle().fittings.find((each) => each.id === fittingId)!;
  /** The item stowed in a rack fitting's slot pocket. */
  const kitIn = (fittingId: string): Item => fitting(fittingId).item.pockets![0]![0]!.item;
  return { inventory, id, vehicle, fitting, kitIn };
};
