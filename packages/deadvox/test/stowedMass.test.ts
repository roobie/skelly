import { buildRegistry } from '@skelly/engine/content';
import { massCentre, modelBodyParts } from '@skelly/engine/internal/core/modelMass.ts';
import { stowedBodies } from '@skelly/engine/internal/core/stowage.ts';
import { assembledVehicle, type MassBody } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { applyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { Inventory, weightOf } from '@skelly/engine/inventory';
import { assembledBuild, carModelOf, seatedPose } from '@skelly/engine/vehicles';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { registerFuelled, tankLiquids } from './fixtures/fuelledVehicle.ts';
import { far, kitModel, kitType, near, parkedFixture, registry, slot } from './stowedKitSupport.ts';

const kitKg = (item: Parameters<typeof weightOf>[1]) => weightOf(registry, item) / 1000;
const minus = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
/** Rounded past arithmetic noise, so two ways to one point compare equal. */
const rounded = (values: readonly number[]): number[] => values.map((value) => Math.round(value * 1e9) / 1e9 + 0);

/** The fixture with both rack slots loaded, and as it stands once `takeOut` racks' kit is in the player's hands. */
const builds = (takeOut: readonly string[]) => {
  const fixture = parkedFixture();
  const kit = { [near.id]: fixture.kitIn(near.id), [far.id]: fixture.kitIn(far.id) };
  const loaded = assembledBuild(registry, fixture.vehicle());
  const sides = ['right', 'left'] as const;
  takeOut.forEach((fittingId, index) => {
    if (!fixture.inventory.move(kit[fittingId]!, { kind: 'hand', side: sides[index]! }).ok) {
      throw new Error(`The kit in ${fittingId} would not come out`);
    }
  });
  return { ...fixture, kit, loaded, emptied: assembledBuild(registry, fixture.vehicle()) };
};

describe('stowed kit mass', () => {
  it('weighs the kit stowed in its parts, moving its centre toward the load, and follows kit stowed or taken out', () => {
    const { inventory, kit, loaded, emptied, fitting, vehicle } = builds([near.id, far.id]);
    expect(emptied.loads).toEqual([]);
    expect(emptied.massKg).toBeCloseTo(
      emptied.fittings.reduce((sum, { massKg }) => sum + massKg, 0),
      9,
    );

    const kitMass = kitKg(kit[near.id]!) + kitKg(kit[far.id]!);
    expect(kitMass).toBeGreaterThan(0);
    expect(loaded.massKg).toBeCloseTo(emptied.massKg + kitMass, 9);
    // The loaded centre lies on the line from the empty build's centre to the load's, by the load's share of the mass.
    const load = massCentre(loaded.loads);
    // A load at the empty build's own centre would leave it unmoved, which would prove nothing.
    expect(Math.hypot(...minus(load, emptied.centreOfMass))).toBeGreaterThan(1e-3);
    expect(rounded(minus(loaded.centreOfMass, emptied.centreOfMass))).toEqual(
      rounded(minus(load, emptied.centreOfMass).map((offset) => (offset * kitMass) / loaded.massKg)),
    );

    expect(inventory.move(kit[near.id]!, { kind: 'pocket', owner: fitting(near.id).item, pocket: 0 }).ok).toBe(true);
    expect(assembledBuild(registry, vehicle()).massKg).toBeCloseTo(emptied.massKg + kitKg(kit[near.id]!), 9);
  });

  it("seats each item's mass where its slot seats it on its part, a far twin's at the reflected slot, never reflected", () => {
    const { kitIn, fitting } = parkedFixture();
    const bodyCentre = massCentre(
      Object.values(modelBodyParts(registry.models.get(registry.items.get(kitType)!.model!)!)),
    );
    // Shipped parts may stand at the vehicle origin, so each is moved to show its kit goes with it.
    const at: Vec3 = [0.5, 1.25, -2];
    for (const fittingId of [near.id, far.id]) {
      const { mirror } = fitting(fittingId);
      const [mass] = stowedBodies(registry, { ...fitting(fittingId), at });
      const seated = seatedPose(registry, {
        owner: 'fixture_rack',
        slot: slot.id,
        item: kitType,
        mirror: mirror === true,
      });
      expect(mass?.massKg).toBeCloseTo(kitKg(kitIn(fittingId)), 9);
      expect(rounded(mass!.centreOfMass)).toEqual(
        rounded(applyPose(seated, [...bodyCentre]).map((value, axis) => value + at[axis]!)),
      );
    }
  });

  it('weighs the liquid a fitted tank holds at that part’s own mass centre, and nothing twice', () => {
    const spec = { placementKey: 'tank.mass', origin: [0, 0, 0] as Vec3, facing: 'n' as const };
    const stock = () => new Inventory(registry, undefined, new BlockEntities(registry, 1));
    const blueprint = [...registry.vehicleBlueprints.keys()].find(
      (id) => Object.keys(tankLiquids(stock(), id)).length > 0,
    )!;
    const build = (register: (inventory: Inventory) => number) => {
      const inventory = stock();
      return assembledBuild(registry, inventory.vehicles.get(register(inventory))!);
    };
    const dry = build((inventory) => inventory.registerVehicle({ blueprint, ...spec }));
    const fuelled = build((inventory) => registerFuelled(inventory, { blueprint, ...spec }));

    let liquidKg = 0;
    for (const [tank, { liquid, volumeMicrolitres }] of Object.entries(tankLiquids(stock(), blueprint))) {
      const massKg = ((volumeMicrolitres / 1000) * registry.liquids.get(liquid)!.densityGramsPerMillilitre) / 1000;
      liquidKg += massKg;
      expect(fuelled.loads).toContainEqual({
        massKg: expect.closeTo(massKg, 9),
        centreOfMass: fuelled.fittings.find(({ id }) => id === tank)!.centreOfMass,
        collision: [],
      });
    }
    expect(liquidKg).toBeGreaterThan(0);
    expect(fuelled.massKg).toBeCloseTo(dry.massKg + liquidKg, 9);
  });

  it("drives a car with the build's mass, centre and inertia, kit included", () => {
    const { emptied: oneKit, vehicle } = builds([far.id]);
    expect(oneKit.loads).toHaveLength(1);
    const car = carModelOf(registry, vehicle());
    expect(car.massKg).toBe(oneKit.massKg);
    expect(car.centreOfMass).toEqual(oneKit.centreOfMass);
    expect(car.inertiaDiagonal).toEqual(oneKit.inertiaDiagonal);
  });

  it('turns kit about the shared centre, a body with boxes spread over them and one without at its centre', () => {
    const point = (x: number): MassBody => ({ massKg: 2, centreOfMass: [x, 0, 0], collision: [] });
    const box: MassBody = {
      massKg: 12,
      centreOfMass: [0, 0, 0],
      collision: [{ min: [-0.5, -1, -1.5], max: [0.5, 1, 1.5] }],
    };
    const { massKg, centreOfMass, inertiaDiagonal } = assembledVehicle('fixture', [], [box, point(1), point(-1)]);
    expect(massKg).toBe(16);
    expect(centreOfMass).toEqual([0, 0, 0]);
    // The box's own inertia, (m / 12)(b² + c²) about each axis, and each point's m(b² + c²) from the centre.
    expect(inertiaDiagonal).toEqual([13, 10 + 4, 5 + 4]);
  });

  it('refuses a stowable item whose model has no parts to place its mass by', () => {
    const model = registry.models.get(kitModel)!;
    const { parts: _parts, ...atom } = model;
    const { issues } = buildRegistry([
      ...baseContentSources(),
      {
        source: 'stowable-atom.json',
        data: {
          models: [{ ...atom, id: 'fixture_stowable_atom' }],
          items: [
            {
              ...registry.items.get(kitType)!,
              id: 'fixture_stowable',
              name: 'Fixture stowable',
              model: 'fixture_stowable_atom',
              weight: 1000,
            },
          ],
        },
      },
    ]);
    expect(issues).toContainEqual(
      expect.objectContaining({
        source: 'stowable-atom.json',
        path: 'items[0].model',
        message: expect.stringContaining('stowable'),
      }),
    );
  });
});
