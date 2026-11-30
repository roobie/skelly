import { describe, expect, it, vi } from 'vitest';
import { buildRegistry } from '../src/core/content.ts';
import { admitPacks, type PackInput } from '../src/core/packAdmission.ts';
import type { ModIntake } from '../src/game/browserMods.ts';
import { selectBundledMods } from '../src/game/bundledMods.ts';

vi.mock('../src/game/bundledContent.ts', async (original) => ({
  ...(await original<object>()),
  optInPackIdentity: ({ manifest }: PackInput) => ({
    id: manifest.id,
    version: manifest.version,
    canonicalHash: 'fixture-hash',
  }),
}));

const pack = (id: string, dependencies: string[] = [], debugOnly = false): PackInput => ({
  source: id,
  manifest: {
    id,
    version: '1',
    tier: 'scenario',
    product: false,
    optIn: true,
    ...(debugOnly ? { debugOnly: true } : {}),
    dependencies,
    overrides: [],
    files: [],
  },
  files: [],
});
const marked = pack('fixture.tools', [], true);
const middle = pack('fixture.middle', [marked.manifest.id]);
const root = pack('fixture.root', [middle.manifest.id]);
const ordinary = pack('fixture.ordinary.debug');
const intake: ModIntake = {
  bundledMods: [],
  maxModBytes: 10_000,
  content: {
    entryPack: 'fixture.entry',
    bundledPackInputs: [],
    availablePackInputs: [marked, middle, root, ordinary],
    baseSources: [],
    buildBundledContent: (mods = []) => {
      const admission = admitPacks(mods);
      const content = buildRegistry(admission.sources);
      return { ...content, issues: [...admission.issues, ...content.issues] };
    },
  },
};

describe('debug-only pack selection', () => {
  it.each([
    { route: 'named', ids: [marked.manifest.id], startId: undefined },
    { route: 'start-mod', ids: [], startId: marked.manifest.id },
    { route: 'mods dependency', ids: [root.manifest.id], startId: undefined },
    { route: 'start-mod dependency', ids: [], startId: root.manifest.id },
  ])('requires debug for a pack reached by $route', ({ ids, startId }) => {
    const selection = startId === undefined ? {} : { startMod: { form: 'id' as const, id: startId } };
    const refused = selectBundledMods(intake, ids, [], selection);
    expect(refused.issues).toEqual([]);
    expect(refused.debugOnlyPack).toBe(marked.manifest.id);
    const allowed = selectBundledMods(intake, ids, [], { ...selection, debug: true });
    expect(allowed.issues).toEqual([]);
    expect(allowed.debugOnlyPack).toBeUndefined();
    expect(allowed.admitted.map(({ id }) => id)).toContain(marked.manifest.id);
  });

  it('does not infer a debug requirement from the id spelling', () => {
    const selected = selectBundledMods(intake, [ordinary.manifest.id]);
    expect(selected.issues).toEqual([]);
    expect(selected.debugOnlyPack).toBeUndefined();
    expect(selected.admitted.map(({ id }) => id)).toContain(ordinary.manifest.id);
  });

  it('keeps an inline mod’s debug-only metadata at the admission boundary', () => {
    const data = {
      id: 'fixture.upload',
      version: '1',
      tier: 'scenario',
      product: false,
      dependencies: [],
      overrides: [],
      debugOnly: true,
    };
    const selection = { startMod: { form: 'inline' as const, text: JSON.stringify(data) } };
    const refused = selectBundledMods(intake, [], [], selection);
    expect(refused.issues).toEqual([]);
    expect(refused.debugOnlyPack).toBe(data.id);
    expect(selectBundledMods(intake, [], [], { ...selection, debug: true }).debugOnlyPack).toBeUndefined();
  });

  it('refuses a kit pack whose manifest omits the debug-only marker', () => {
    const kit = pack('fixture.kit');
    kit.manifest.debugStartKit = true;
    expect(admitPacks([kit]).issues).not.toEqual([]);
    expect(admitPacks([{ ...kit, manifest: { ...kit.manifest, debugOnly: true } }]).issues).toEqual([]);
  });
});
