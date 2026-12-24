import { placeFitting } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { vehiclePartCellsAt } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { Inventory } from '@skelly/engine/inventory';
import { projectVehicleParts, VehicleOccupancy, vehiclePartPoses } from '@skelly/engine/vehicles';
import { applyItemStateLook } from '@skelly/presentation/internal/render/itemStateLook.ts';
import { applyModelMaterials } from '@skelly/presentation/internal/render/modelMaterials.ts';
import { SKY_ANCHOR_ATTRIBUTE } from '@skelly/presentation/internal/render/skyAnchor.ts';
import { VehicleMeshes } from '@skelly/presentation/internal/render/vehicles.ts';
import { MATERIALS, type MaterialDef } from '@skelly/thing-core/materials';
import {
  BoxGeometry,
  Color,
  Group,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SRGBColorSpace,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';

const spec = (placementKey: string, facing: 'n' | 'e' | 's' | 'w' = 'n') => ({
  placementKey,
  blueprint: 'hatchback',
  origin: [12, 7, -8] as [number, number, number],
  facing,
});

const absentLeaf = () => {
  const { fittings } = registry.vehicleBlueprints.get('hatchback')!;
  return fittings.find((fitting) => !fittings.some((other) => other.supportedBy.includes(fitting.id)))!.id;
};

const models = {
  has: () => true,
  part: () => new Group(),
};

/** The holder placing the vehicle's `index`th modelled part, inside the group that poses it. */
const placedHolder = (rendered: VehicleMeshes, id: number, index: number) =>
  rendered.groupFor(id)!.children[index]!.children[0]!;

describe('production vehicle projection', () => {
  it('keeps negative and widely separated cell addresses equal to projected boxes in each channel', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle({
      ...spec('projection.addresses'),
      origin: [-40, 7, -40],
    });
    const parts = projectVehicleParts(registry, id, inventory.vehicles.get(id)!, scale.blockSize);
    expect(parts.length).toBeGreaterThan(0);
    const probes = parts.flatMap(({ boxes }) =>
      boxes.flatMap(({ min, max }) => {
        const inside = min.map((value) => Math.floor(value / scale.blockSize)) as [number, number, number];
        return [
          inside,
          [inside[0], inside[1] + 1, inside[2] - 131_072],
          max.map((value) => Math.ceil(value / scale.blockSize)),
        ] as [number, number, number][];
      }),
    );
    for (const channel of [undefined, 'sight', 'light'] as const) {
      const occupancy = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize, channel);
      for (const cell of probes) {
        const expected = parts.some(
          (part) =>
            (channel === undefined ||
              Number(registry.items.get(part.item.type)?.vehicle?.obstruction[channel] ?? 0) > 0) &&
            part.boxes.some(({ min, max }) =>
              cell.every(
                (value, axis) =>
                  value >= Math.floor(min[axis]! / scale.blockSize) && value < Math.ceil(max[axis]! / scale.blockSize),
              ),
            ),
        );
        expect(occupancy.isSolid(...cell)).toBe(expected);
        expect(occupancy.isSolidFor(id, ...cell)).toBe(expected);
        expect(occupancy.isSolidExcept(id, ...cell)).toBe(false);
      }
    }
  });

  it('redraws a vehicle when its finishes switch, so the option applies during play', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle(spec('projection.finishes'));
    const finishes = { enabled: false, dress: vi.fn() };
    const rendered = new VehicleMeshes(registry, models as never, scale.blockSize, { finishes });
    rendered.sync(inventory, 0);
    const plain = rendered.groupFor(id);
    expect(finishes.dress).not.toHaveBeenCalled();
    rendered.sync(inventory, 0);
    expect(rendered.groupFor(id)).toBe(plain);
    finishes.enabled = true;
    rendered.sync(inventory, 0);
    expect(rendered.groupFor(id)).not.toBe(plain);
    expect(finishes.dress).toHaveBeenCalled();
  });

  it('keeps a mirrored render holder and its boxes at the loader placement after the vehicle faces east', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle(spec('projection.east', 'e'));
    const vehicle = inventory.vehicles.get(id)!;
    const mirrored = vehicle.fittings.find((fitting) => fitting.mirror && fitting.at[0] !== 0)!;
    expect(mirrored.at[0]).not.toBe(0);
    const loaded = placeFitting(registry, {
      id: mirrored.id,
      at: mirrored.at,
      mirror: true,
      supportedBy: mirrored.supportedBy,
      part: mirrored.item.type,
      ...(mirrored.item.cargo ? { cargo: mirrored.item.cargo } : {}),
    });
    const parts = projectVehicleParts(registry, id, vehicle, scale.blockSize);
    const partIndex = parts.findIndex((part) => part.fittingId === mirrored.id);
    const projected = parts[partIndex]!;
    const rendered = new VehicleMeshes(registry, models as never, scale.blockSize);
    rendered.sync(inventory, 0);
    const holder = placedHolder(rendered, id, parts.slice(0, partIndex + 1).filter((part) => part.model).length - 1);
    const [x, y, z] = loaded.lattice!.origin;
    // Facing east turns the vehicle's forward, +z, onto world -z.
    const anchor = [
      vehicle.origin[0] * scale.blockSize - x,
      vehicle.origin[1] * scale.blockSize + y,
      vehicle.origin[2] * scale.blockSize - z,
    ];

    expect(projected.transform.mirror).toBe(true);
    expect(projected.transform.yaw).toBeCloseTo(Math.PI);
    expect(holder.position.toArray()).toEqual(anchor);
    expect(projected.transform.position).toEqual(anchor);
    expect(projected.boxes).toEqual(
      loaded.collision.map(({ min, max }) => ({
        min: [
          vehicle.origin[0] * scale.blockSize - max[0],
          vehicle.origin[1] * scale.blockSize + min[1],
          vehicle.origin[2] * scale.blockSize - max[2],
        ],
        max: [
          vehicle.origin[0] * scale.blockSize - min[0],
          vehicle.origin[1] * scale.blockSize + max[1],
          vehicle.origin[2] * scale.blockSize - min[2],
        ],
      })),
    );
  });

  it('omits an absent fitting from both the render projection and pick boxes', () => {
    const { inventory } = createRuntime();
    const missing = absentLeaf();
    const id = inventory.registerVehicle(spec('projection.absent'), [missing]);
    const parts = projectVehicleParts(registry, id, inventory.vehicles.get(id)!, scale.blockSize);

    expect(parts.some((part) => part.fittingId === missing)).toBe(false);
    expect(parts.every((part) => part.boxes.length > 0)).toBe(true);
  });

  it('blocks every cell an open part takes up, and gives back exactly what it held shut once it shuts', () => {
    const { inventory } = createRuntime();
    const occupancy = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize);
    const opens = (type: string) => registry.items.get(type)?.vehicle?.opening !== undefined;
    const blueprints = [...registry.vehicleBlueprints.values()].filter(({ fittings }) =>
      fittings.some(({ part }) => opens(part)),
    );
    expect(blueprints.length).toBeGreaterThan(0);
    // A hatch can open within cells its hull already blocks, so only some parts change what is blocked.
    let moved = 0;
    blueprints.forEach(({ id: blueprint }, apart) => {
      // Far enough apart that no vehicle's swing reaches another's cells.
      const id = inventory.registerVehicle({
        ...spec(`projection.open.${blueprint}`),
        blueprint,
        origin: [apart * 40, 7, 0],
      });
      for (const { id: fittingId } of inventory.vehicles.get(id)!.fittings.filter(({ item }) => opens(item.type))) {
        const cellsAt = (clock: number) =>
          vehiclePartCellsAt(registry, inventory.vehicles, scale.blockSize, { vehicleId: id, fittingId, clock });
        const reach = [...cellsAt(0), ...cellsAt(1)];
        const solidity = () => {
          const runs = occupancy.boxes();
          return reach.map((cell) => {
            const solid = occupancy.isSolid(...cell);
            expect(
              runs.some(({ min, max }) => cell.every((value, axis) => value >= min[axis]! && value < max[axis]!)),
            ).toBe(solid);
            return solid;
          });
        };
        const shut = solidity();
        inventory.vehicles.setOpen(registry, id, fittingId, true);
        expect(
          cellsAt(1).every((cell) => occupancy.isSolid(...cell)),
          `${blueprint}/${fittingId} open`,
        ).toBe(true);
        moved += Number(solidity().some((solid, at) => solid !== shut[at]));
        inventory.vehicles.setOpen(registry, id, fittingId, false);
        expect(solidity(), `${blueprint}/${fittingId} shut again`).toEqual(shut);
      }
    });
    expect(moved).toBeGreaterThan(0);
  });

  describe('part finish', () => {
    const finishes = [...registry.finishes.values()];
    const first = finishes[0]!;
    const second = finishes.find(({ colour }) => colour.some((value, axis) => value !== first.colour[axis]))!;
    const colourOf = ({ colour }: typeof first) => new Color().setRGB(...colour, SRGBColorSpace);
    const library = () => {
      const paint = new MeshStandardMaterial({ color: '#123456' });
      paint.userData = { paintable: 'paint', itemMaterialIndex: 0 };
      const glass = new MeshStandardMaterial({ color: '#abcdef' });
      glass.userData = { itemMaterialIndex: 0 };
      const scene = new Group().add(new Mesh(new BoxGeometry(), paint), new Mesh(new BoxGeometry(), glass));
      return { paint, glass, scene };
    };

    it('paints each copy of one model by its own finish, leaving unmarked materials and the model alone', () => {
      const hatchback = registry.vehicleBlueprints.get('hatchback')!;
      const blueprintWith = (id: string, finish: string) =>
        registry.vehicleBlueprints.set(id, {
          ...hatchback,
          id,
          fittings: hatchback.fittings.map((fitting) => (fitting.id === 'bonnet' ? { ...fitting, finish } : fitting)),
        });
      blueprintWith('fixture_first_paint', first.id);
      blueprintWith('fixture_second_paint', second.id);
      try {
        const { inventory } = createRuntime();
        const add = (blueprint: string) => inventory.registerVehicle({ ...spec(`projection.${blueprint}`), blueprint });
        const [one, two] = [add('fixture_first_paint'), add('fixture_second_paint')];
        const { paint, glass, scene } = library();
        const original = paint.color.clone();
        const rendered = new VehicleMeshes(
          registry,
          { has: () => true, part: () => scene.clone() } as never,
          scale.blockSize,
        );
        rendered.sync(inventory, 0);
        const meshes = (id: number, fittingId: string) => {
          const parts = projectVehicleParts(registry, id, inventory.vehicles.get(id)!, scale.blockSize).filter(
            (part) => part.model,
          );
          const holder = placedHolder(
            rendered,
            id,
            parts.findIndex((part) => part.fittingId === fittingId),
          );
          return holder.children[0]!.children as Mesh<BoxGeometry, MeshStandardMaterial>[];
        };
        const [firstBody, firstGlass] = meshes(one, 'bonnet');
        const [secondBody, secondGlass] = meshes(two, 'bonnet');

        expect(firstBody!.material.color.getHex()).toBe(colourOf(first).getHex());
        expect(firstBody!.material.metalness).toBe(first.finish.metallic);
        expect(firstBody!.material.roughness).toBe(first.finish.roughness);
        expect(secondBody!.material.color.getHex()).toBe(colourOf(second).getHex());
        expect(firstGlass!.material.color.getHex()).toBe(glass.color.getHex());
        expect(secondGlass!.material.color.getHex()).toBe(glass.color.getHex());
        expect(meshes(one, 'shell')[0]!.material.color.equals(original)).toBe(true);
        expect(paint.color.equals(original)).toBe(true);
      } finally {
        registry.vehicleBlueprints.delete('fixture_first_paint');
        registry.vehicleBlueprints.delete('fixture_second_paint');
      }
    });

    describe('matches the authored-material path', () => {
      const surface = (material: MeshStandardMaterial) => ({
        type: material.type,
        color: material.color.getHex(),
        metalness: material.metalness,
        roughness: material.roughness,
        opacity: material.opacity,
        transparent: material.transparent,
        depthWrite: material.depthWrite,
        sheen:
          material instanceof MeshPhysicalMaterial
            ? [material.sheen, material.sheenColor.getHex(), material.sheenRoughness]
            : undefined,
      });
      const authored = (id: string, materials: Readonly<Record<string, MaterialDef>>) => {
        const loaded = new MeshStandardMaterial();
        loaded.userData = { materialId: id, colourMultiplier: [1, 1, 1], paintable: 'paint' };
        const mesh = new Mesh(new BoxGeometry(), loaded);
        applyModelMaterials(mesh, materials);
        return mesh.material as MeshStandardMaterial;
      };
      const painted = (start: MeshStandardMaterial, { id: _id, ...finish }: typeof first) => {
        const mesh = new Mesh(new BoxGeometry(), start);
        const model = [...registry.models.keys()][0]!;
        applyItemStateLook(mesh, { model, state: { finish }, slots: [], hidden: [], key: '' }, registry);
        return mesh.material as MeshStandardMaterial;
      };
      const plainEntry: typeof first = {
        id: 'fixture-plain',
        colour: [0.6, 0.5, 0.4],
        finish: { metallic: 0.2, roughness: 0.6 },
      };
      const sheenEntry: typeof first = {
        id: 'fixture-sheen',
        colour: [0.2, 0.3, 0.4],
        finish: { metallic: 0.1, roughness: 0.7, opacity: 0.5, sheen: { colour: [0.9, 0.8, 0.7], roughness: 0.3 } },
      };
      const table: Record<string, MaterialDef> = { [plainEntry.id]: plainEntry, [sheenEntry.id]: sheenEntry };

      it('for every shipped finish, as its model material', () => {
        for (const finish of finishes) {
          const start = new MeshStandardMaterial();
          start.userData = { paintable: 'paint' };
          expect(surface(painted(start, finish)), finish.id).toEqual(surface(authored(finish.id, MATERIALS)));
        }
      });

      it.each([
        ['a plain surface takes a sheen', plainEntry, sheenEntry],
        ['a sheened surface loses it to a plain finish', sheenEntry, plainEntry],
      ])('when %s', (_, from, to) => {
        expect(surface(painted(authored(from.id, table), to))).toEqual(surface(authored(to.id, table)));
      });
    });

    it('draws wear over the paint on a loose part', () => {
      const model = [...registry.models.values()].find((entry) => {
        const presentation = entry.itemPresentation;
        const bands = presentation && registry.itemWear.get(presentation.wear)?.bands;
        return bands?.some((band) => (band.tints[presentation!.materials[0]!]?.mix ?? 0) > 0);
      })!;
      const { bands } = registry.itemWear.get(model.itemPresentation!.wear)!;
      const classId = model.itemPresentation!.materials[0]!;
      const wear = bands.findIndex((band) => (band.tints[classId]?.mix ?? 0) > 0);
      const tint = bands[wear]!.tints[classId]!;
      const { scene } = library();
      const { id: _id, ...finish } = first;
      applyItemStateLook(scene, { model: model.id, state: { finish, wear }, slots: [], hidden: [], key: '' }, registry);

      const [body] = scene.children as Mesh<BoxGeometry, MeshStandardMaterial>[];
      expect(body!.material.color.getHex()).toBe(colourOf(first).lerp(new Color(tint.color), tint.mix).getHex());
    });
  });

  it('rebuilds only the changed vehicle render group', () => {
    const { inventory } = createRuntime();
    const first = inventory.registerVehicle(spec('projection.first'));
    const second = inventory.registerVehicle(spec('projection.second'));
    const rendered = new VehicleMeshes(registry, models as never, scale.blockSize);
    rendered.sync(inventory, 0);
    const unchanged = rendered.groupFor(second);
    const build = inventory.vehicles.get(first)!;
    inventory.vehicles.replace(registry, first, {
      ...build,
      fittings: build.fittings.filter((fitting) => fitting.id !== absentLeaf()),
    });
    rendered.sync(inventory, 0);

    expect(rendered.groupFor(first)).not.toBeUndefined();
    expect(rendered.groupFor(second)).toBe(unchanged);
  });

  it('keeps a carry through a rebuild and restores the parked matrices once uncarried', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle(spec('projection.carry'));
    const rendered = new VehicleMeshes(registry, models as never, scale.blockSize);
    rendered.sync(inventory, 0);
    const matricesOf = () => {
      const group = rendered.groupFor(id)!;
      return [group, ...group.children].map((node) => node.matrix.clone());
    };
    const parked = matricesOf();
    const first = rendered.groupFor(id);
    const moved = new Matrix4().makeTranslation(3, 1, -2);
    const fittings = inventory.vehicles.get(id)!.fittings.filter((fitting) => fitting.id !== absentLeaf());
    rendered.carry(id, { body: moved, parts: new Map(fittings.map((fitting) => [fitting.id, moved])) });
    const build = inventory.vehicles.get(id)!;
    inventory.vehicles.replace(registry, id, { ...build, fittings });
    rendered.sync(inventory, 0);

    expect(rendered.groupFor(id)).not.toBe(first);
    expect(rendered.groupFor(id)!.matrix.equals(moved)).toBe(true);

    inventory.vehicles.replace(registry, id, build);
    rendered.sync(inventory, 0);
    rendered.carry(id, undefined);

    expect(matricesOf().every((matrix, index) => matrix.equals(parked[index]!))).toBe(true);
  });

  it('swings both front doors and the bands they carry over the handling time, and turns one back from where it is', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle({ ...spec('projection.swing'), blueprint: 'taxi' });
    const doors = ['front_door_near', 'front_door_far'];
    const door = inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === doors[0])!;
    const seconds = registry.items.get(door.item.type)!.vehicle!.opening!.handlingSimSeconds;
    const rendered = new VehicleMeshes(registry, models as never, scale.blockSize);
    const drawnAt = (time: number) => {
      rendered.sync(inventory, time);
      const drawn = projectVehicleParts(registry, id, inventory.vehicles.get(id)!, scale.blockSize).filter(
        ({ model }) => model !== undefined,
      );
      return new Map(
        drawn.map(({ fittingId }, index) => [fittingId, rendered.groupFor(id)!.children[index]!.matrix.clone()]),
      );
    };
    /** Every part drawn at `time` as the engine poses it with the doors at `clocks`, near then far, or as saved. */
    const expectDrawn = (time: number, clocks: readonly number[] = []) => {
      const held = new Map(clocks.map((clock, index) => [doors[index]!, clock]));
      const poses = vehiclePartPoses(registry, inventory.vehicles.get(id)!, scale.blockSize, held);
      for (const [fittingId, matrix] of drawnAt(time)) {
        const { rotation: r, translation: t } = poses.get(fittingId)!;
        const expected = new Matrix4().set(
          r[0],
          r[1],
          r[2],
          t[0],
          r[3],
          r[4],
          r[5],
          t[1],
          r[6],
          r[7],
          r[8],
          t[2],
          0,
          0,
          0,
          1,
        );
        for (const [at, value] of matrix.elements.entries()) {
          expect(value, `${fittingId} at ${time}`).toBeCloseTo(expected.elements[at]!);
        }
      }
    };
    const start = 10;
    drawnAt(start);
    for (const fittingId of doors) {
      inventory.vehicles.swingOpen(registry, id, { fittingId, open: true }, start);
    }
    expectDrawn(start, [0, 0]);
    const shut = drawnAt(start);
    expectDrawn(start + seconds / 2, [0.5, 0.5]);
    const halfway = drawnAt(start + seconds / 2);
    expect(halfway.get('front_door_band_near')).toEqual(halfway.get('front_door_near'));
    expect(halfway.get('front_door_near')).not.toEqual(shut.get('front_door_near'));

    inventory.vehicles.swingOpen(registry, id, { fittingId: 'front_door_near', open: false }, start + seconds / 2);
    expectDrawn(start + seconds / 2, [0.5, 0.5]);
    expectDrawn(start + (seconds * 3) / 4, [0.25, 0.75]);
    expectDrawn(start + seconds);
    expectDrawn(start + seconds * 2);
  });

  it('replaces the swings an owner held with the saved ones when its state is restored', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle(spec('projection.swings'));
    const { vehicles } = inventory;
    const [fittingId] = vehicles
      .get(id)!
      .fittings.filter(({ item }) => registry.items.get(item.type)?.vehicle?.opening !== undefined)
      .map((fitting) => fitting.id);
    const saved = vehicles.snapshotState();
    expect(saved.swings, 'nothing swings before').toEqual([]);

    vehicles.swingOpen(registry, id, { fittingId: fittingId!, open: true }, 5);
    const swinging = vehicles.snapshotState();
    expect(swinging.swings.map((entry) => entry.fittingId)).toEqual([fittingId]);

    vehicles.restoreState(registry, saved);
    expect(vehicles.swingOf(id, fittingId!), 'a stale swing is dropped').toBeUndefined();
    vehicles.restoreState(registry, swinging);
    expect(vehicles.swingOf(id, fittingId!), 'a saved swing returns').toEqual(swinging.swings[0]!.swing);
  });

  it('saves no swing that has come to rest or whose part is no longer fitted, so every save loads', () => {
    const { inventory } = createRuntime();
    const id = inventory.registerVehicle(spec('projection.retired'));
    const { vehicles } = inventory;
    const [first, second] = vehicles
      .get(id)!
      .fittings.filter(({ item }) => registry.items.get(item.type)?.vehicle?.opening !== undefined)
      .map((fitting) => fitting.id);
    const seconds = registry.items.get(vehicles.get(id)!.fittings.find((fitting) => fitting.id === first)!.item.type)!
      .vehicle!.opening!.handlingSimSeconds;

    const savedAt = (time: number) => vehicles.saveState(time).swings.map((entry) => entry.fittingId);

    vehicles.swingOpen(registry, id, { fittingId: first!, open: true }, 5);
    expect(savedAt(5 + seconds / 2), 'a save while it swings keeps it').toEqual([first]);
    expect(savedAt(5 + seconds), 'a save once the only door came to rest keeps nothing').toEqual([]);

    vehicles.swingOpen(registry, id, { fittingId: first!, open: false }, 5 + seconds * 2);
    vehicles.swingOpen(registry, id, { fittingId: second!, open: true }, 5 + seconds * 2);
    const vehicle = vehicles.get(id)!;
    vehicles.replace(registry, id, {
      ...vehicle,
      fittings: vehicle.fittings.filter((fitting) => fitting.id !== second),
    });
    const saved = vehicles.saveState(5 + seconds * 2);
    expect(
      saved.swings.map((entry) => entry.fittingId),
      'only the part still fitted keeps its swing',
    ).toEqual([first]);
    expect(() =>
      Inventory.restoreState(registry, inventory.snapshotState(), undefined, { vehicles: saved }),
    ).not.toThrow();
  });

  it("anchors a vehicle's sky samples against its own cells, which alone key its render", () => {
    const anchorsOf = (neighbour: boolean) => {
      const { inventory } = createRuntime();
      if (neighbour) {
        inventory.registerVehicle({ ...spec('projection.neighbour'), origin: [13, 7, -7] });
      }
      const id = inventory.registerVehicle(spec('projection.anchored'));
      const solid = { has: () => true, part: () => new Group().add(new Mesh(new BoxGeometry(0.4, 0.4, 0.4))) };
      const rendered = new VehicleMeshes(registry, solid as never, scale.blockSize);
      rendered.sync(inventory, 0);
      const anchors: number[] = [];
      rendered.groupFor(id)!.traverse((object) => {
        if (object instanceof Mesh) {
          anchors.push(...(object.geometry.getAttribute(SKY_ANCHOR_ATTRIBUTE).array as Float32Array));
        }
      });
      return anchors;
    };

    const alone = anchorsOf(false);
    expect(alone.length).toBeGreaterThan(0);
    expect(anchorsOf(true)).toEqual(alone);
  });
});
