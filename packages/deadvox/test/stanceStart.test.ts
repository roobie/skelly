import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { configFromUrl } from '@skelly/engine/session';
import { describe, expect, it } from 'vitest';
import movement from '../mods/skelly.deadvox.scenario.test-house.movement-look/pack/manifest.json' with {
  type: 'json',
};
import fast from '../mods/skelly.deadvox.scenario.test-house.stance-fast-look/pack/manifest.json' with { type: 'json' };
import normal from '../mods/skelly.deadvox.scenario.test-house.stance-look/pack/manifest.json' with { type: 'json' };
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

describe('movement look links', () => {
  it.each([normal, fast, movement])('admits one selected start through $id and its dependency closure', ({ id }) => {
    const query = new URLSearchParams({ 'start-mod': id });
    const linked = withReusedBuilds(() =>
      selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
        startMod: { form: 'id', id },
      }),
    );
    expect(linked.issues).toEqual([]);
    const config = configFromUrl(query, { debug: true }, linked.content, ragdollSweepViewer);
    expect(config.startId).toBe(linked.content.startModStart);
    expect(linked.content.registry.starts.has(config.startId)).toBe(true);
  });
});
