import { graphicsTuningOf } from '@skelly/engine/look';
import { type SkyFieldOwner, SkyFields } from '@skelly/engine/sky';
import type { LampReachCache } from '@skelly/engine/world';
import { CapsuleShadows } from '@skelly/presentation/internal/render/capsuleShadows.ts';
import { ChunkMeshes } from '@skelly/presentation/internal/render/chunks.ts';
import { FixtureReach } from '@skelly/presentation/internal/render/fixtureReach.ts';
import { MaterialPatches } from '@skelly/presentation/internal/render/materialPatches.ts';
import { opticLensPass } from '@skelly/presentation/internal/render/opticLens.ts';
import { Skylight } from '@skelly/presentation/internal/render/skylight.ts';
import { Mesh, Scene, ShaderLib, type WebGLProgramParametersWithUniforms } from 'three';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

it('scene patches and optic passes upload flat uniform arrays without three flattening vector objects', () => {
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
  patches.add(new CapsuleShadows(2, 1, { mobsPerLight: 1, capsulesPerMob: 1, emitterRadiusMetres: 0.1 }).patch);
  const chunks = new ChunkMeshes(1, registry);
  patches.apply(new Scene().add(new Mesh(undefined, chunks.material)));
  const shader = { ...ShaderLib.lambert, uniforms: {} };
  const optic = opticLensPass(tuning.opticLens);
  try {
    chunks.material.onBeforeCompile(shader as WebGLProgramParametersWithUniforms, undefined as never);
    const offenders: string[] = [];
    for (const [source, uniforms] of [
      ['scene', shader.uniforms],
      ['optic', optic.uniforms],
    ] as const) {
      expect(Object.keys(uniforms).length, source).toBeGreaterThan(0);
      for (const [name, { value }] of Object.entries(uniforms) as [string, { value: unknown }][]) {
        if (Array.isArray(value) && value.some((entry) => entry && typeof entry.toArray === 'function')) {
          offenders.push(`${source}.${name}: ${value[0].constructor.name}[]`);
        }
      }
    }
    expect(offenders, 'Object arrays force WebGLUniforms.flatten on every material upload').toEqual([]);
  } finally {
    optic.dispose();
    chunks.dispose();
    reach.dispose();
    sky.dispose();
  }
});
