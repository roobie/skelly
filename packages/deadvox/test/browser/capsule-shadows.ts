import { CapsuleShadows } from '@skelly/presentation/internal/render/capsuleShadows.ts';
import {
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  OrthographicCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';

import senses from '../../../mods/skelly.senses/senses.json' with { type: 'json' };

/** Exercises the production Lambert patch at the content's point-light uniform budget, without world generation. */
export function capsuleShadowProof() {
  const renderer = new WebGLRenderer();
  renderer.setSize(64, 64);
  const target = new WebGLRenderTarget(64, 64);
  renderer.setRenderTarget(target);
  const scene = new Scene();
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
  camera.position.z = 6;
  camera.updateMatrixWorld();
  const material = new MeshLambertMaterial({ color: 0xff_ff_ff });
  const geometry = new PlaneGeometry(4, 4);
  scene.add(new Mesh(geometry, material));
  const tuning = senses.senses.find((sense) => sense.id === 'player')!.light;
  const itemSlots = tuning.heldLamps + tuning.droppedLamps;
  const slots = itemSlots + tuning.renderedFixtureLimit;
  const shadows = new CapsuleShadows(slots, itemSlots, tuning.capsuleShadow);
  shadows.patch.install(material);
  const lights = Array.from({ length: slots }, (_, index) => {
    const light = new PointLight(0xff_ff_ff, index === 0 ? 10 : 0, 10);
    light.position.z = 4;
    scene.add(light);
    return light;
  });
  const capsule = { start: new Vector3(0, -0.7, 2), end: new Vector3(0, 0.7, 2), radius: 0.3 };
  const bodies = [{ active: true, owner: 1, position: new Vector3(0, 0, 2), capsules: [capsule] }];
  const pixels = new Uint8Array(64 * 64 * 4);
  const sample = () => {
    shadows.update(lights, bodies, new Matrix4().copy(camera.matrixWorldInverse));
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 64, 64, pixels);
    return { center: pixels[(32 * 64 + 32) * 4]!, side: pixels[(32 * 64 + 54) * 4]! };
  };
  try {
    const blocked = sample();
    capsule.start.z = 6;
    capsule.end.z = 6;
    const beyond = sample();
    bodies[0]!.active = false;
    const absent = sample();
    return { blocked, beyond, absent, programs: renderer.info.programs?.length ?? 0 };
  } finally {
    geometry.dispose();
    material.dispose();
    target.dispose();
    renderer.dispose();
  }
}
