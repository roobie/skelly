import { Smoke } from '@skelly/engine/internal/core/smoke.ts';
import type { Vec3 } from '@skelly/engine/world';
import {
  AdditiveBlending,
  DataTexture,
  InstancedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Vector3,
} from 'three';
import { WebGLRenderList } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import { describe, expect, it } from 'vitest';
import graphics from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import fire from '../../mods/skelly.natural-world/block-materials.json' with { type: 'json' };
import { SmokeBillboards } from '../src/render/smokeBillboards.ts';

const tuning = {
  ...graphics.graphics[0]!.smoke,
  defaultPath: 'billboards' as const,
  billboards: { ...graphics.graphics[0]!.smoke.billboards, maxSprites: 8, maxPerCell: 1 },
};
const field = (cells: Vec3[]) => {
  const smoke = new Smoke();
  smoke.restoreState(
    {
      noiseSeed: 1,
      transportPhase: 0,
      remainderGameSeconds: 0,
      pending: [],
      entries: cells.map((cell) => ({ cell, density: 1 })),
    },
    fire.fireTuning[0]!.smoke,
  );
  return smoke;
};

describe('smoke batch compositing', () => {
  it.each([10, -10])('draws foreground smoke after a flame with the camera at world z=%s', (offset) => {
    const atlas = new DataTexture();
    const billboards = new SmokeBillboards(tuning, atlas);
    const camera = new PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0.5, 0.5, offset);
    billboards.sync(field([[0, 0, offset - 2]]), 1, 0);
    billboards.prepare(camera);
    const flame = new Mesh(
      new PlaneGeometry(),
      new MeshBasicMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending }),
    );
    flame.position.set(0.5, 0.5, offset - 4);
    const scene = new Scene();
    scene.add(flame, billboards.mesh);
    scene.updateMatrixWorld(true);
    try {
      const smokeZ = billboards.mesh.geometry.getAttribute('smokeCentre').getZ(0);
      expect(smokeZ).toBeLessThan(camera.position.z);
      expect(smokeZ).toBeGreaterThan(flame.position.z);
      // Exercise three's sorter itself; its declarations lag the constructor and camera argument.
      const list = Reflect.construct(WebGLRenderList, []) as WebGLRenderList;
      for (const mesh of [flame, billboards.mesh]) {
        const { z } = new Vector3().setFromMatrixPosition(mesh.matrixWorld).project(camera);
        Reflect.apply(list.push, list, [mesh, mesh.geometry, mesh.material, 0, z, null, camera]);
      }
      Reflect.apply(list.sort, list, [undefined, undefined]);
      expect(list.transparent).toHaveLength(2);
      expect(list.transparent[0]?.object === flame).toBe(true);
      expect(list.transparent[1]?.object === billboards.mesh).toBe(true);
    } finally {
      billboards.dispose();
      atlas.dispose();
      flame.geometry.dispose();
      flame.material.dispose();
    }
  });

  it('uploads only live instance components and reuses the update ranges', () => {
    const atlas = new DataTexture();
    const billboards = new SmokeBillboards(tuning, atlas);
    const camera = new PerspectiveCamera();
    try {
      billboards.sync(field([[0, 0, -2]]), 1, 0);
      billboards.prepare(camera);
      const attributes = Object.values(billboards.mesh.geometry.attributes).filter(
        (attribute): attribute is InstancedBufferAttribute => attribute instanceof InstancedBufferAttribute,
      );
      expect(attributes.length).toBeGreaterThan(0);
      const ranges = attributes.map((attribute) => attribute.updateRanges[0]);
      billboards.sync(
        field([
          [0, 0, -2],
          [0, 1, -3],
        ]),
        1,
        1,
      );
      billboards.prepare(camera);
      const live = billboards.mesh.geometry.instanceCount;
      expect(live).toBeGreaterThan(0);
      expect(live).toBeLessThan(tuning.billboards.maxSprites);
      for (const [index, attribute] of attributes.entries()) {
        expect(attribute.updateRanges).toHaveLength(1);
        expect(attribute.updateRanges[0]).toBe(ranges[index]);
        expect(attribute.updateRanges[0]?.start).toBe(0);
        expect(attribute.updateRanges[0]?.count).toBe(live * attribute.itemSize);
      }
    } finally {
      billboards.dispose();
      atlas.dispose();
    }
  });
});
