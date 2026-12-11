import { realSeconds } from '@skelly/engine/sim';
import {
  BufferAttribute,
  BufferGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Scene,
  type WebGLRenderer,
} from 'three';
import { expect, it, vi } from 'vitest';
import { GpuUploads } from '../src/render/gpuUploads.ts';

it('uploads within a real-time budget per frame, shares buffer identities and uploads changed versions before readiness', () => {
  const seen: BufferAttribute[] = [];
  // Each upload costs 5 ms against an 8 ms budget: the second still starts inside it, the third does not.
  const clock = { ms: 0 };
  const renderer = {
    autoClear: true,
    render: vi.fn((staging: Scene) => {
      clock.ms += 5;
      const mesh = staging.children[0] as Mesh;
      expect(renderer.autoClear).toBe(false);
      // WebGLGeometries uploads attributes before renderBufferDirect checks the draw count.
      seen.push(...(Object.values(mesh.geometry.attributes) as BufferAttribute[]));
      const { count } = mesh.geometry.drawRange;
      if (count < 0 || count === Number.POSITIVE_INFINITY) {
        return;
      }
      // Only WebGLBindingStates.setup uploads the index, even for a zero-count draw.
      expect(count).toBe(0);
      const activePosition = mesh.geometry.getAttribute('position');
      if (activePosition) {
        expect(activePosition.itemSize).toBeLessThanOrEqual(4);
      }
      if (mesh.geometry.index) {
        seen.push(mesh.geometry.index);
      }
    }),
  };
  const geometry = new BufferGeometry();
  const position = new BufferAttribute(new Float32Array(9), 3);
  const normal = new BufferAttribute(new Float32Array(9), 3);
  const index = new BufferAttribute(new Uint32Array([0, 1, 2]), 1);
  geometry.setAttribute('position', position);
  geometry.setAttribute('normal', normal);
  geometry.setIndex(index);
  const scene = new Scene();
  const material = new MeshBasicMaterial();
  const instance = new InstancedMesh(geometry, material, 1);
  scene.add(new Mesh(geometry, material), new Mesh(geometry, material), instance);
  const uploads = new GpuUploads(renderer as unknown as WebGLRenderer, realSeconds(0.008), () => clock.ms);
  expect(uploads.step([scene])).toBe(false);
  expect(seen).toEqual([position, normal]);
  expect(renderer.autoClear).toBe(true);
  expect(uploads.completed).toBe(seen.length);
  expect(uploads.step([scene])).toBe(true);
  expect(seen).toEqual([position, normal, index, instance.instanceMatrix]);
  position.needsUpdate = true;
  expect(uploads.step([scene])).toBe(true);
  expect(seen).toEqual([position, normal, index, instance.instanceMatrix, position]);
  expect(uploads.step([scene])).toBe(true);
  expect(renderer.render).toHaveBeenCalledTimes(seen.length);
  expect(uploads.completed).toBe(seen.length);
  uploads.dispose();
  expect(geometry.getAttribute('position')).toBe(position);
});
