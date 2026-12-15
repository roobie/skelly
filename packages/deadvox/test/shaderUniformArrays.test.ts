import { graphicsTuningOf } from '@skelly/engine/look';
import { type SkyFieldOwner, SkyFields } from '@skelly/engine/sky';
import type { LampReachCache } from '@skelly/engine/world';
import { CapsuleShadows } from '@skelly/presentation/internal/render/capsuleShadows.ts';
import { ChunkMeshes } from '@skelly/presentation/internal/render/chunks.ts';
import { FixtureReach } from '@skelly/presentation/internal/render/fixtureReach.ts';
import { MaterialPatches } from '@skelly/presentation/internal/render/materialPatches.ts';
import { createMoodOutputPass } from '@skelly/presentation/internal/render/moodOutput.ts';
import { opticLensPass } from '@skelly/presentation/internal/render/opticLens.ts';
import { opticApertureUniforms, opticReticleUniforms } from '@skelly/presentation/internal/render/opticSight.ts';
import { createSkyDome } from '@skelly/presentation/internal/render/skyDome.ts';
import { Skylight } from '@skelly/presentation/internal/render/skylight.ts';
import { Mesh, Scene, ShaderLib, type WebGLProgramParametersWithUniforms } from 'three';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';

function uniformArrays(root: object, owner: string) {
  const seen = new WeakSet<object>();
  const sources: { path: string; size: number }[] = [];
  const offenders: string[] = [];
  const check = (uniforms: Record<string, { value: unknown }>, path: string): void => {
    sources.push({ path, size: Object.keys(uniforms).length });
    for (const [name, { value }] of Object.entries(uniforms)) {
      if (Array.isArray(value)) {
        offenders.push(`${path}.${name}: ${value[0]?.constructor.name ?? 'empty'}[]`);
      }
    }
  };
  const visit = (value: unknown, path: string): void => {
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || seen.has(value)) {
      return;
    }
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      const source = `${path}.${key}`;
      if (key !== 'uniforms') {
        visit(child, source);
        continue;
      }
      if (seen.has(child)) {
        continue;
      }
      seen.add(child);
      check(child, source);
    }
  };
  visit(root, owner);
  return { sources, offenders };
}

it('owned scene materials and passes upload typed uniform arrays without WebGL conversions', () => {
  const registry = baseRegistry();
  const tuning = graphicsTuningOf(registry);
  const patches = new MaterialPatches();
  const sky = new Skylight(
    new SkyFields({} as SkyFieldOwner, { bottom: 0, top: 8 }),
    { itemLights: 1, blockSize: 1, viewRadiusM: 8, unbuiltCap: 1, skyJobsInFlight: 1, buildRadiusM: 8 },
    { submit: () => false, patches },
  );
  const reach = new FixtureReach({} as LampReachCache, 2, 1, 1, {
    cellBlocks: 1,
    rangeMetres: 4,
    viewBuildWorkPerFrame: 1,
  });
  patches.add(reach.patch);
  const capsules = new CapsuleShadows(2, 1, { mobsPerLight: 1, capsulesPerMob: 1, emitterRadiusMetres: 0.1 });
  patches.add(capsules.patch);
  const chunks = new ChunkMeshes(1, registry);
  const dome = createSkyDome(BASE_DAY_CYCLE.clouds, BASE_DAY_CYCLE.domeShape);
  const scene = new Scene().add(new Mesh(undefined, chunks.material), dome.mesh, dome.openSky);
  patches.apply(scene);
  const shader = { ...ShaderLib.lambert, uniforms: {} };
  const aperture = opticApertureUniforms(tuning.opticLens);
  const optic = opticLensPass(aperture);
  const output = createMoodOutputPass(aperture, opticReticleUniforms(tuning.opticLens));
  try {
    chunks.material.onBeforeCompile(shader as WebGLProgramParametersWithUniforms, undefined as never);
    // A mesh's parent leads back to other owners in the scene; material roots keep their reach independent.
    const owners = {
      chunk: shader,
      drawnSky: dome.mesh.material,
      reflectedSky: dome.openSky.material,
      optic,
      output,
    };
    const offenders: string[] = [];
    for (const [owner, root] of Object.entries(owners)) {
      const result = uniformArrays(root, owner);
      expect(result.sources.length, `${owner} must expose uniforms to the guard`).toBeGreaterThan(0);
      for (const { path, size } of result.sources) {
        expect(size, path).toBeGreaterThan(0);
      }
      offenders.push(...result.offenders);
    }
    expect(offenders, 'Uniform arrays must avoid object flattening and JS-array uploads').toEqual([]);
  } finally {
    dome.dispose();
    output.dispose();
    optic.dispose();
    chunks.dispose();
    capsules.dispose();
    reach.dispose();
    sky.dispose();
  }
});
