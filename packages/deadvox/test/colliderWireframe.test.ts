/** The debug wireframe over the game's own car: asked for, it outlines the solver's world, and otherwise costs nothing. */

import { type LineSegments, Scene } from 'three';
import { beforeAll, expect, it } from 'vitest';
import { ColliderWireframe } from '../src/debug/colliderWireframe.ts';
import { driveCar, loadSolver } from './vehicleRapierSupport.ts';
import { FLAT, parkedCars, sharedRegistry, sourceOf } from './vehicleTestSupport.ts';

beforeAll(async () => {
  await loadSolver();
});

it('stays hidden and unread until shown, then outlines the moving car, and empties when none moves', () => {
  const car = driveCar(parkedCars(sharedRegistry())[0]!, sourceOf(FLAT));
  car.step();
  const scene = new Scene();
  const wireframe = new ColliderWireframe(scene);
  const lines = scene.children[0] as LineSegments;
  /** The vertices the renderer is told to draw. */
  const drawn = () => Math.min(lines.geometry.drawRange.count, lines.geometry.getAttribute('position')?.count ?? 0);
  let reads = 0;
  const solver = () => {
    reads += 1;
    return car.port.world()?.debugRender();
  };

  wireframe.update(solver);
  expect([lines.visible, reads, drawn()]).toEqual([false, 0, 0]);

  wireframe.shown = true;
  wireframe.update(solver);
  expect(lines.visible).toBe(true);
  expect(drawn()).toBeGreaterThan(0);

  // As the game does when the car parks.
  car.port.release();
  wireframe.update(solver);
  expect(drawn()).toBe(0);
});
