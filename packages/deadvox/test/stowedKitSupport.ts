import { buildRegistry } from '@skelly/engine/content';
import { Inventory, type Item } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { baseContentSources } from './baseContentFiles.ts';
import { registry as base } from './snapshotTestSupport.ts';

// A test-owned rack: a shipped part that opens, and its far twin, given one stowage slot, with an item that seats
// there stowed in both. Shipped content is only found by what it does, so a case holds whatever the vehicles are. The
// kit holds nothing, since a stowed vessel's load-out also needs a fill spread the rack has no reason to author.
const seatsOf = (type: string) => base.models.get(base.items.get(type)?.model ?? '')?.stowage?.seats ?? [];
const shippedKit = base.items.get(
  [...base.items.values()].find(({ id, container, vessel }) => !(container || vessel) && seatsOf(id).length > 0)!.id,
)!;
export const seat = seatsOf(shippedKit.id)[0]!;
const shippedKitModel = base.models.get(shippedKit.model!)!;
// The kit is a test-owned copy of a shipped stowable item whose body bakes one box, since kit blocks and is picked by
// its model's baked boxes and a shipped hand tool may bake none. The box reaches from the seat away from the slot,
// past the rack, so some cells are the kit's alone.
export const kitType = 'fixture_kit_item';
export const kitModel = 'fixture_kit_model';
const kitBox = {
  min: seat.frame.position.map((value, axis) => Math.min(value, value - seat.frame.normal[axis]! * 1.2) - 0.2),
  max: seat.frame.position.map((value, axis) => Math.max(value, value - seat.frame.normal[axis]! * 1.2) + 0.2),
} as { min: Vec3; max: Vec3 };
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
  envelope: { min: [0, -1, -1] as Vec3, max: [1, 1, 1] as Vec3 },
  frame: { position: [0.25, 0.5, 0.75] as Vec3, normal: [0, 0, 1] as Vec3, up: [0, 1, 0] as Vec3 },
};
export const stowedRack = { part: 'fixture_rack', stowed: { [slot.id]: kitType } };

// A fixed panel where the near door shuts, each of whose boxes is grown past it, so it spans the whole aperture and
// reaches out of the passage's footprint on every side.
export const panel = { id: 'fixture_panel', part: 'fixture_panel' };
const panelGrowthMetres = 0.1;
const grown = (box: { min: Vec3; max: Vec3 }) => ({
  min: box.min.map((value) => value - panelGrowthMetres) as Vec3,
  max: box.max.map((value) => value + panelGrowthMetres) as Vec3,
});
const { motion: _motion, ...fixedModel } = rackModel;
const doorItem = base.items.get(near.part)!;
const { opening: _opening, ...fixedVehicle } = doorItem.vehicle!;
const fixedItem = { ...doorItem, vehicle: fixedVehicle };
const built = buildRegistry([
  ...baseContentSources(),
  {
    source: 'stowed-kit-fixture.json',
    data: {
      models: [
        { ...rackModel, id: 'fixture_rack_model', stowage: { slots: [slot] } },
        {
          ...fixedModel,
          id: 'fixture_panel_model',
          parts: Object.fromEntries(
            Object.entries(fixedModel.parts!).map(([name, part]) => [
              name,
              { ...part, collision: part.collision?.map(grown) },
            ]),
          ),
        },
        {
          ...shippedKitModel,
          id: kitModel,
          parts: Object.fromEntries(
            Object.entries(shippedKitModel.parts!).map(([name, part]) => [name, { ...part, collision: [kitBox] }]),
          ),
        },
      ],
      items: [
        { ...shippedKit, id: kitType, name: 'Fixture kit', model: kitModel },
        { ...fixedItem, id: panel.part, name: 'Fixture panel', model: 'fixture_panel_model' },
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
          id: 'fixture_panelled',
          fittings: [...shipped.fittings, { ...near, ...panel }],
        },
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
// Shipped parts bake convex pieces, which the hull cases would find beside the fixture's own, so the fixture keeps
// none but those a case gives it (`vehicleHullSupport.ts`, `withWedges`).
for (const model of built.registry.models.values()) {
  for (const part of Object.values(model.parts ?? {})) {
    Reflect.deleteProperty(part, 'collisionPieces');
  }
}
export const { registry } = built;

/** The fixture parked in a fresh inventory, and a way to reach one of its fittings as it stands. */
export const parkedFixture = (blueprint = 'fixture_kit', origin: Vec3 = [3, 7, -2], content = registry) => {
  const inventory = new Inventory(content);
  const id = inventory.registerVehicle({ placementKey: 'fixture.kit', blueprint, origin, facing: 'e' });
  const vehicle = () => inventory.vehicles.get(id)!;
  const fitting = (fittingId: string) => vehicle().fittings.find((each) => each.id === fittingId)!;
  /** The item stowed in a rack fitting's slot pocket. */
  const kitIn = (fittingId: string): Item => fitting(fittingId).item.pockets![0]![0]!.item;
  return { inventory, id, vehicle, fitting, kitIn };
};
