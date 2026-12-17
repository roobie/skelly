import { PILE_DISPLAY_KIND } from '@skelly/engine/content';
import { pileBundleHeight } from '@skelly/engine/internal/core/pileLayout.ts';
import { Inventory, itemFlightPoint } from '@skelly/engine/inventory';
import { reachTuning } from '@skelly/engine/sim';
import { ItemThrows } from '@skelly/presentation/internal/render/itemThrows.ts';
import { PileMeshes } from '@skelly/presentation/render';
import { Box3, BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { presentationFlight } from './itemFlightFixture.ts';

const base = baseRegistry();

const { throwFlightSimSeconds: ITEM_FLIGHT_SECONDS } = reachTuning(base);

const fixtureRegistry = () => ({ ...base, items: new Map(base.items) });
const pile = { kind: 'pile' as const, pos: [2, 0, 0] as [number, number, number] };

it('keeps loose shard edges outside a mixed bundle during item flight, following changing support', () => {
  const registry = fixtureRegistry();
  registry.items.set('sharp_fixture', { ...base.items.get('rag')!, id: 'sharp_fixture', groundHazard: 'sharp' });
  const inventory = new Inventory(registry);
  const shards = inventory.create('sharp_fixture');
  expect(inventory.add(shards, pile)).toBe(true);
  expect(inventory.add(inventory.create('rag'), pile)).toBe(true);
  const meshes = new PileMeshes(1);
  const hidden = new Set([shards.uid]);
  const edges = () => meshes.group.children.find((child) => child instanceof InstancedMesh);
  meshes.sync(inventory, hidden);
  const scatter = edges()!;
  expect(scatter.count).toBeGreaterThan(0);
  const matrix = new Matrix4();
  scatter.getMatrixAt(0, matrix);
  const before = new Vector3().setFromMatrixPosition(matrix);
  expect(Math.abs(before.x - pile.pos[0] - 0.5)).toBeGreaterThan(0.25);
  meshes.sync(inventory, hidden, { floor: () => 0.5, version: () => 1 });
  edges()!.getMatrixAt(0, matrix);
  expect(new Vector3().setFromMatrixPosition(matrix).y - before.y).toBeCloseTo(0.5);
  expect(inventory.move(shards, { kind: 'hand', side: 'right' }).ok).toBe(true);
  meshes.sync(inventory);
  expect(edges()).toBeUndefined();
  meshes.dispose();
});

it('moves a pile fall clone in world space without moving its frozen landed model', () => {
  const registry = fixtureRegistry();
  registry.items.set('fall_fixture', { ...base.items.get('rag')!, id: 'fall_fixture', model: 'fall_fixture' });
  const source = new Group();
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  source.add(new Mesh(geometry, material));
  const models = {
    version: 1,
    has: (id: string) => id === 'fall_fixture',
    groundLook: () => source.clone(),
  } as unknown as import('@skelly/presentation/internal/render/models.ts').ModelLibrary;
  const inventory = new Inventory(registry);
  const item = inventory.create('fall_fixture');
  expect(inventory.add(item, pile)).toBe(true);
  const piles = new PileMeshes(0.5, models);
  piles.sync(inventory);
  const landed = piles.drawnModel(item.uid)!;
  expect(landed).toBeDefined();
  const copy = piles.fallModel(item.uid)!;
  const start = copy.getWorldPosition(new Vector3());
  copy.position.y += 1;
  copy.updateMatrixWorld(true);
  expect(copy.getWorldPosition(new Vector3()).y).toBeCloseTo(start.y + 1);
  expect(landed.getWorldPosition(new Vector3()).y).toBeCloseTo(start.y);
  piles.sync(inventory, new Set([item.uid]));
  expect(piles.drawnModel(item.uid)).toBeUndefined();
  piles.dispose();
  geometry.dispose();
  material.dispose();
});

it('updates mounted drawing on host motion without querying unrelated pile layout', () => {
  const charge = [...base.items.values()].find((item) => item.explosive?.blast.materialTargets === 'face-neighbours')!;
  const registry = {
    ...fixtureRegistry(),
    furniture: new Map(base.furniture),
    // The fixture box's bottom face is its support, so it sits flush only if the anchor, not its centre, meets the face.
    models: new Map(base.models).set('display_fixture', {
      ...base.models.get(charge.model!)!,
      id: 'display_fixture',
      anchors: { support: [0, -0.5, 0] },
    }),
  };
  const explosive = [...base.items.values()].find((item) => item.explosive)!;
  expect(explosive.explosive).toBeDefined();
  registry.items.set('mounted_fixture', {
    ...explosive,
    id: 'mounted_fixture',
    model: 'display_fixture',
    explosive: {
      ...explosive.explosive!,
      blast: { ...explosive.explosive!.blast, materialTargets: 'face-neighbours' },
    },
  });
  registry.items.set('piled_fixture', { ...base.items.get('rag')!, id: 'piled_fixture', model: 'display_fixture' });
  registry.furniture.set('mount_host', {
    id: 'mount_host',
    name: 'Host',
    material: 'wood',
    breach: { minimumStrength: 1, durability: 1 },
    color: '#888888',
    size: [1, 1, 1],
    massKg: 1,
  });
  const source = new Group();
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  source.add(new Mesh(geometry, material));
  let layoutQueries = 0;
  const models = {
    version: 1,
    has: () => {
      layoutQueries += 1;
      return true;
    },
    groundLook: () => source.clone(),
    partLook: () => source.clone(),
  } as unknown as import('@skelly/presentation/internal/render/models.ts').ModelLibrary;
  const inventory = new Inventory(registry);
  inventory.faceEnvironment = { blockSize: 0.5, isTerrain: () => false };
  const host = inventory.furnish({ type: 'mount_host', pos: [4, 0, 4], size: [1, 1, 1], facing: 'n' })!;
  expect(host).toBeDefined();
  const mounted = inventory.create('mounted_fixture');
  const piled = inventory.create('piled_fixture');
  expect(inventory.add(mounted, { kind: 'hand', side: 'right' })).toBe(true);
  expect(
    inventory.move(mounted, {
      kind: 'face',
      anchor: { kind: 'piece', uid: host.uid, part: 'body', box: 0, point: [0.5, 0.5, 0], normal: [0, 0, -1] },
    }).ok,
  ).toBe(true);
  expect(inventory.add(piled, pile)).toBe(true);
  const piles = new PileMeshes(0.5, models);
  piles.sync(inventory);
  expect(layoutQueries).toBeGreaterThan(0);
  const before = piles.boundsFor(mounted.uid)!;
  expect(before).toBeDefined();
  const face = inventory.resolveFace(inventory.mounted[0]!.anchor)!;
  const drawn = new Box3().setFromObject(piles.drawnModel(mounted.uid)!);
  expect(drawn.max.z).toBeCloseTo(face.point[2] * 0.5);
  expect(drawn.min.z).toBeCloseTo(face.point[2] * 0.5 - 1);
  const unrelated = piles.drawnModel(piled.uid);
  expect(unrelated).toBeDefined();
  layoutQueries = 0;
  inventory.entities.slide(host, [5, 0, 4]);
  piles.sync(inventory);
  expect(layoutQueries).toBe(0);
  expect(piles.drawnModel(piled.uid)).toBe(unrelated);
  expect(piles.boundsFor(mounted.uid)!.position[0]).toBeCloseTo(before.position[0] + 0.5);
  expect(inventory.move(mounted, { kind: 'hand', side: 'right' }).ok).toBe(true);
  expect(inventory.move(mounted, { kind: 'pile', pos: [4, 0, 4] }).ok).toBe(true);
  piles.sync(inventory);
  expect(piles.drawnModel(mounted.uid)).toBeDefined();
  expect(piles.boundsFor(mounted.uid)).toBeDefined();
  piles.dispose();
  geometry.dispose();
  material.dispose();
});

it('aligns a landing with the bundle after excluding another active throw', () => {
  const registry = fixtureRegistry();
  registry.items.set('projection_small', {
    ...base.items.get('rag')!,
    id: 'projection_small',
    size: [1, 1],
    model: undefined,
    stack: undefined,
    pileDisplay: undefined,
  });
  registry.items.set('projection_large', {
    ...base.items.get('rag')!,
    id: 'projection_large',
    size: [7, 5],
    model: undefined,
    stack: undefined,
    pileDisplay: undefined,
  });
  const inventory = new Inventory(registry);
  const first = inventory.create('projection_small');
  const second = inventory.create('projection_large');
  expect(inventory.add(first, { kind: 'hand', side: 'right' })).toBe(true);
  expect(inventory.add(second, { kind: 'hand', side: 'left' })).toBe(true);
  const throws = new ItemThrows(registry, undefined, 0.5, 17);
  const piles = new PileMeshes(0.5, undefined, 17);

  expect(inventory.throwToPile(first, 'right', pile).ok).toBe(true);
  throws.spawn(
    {
      item: first,
      flight: presentationFlight,
      origin: [0, 1, 0],
      startedAtSimSeconds: 0,
      landingAt: ITEM_FLIGHT_SECONDS,
    },
    inventory,
  );
  expect(inventory.throwToPile(second, 'left', pile).ok).toBe(true);
  const secondStart = ITEM_FLIGHT_SECONDS / 2;
  throws.spawn(
    {
      item: second,
      flight: presentationFlight,
      origin: [0, 1, 0],
      startedAtSimSeconds: secondStart,
      landingAt: secondStart + ITEM_FLIGHT_SECONDS,
    },
    inventory,
  );
  const snapshot = inventory.snapshotState();

  throws.update(ITEM_FLIGHT_SECONDS, inventory);
  expect(throws.activeCount).toBe(1);
  expect(throws.hiddenItemUids.has(first.uid)).toBe(false);
  expect(throws.hiddenItemUids.has(second.uid)).toBe(true);
  piles.sync(inventory, throws.hiddenItemUids);
  const bundle = piles.group.children.find((object) => object instanceof Mesh && !(object instanceof InstancedMesh));
  expect(bundle).toBeDefined();
  expect(bundle!.scale.y).toBeCloseTo(pileBundleHeight(registry, [{ item: first, x: 0, y: 0, rotated: false }]));
  expect(throws.group.children[0]!.position.distanceTo(bundle!.position)).toBeLessThan(1e-5);
  expect(inventory.snapshotState()).toEqual(snapshot);

  piles.dispose();
  throws.dispose();
});

it('updates a reused arc after later-indexed arcs have landed', () => {
  const registry = fixtureRegistry();
  registry.items.set('projection_small', {
    ...base.items.get('rag')!,
    id: 'projection_small',
    size: [1, 1],
    model: undefined,
    stack: undefined,
    pileDisplay: undefined,
  });
  registry.items.set('projection_large', {
    ...base.items.get('rag')!,
    id: 'projection_large',
    size: [7, 5],
    model: undefined,
    stack: undefined,
    pileDisplay: undefined,
  });
  const inventory = new Inventory(registry);
  const first = inventory.create('projection_small');
  const second = inventory.create('projection_large');
  const third = inventory.create('projection_small');
  const otherPile = { kind: 'pile' as const, pos: [1, 0, 0] as [number, number, number] };
  expect(inventory.add(first, { kind: 'hand', side: 'right' })).toBe(true);
  expect(inventory.add(second, { kind: 'hand', side: 'left' })).toBe(true);
  expect(inventory.add(third, otherPile)).toBe(true);
  const throws = new ItemThrows(registry, undefined, 0.5, 17);
  const piles = new PileMeshes(0.5, undefined, 17);
  const endpointPiles = new PileMeshes(0.5, undefined, 17);
  const origin: [number, number, number] = [0, 1, 0];

  expect(inventory.throwToPile(first, 'right', pile).ok).toBe(true);
  throws.spawn(
    { item: first, flight: presentationFlight, origin, startedAtSimSeconds: 0, landingAt: ITEM_FLIGHT_SECONDS },
    inventory,
  );
  const secondStart = ITEM_FLIGHT_SECONDS / 2;
  expect(inventory.throwToPile(second, 'left', pile).ok).toBe(true);
  throws.spawn(
    {
      item: second,
      flight: presentationFlight,
      origin,
      startedAtSimSeconds: secondStart,
      landingAt: secondStart + ITEM_FLIGHT_SECONDS,
    },
    inventory,
  );
  throws.update(ITEM_FLIGHT_SECONDS, inventory);
  expect(throws.activeCount).toBe(1);
  expect(throws.group.children[0]!.visible).toBe(false);

  expect(inventory.move(third, { kind: 'hand', side: 'right' }).ok).toBe(true);
  expect(inventory.throwToPile(third, 'right', pile).ok).toBe(true);
  const thirdStart = ITEM_FLIGHT_SECONDS * 1.25;
  throws.spawn(
    {
      item: third,
      flight: presentationFlight,
      origin,
      startedAtSimSeconds: thirdStart,
      landingAt: thirdStart + ITEM_FLIGHT_SECONDS,
    },
    inventory,
  );
  expect(throws.activeCount).toBe(2);
  expect(throws.group.children).toHaveLength(2);
  const activeThird = throws.group.children[0]!;
  const snapshot = inventory.snapshotState();
  const landingTime = secondStart + ITEM_FLIGHT_SECONDS;

  for (let step = 1; step < 15; step += 1) {
    const simTime = thirdStart + ((landingTime - thirdStart) * step) / 15;
    throws.update(simTime, inventory);
    expect(throws.activeCount).toBe(2);
  }
  throws.update(landingTime, inventory);
  expect(throws.activeCount).toBe(1);
  expect(throws.hiddenItemUids.has(second.uid)).toBe(false);
  expect(throws.hiddenItemUids.has(third.uid)).toBe(true);
  expect(activeThird.visible).toBe(true);

  piles.sync(inventory, throws.hiddenItemUids);
  const visibleBundle = piles.group.children.find(
    (object) => object instanceof Mesh && !(object instanceof InstancedMesh),
  );
  expect(visibleBundle).toBeDefined();
  const otherHiddenItemUids = new Set(throws.hiddenItemUids);
  otherHiddenItemUids.delete(third.uid);
  endpointPiles.sync(inventory, otherHiddenItemUids);
  const endpointBundle = endpointPiles.group.children.find(
    (object) => object instanceof Mesh && !(object instanceof InstancedMesh),
  );
  expect(endpointBundle).toBeDefined();
  const expected = new Vector3(
    ...itemFlightPoint(
      origin,
      endpointBundle!.position.toArray() as [number, number, number],
      (landingTime - thirdStart) / ITEM_FLIGHT_SECONDS,
      presentationFlight,
    ),
  );
  expect(activeThird.position.distanceTo(expected)).toBeLessThan(1e-5);
  expect(inventory.snapshotState()).toEqual(snapshot);

  const nextTime = landingTime + ITEM_FLIGHT_SECONDS / 60;
  throws.update(nextTime, inventory);
  const nextExpected = new Vector3(
    ...itemFlightPoint(
      origin,
      endpointBundle!.position.toArray() as [number, number, number],
      (nextTime - thirdStart) / ITEM_FLIGHT_SECONDS,
      presentationFlight,
    ),
  );
  expect(activeThird.position.distanceTo(nextExpected)).toBeLessThan(1e-5);
  piles.dispose();
  endpointPiles.dispose();
  throws.dispose();
});

it('aligns a thrown scatter item with its seeded scatter placement', () => {
  const registry = fixtureRegistry();
  registry.items.set('projection_scatter', {
    ...base.items.get('rag')!,
    id: 'projection_scatter',
    size: [1, 1],
    model: undefined,
    stack: undefined,
    pileDisplay: PILE_DISPLAY_KIND.scatter,
  });
  const inventory = new Inventory(registry);
  const item = inventory.create('projection_scatter');
  expect(inventory.add(item, { kind: 'hand', side: 'right' })).toBe(true);
  const throws = new ItemThrows(registry, undefined, 0.5, 23);
  const piles = new PileMeshes(0.5, undefined, 23);
  expect(inventory.throwToPile(item, 'right', pile).ok).toBe(true);
  const snapshot = inventory.snapshotState();

  throws.spawn({ item, flight: presentationFlight, origin: [0, 1, 0], landingAt: ITEM_FLIGHT_SECONDS }, inventory);
  throws.update(ITEM_FLIGHT_SECONDS, inventory);
  expect(throws.activeCount).toBe(0);
  piles.sync(inventory, throws.hiddenItemUids);
  const scatter = piles.group.children.find((object) => object instanceof InstancedMesh);
  expect(scatter).toBeDefined();
  expect(scatter!.count).toBeGreaterThan(0);
  const matrix = new Matrix4();
  scatter!.getMatrixAt(0, matrix);
  const drawn = new Vector3().setFromMatrixPosition(matrix);
  expect(throws.group.children[0]!.position.distanceTo(drawn)).toBeLessThan(1e-5);
  expect(inventory.snapshotState()).toEqual(snapshot);

  piles.dispose();
  throws.dispose();
});
