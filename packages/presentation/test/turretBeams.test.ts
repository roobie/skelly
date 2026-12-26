import type { InstancedMesh, Material } from 'three';
import { expect, it } from 'vitest';
import { TurretBeams } from '../src/render/turretBeams.ts';

type Look = Parameters<TurretBeams['fired']>[1];

const look: Look = {
  widthMetres: 0.05,
  lifeRealSeconds: 0.1,
  flashRadiusMetres: 0.05,
  flashLifeRealSeconds: 0.05,
  light: { intensity: 1, radiusMetres: 1 },
};
const meshesOf = (beams: TurretBeams) => beams.group.children as InstancedMesh[];

it('draws every shot of one step once, however long the frame, and adds nothing to the scene for it', () => {
  const beams = new TurretBeams();
  const made = [...meshesOf(beams)];
  expect(made.length).toBeGreaterThan(0);
  for (const x of [1, 2, 3]) {
    beams.fired({ from: [x, 0, 0], to: [x, 0, -4], color: '#ff0000' }, look);
  }
  beams.sync(1);
  expect(meshesOf(beams).map(({ count }) => count)).toEqual(made.map(() => 3));
  expect(beams.glows()).toHaveLength(3);
  expect(meshesOf(beams)).toEqual(made);

  beams.sync(1);
  expect(meshesOf(beams).map(({ count }) => count)).toEqual(made.map(() => 0));
  expect(beams.glows()).toEqual([]);
});

it('ages only a shot it has drawn, so a long frame drops that one and shows the new one whole', () => {
  const beams = new TurretBeams();
  const shot = { from: [0, 0, 0], to: [0, 0, -4], color: '#ff0000' } as const;
  beams.fired({ ...shot, from: [...shot.from], to: [...shot.to] }, look);
  beams.sync(0.01);
  beams.fired({ ...shot, from: [...shot.from], to: [...shot.to] }, look);
  beams.sync(1);
  expect(beams.glows().map(({ intensity }) => intensity)).toEqual([look.light.intensity]);
});

it('draws shots again after a disposal that play goes on from', () => {
  const beams = new TurretBeams();
  const made = [...meshesOf(beams)];
  expect(made.length).toBeGreaterThan(0);
  const fire = () => beams.fired({ from: [0, 0, 0], to: [0, 0, -4], color: '#ff0000' }, look);
  fire();
  beams.sync(0.01);
  beams.dispose();
  fire();
  beams.sync(0.01);
  expect(meshesOf(beams)).toEqual(made);
  expect(meshesOf(beams).map(({ count }) => count)).toEqual(made.map(() => 1));
  expect(beams.glows()).toHaveLength(1);
});

it('frees every mesh, geometry and material it made, each once', () => {
  const beams = new TurretBeams();
  const owned = [
    ...new Set(meshesOf(beams).flatMap((mesh) => [mesh, mesh.geometry, mesh.material as Material])),
  ] as Material[];
  expect(owned.length).toBeGreaterThan(0);
  const freed = owned.map(() => 0);
  for (const [at, resource] of owned.entries()) {
    resource.addEventListener('dispose', () => {
      freed[at]! += 1;
    });
  }
  beams.dispose();
  expect(freed).toEqual(owned.map(() => 1));
});
