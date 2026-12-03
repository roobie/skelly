import { Smoke } from '@skelly/engine/internal/core/smoke.ts';
import { graphicsTuningOf } from '@skelly/engine/look';
import type { Vec3 } from '@skelly/engine/world';
import { ModelFlames } from '@skelly/presentation/internal/render/modelFlame.ts';
import { SmokeBillboards } from '@skelly/presentation/internal/render/smokeBillboards.ts';
import { generateSmokeFrames } from '@skelly/presentation/internal/render/smokeFrames.ts';
import { SmokePass } from '@skelly/presentation/internal/render/smokePass.ts';
import {
  Color,
  DataTexture,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene,
  Vector4,
  WebGLRenderTarget,
} from 'three';
import type { PlayTestHandle } from './playTestHandle.ts';

/** Isolates viewer-path extinction from lighting, so bright pixels cannot be mistaken for ambient light changes. */
export const smokePictureProbe = (runtime: Pick<PlayTestHandle, 'engine' | 'view'>) => {
  const { renderer } = runtime.engine;
  if (!renderer) {
    throw new Error('Smoke pixel proof needs a rendered page');
  }
  const { smokeField } = runtime.view;
  const gl = renderer.getContext();
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 100);
  camera.position.set(0, 2, 0);
  const material = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
  const plane = new Mesh(new PlaneGeometry(30, 30), material);
  plane.position.set(0, 2, -10);
  scene.add(plane);
  const smokePass = new SmokePass(renderer, scene, graphicsTuningOf(runtime.engine.registry).smoke);
  smokePass.setPath('march');
  const target = new WebGLRenderTarget(32, 32);
  const pixels = new Uint8Array(32 * 32 * 4);
  const beforeTarget = renderer.getRenderTarget();
  const beforeViewport = renderer.getViewport(new Vector4());
  const beforeScissorTest = renderer.getScissorTest();
  renderer.setScissorTest(false);
  const pixelMean = () => {
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels);
    let sum = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      sum += pixels[index]! + pixels[index + 1]! + pixels[index + 2]!;
    }
    renderer.setRenderTarget(null);
    return sum / (32 * 32 * 3 * 255);
  };
  const measure = () => {
    renderer.setRenderTarget(null);
    renderer.setViewport(
      0,
      0,
      gl.drawingBufferWidth / renderer.getPixelRatio(),
      gl.drawingBufferHeight / renderer.getPixelRatio(),
    );
    renderer.setScissorTest(false);
    const center = new Uint8Array(4);
    for (let frame = 0; frame < 5; frame++) {
      renderer.clear();
      renderer.render(scene, camera);
      gl.finish();
    }
    const times: number[] = [];
    for (let frame = 0; frame < 20; frame++) {
      const start = performance.now();
      renderer.clear();
      renderer.render(scene, camera);
      gl.finish();
      gl.readPixels(
        Math.floor(gl.drawingBufferWidth / 2),
        Math.floor(gl.drawingBufferHeight / 2),
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        center,
      );
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return {
      median: times[10]!,
      p95: times[18]!,
      max: times[19]!,
      center: [...center],
      calls: renderer.info.render.calls,
    };
  };
  try {
    const clear = new Smoke();
    smokeField.sync(clear, 0.5);
    const clearPixel = pixelMean();
    const off = measure();
    const field = new Smoke();
    const entries: { cell: Vec3; density: number }[] = [];
    for (let x = -16; x < 16; x++) {
      for (let z = -32; z < 0; z++) {
        for (let y = 0; y < 32; y++) {
          entries.push({ cell: [x, y, z], density: 2 });
        }
      }
    }
    const tuning = [...runtime.engine.registry.fireTuning.values()][0]!.smoke;
    field.restoreState({ noiseSeed: 1, transportPhase: 0, remainderGameSeconds: 0, pending: [], entries }, tuning);
    const uploadStart = performance.now();
    smokeField.sync(field, 0.5);
    const uploadCpuMs = performance.now() - uploadStart;
    const obscuredPixel = pixelMean();
    const on = measure();
    const lateFlames = new ModelFlames('late-smoke-proof');
    const lateSurface = new Mesh(plane.geometry, lateFlames.mesh('#ffffff').material);
    lateSurface.position.copy(plane.position);
    const lateScene = new Scene();
    lateScene.add(lateSurface);
    const latePixel = () => {
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(lateScene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels);
      return pixels[(16 * 32 + 16) * 4]! / 255;
    };
    smokeField.sync(clear, 0.5);
    const lateClear = latePixel();
    smokeField.sync(field, 0.5);
    const lateObscured = latePixel();
    smokePass.setPath('billboards');
    const lateUnmarched = latePixel();
    smokePass.setPath('march');
    lateFlames.dispose();
    const resolutions = [1, 0.5, 0.25].map((resolution) => {
      smokePass.resolution = resolution;
      return { resolution, pixel: pixelMean() };
    });
    const paneMaterial = new MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      toneMapped: false,
    });
    const pane = new Mesh(new PlaneGeometry(30, 30), paneMaterial);
    pane.position.set(0, 2, -0.25);
    scene.add(pane);
    const blendedPixel = pixelMean();
    scene.remove(pane);
    pane.geometry.dispose();
    paneMaterial.dispose();
    const { uploads } = smokeField;
    smokeField.sync(field, 0.5);
    const unchangedUploads = smokeField.uploads === uploads;
    camera.position.z = -4;
    const insidePixel = pixelMean();
    plane.position.z = -4.5;
    const foregroundPixel = pixelMean();
    camera.position.x = 30;
    plane.position.x = 30;
    const alternatePixel = pixelMean();
    return {
      clearPixel,
      obscuredPixel,
      resolutions,
      blendedPixel,
      lateClear,
      lateObscured,
      lateUnmarched,
      billboards: billboardPixels(runtime),
      insidePixel,
      foregroundPixel,
      alternatePixel,
      off,
      on,
      uploadCpuMs,
      unchangedUploads,
      samples: entries.length,
      glError: gl.getError(),
      drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    };
  } finally {
    smokePass.dispose();
    runtime.engine.mood?.smoke?.setPath(runtime.engine.mood.smoke.path);
    if (runtime.engine.mood?.smoke?.path === 'march') {
      smokeField.sync(runtime.engine.simulationWorld.smoke, runtime.engine.config.scale.blockSize);
    }
    renderer.setRenderTarget(beforeTarget);
    renderer.setViewport(beforeViewport);
    renderer.setScissorTest(beforeScissorTest);
    plane.geometry.dispose();
    material.dispose();
    target.dispose();
  }
};

const billboardPixels = (runtime: Pick<PlayTestHandle, 'engine'>) => {
  const renderer = runtime.engine.renderer!;
  const policy = graphicsTuningOf(runtime.engine.registry).smoke;
  const tuning = { ...policy, frames: { ...policy.frames, frameCount: 5, frameSize: 32 } };
  const frames = generateSmokeFrames(tuning.frames);
  const atlas = new DataTexture(frames.data, frames.width, frames.height);
  atlas.minFilter = LinearFilter;
  atlas.magFilter = LinearFilter;
  atlas.needsUpdate = true;
  const billboards = new SmokeBillboards(tuning, atlas);
  billboards.mesh.material.toneMapped = false;
  const scene = new Scene();
  scene.background = new Color(0);
  scene.add(billboards.mesh);
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 2, 0);
  const lamp = new PointLight('#ffffff', 80, 20);
  lamp.position.copy(camera.position);
  scene.add(lamp);
  const field = new Smoke();
  const entries: { cell: Vec3; density: number }[] = [];
  for (let x = -3; x <= 3; x++) {
    for (let y = 1; y <= 7; y++) {
      for (let z = -8; z <= -2; z++) {
        entries.push({ cell: [x, y, z], density: 4 });
      }
    }
  }
  field.restoreState(
    { noiseSeed: 1, transportPhase: 0, remainderGameSeconds: 0, pending: [], entries },
    [...runtime.engine.registry.fireTuning.values()][0]!.smoke,
  );
  const target = new WebGLRenderTarget(32, 32);
  const previous = renderer.getRenderTarget();
  const pixels = new Uint8Array(32 * 32 * 4);
  const renderPixels = () => {
    renderer.setRenderTarget(target);
    renderer.clear();
    billboards.prepare(camera);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels);
    let total = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      total += pixels[i]! + pixels[i + 1]! + pixels[i + 2]!;
    }
    return total;
  };
  try {
    billboards.sync(field, 0.5, 0);
    lamp.visible = false;
    const unlit = renderPixels();
    lamp.visible = true;
    const lit = renderPixels();
    const first = pixels.slice();
    billboards.sync(field, 0.5, tuning.frames.loopGameSeconds / 4);
    renderPixels();
    let changed = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] !== first[i] || pixels[i + 1] !== first[i + 1] || pixels[i + 2] !== first[i + 2]) {
        changed += 1;
      }
    }
    return { unlit, lit, changed, instances: billboards.mesh.geometry.instanceCount };
  } finally {
    renderer.setRenderTarget(previous);
    billboards.dispose();
    atlas.dispose();
    target.dispose();
  }
};
