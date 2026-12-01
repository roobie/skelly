import { describe, expect, it, vi } from 'vitest';
import { buildRegistry } from '../src/core/content.ts';
import { admitPacks, type PackInput } from '../src/core/packAdmission.ts';
import { evaluateMods, type ModIntake } from '../src/game/browserMods.ts';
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

  it('admits browser files only with debug permission and ignores disabled marked files', () => {
    const mod = {
      source: 'fixture.json',
      enabled: true,
      text: JSON.stringify({
        id: 'fixture.browser',
        version: '1',
        tier: 'scenario',
        product: false,
        dependencies: [],
        overrides: [],
        debugOnly: true,
      }),
    };
    const refused = evaluateMods(intake, [mod]);
    expect(refused.issues.size).toBe(0);
    expect(refused.debugOnlyPack).toBe('fixture.browser');
    expect(refused.canStart).toBe(false);
    const allowed = evaluateMods(intake, [mod], true);
    expect(allowed.debugOnlyPack).toBeUndefined();
    expect(allowed.canStart).toBe(true);
    const disabled = evaluateMods(intake, [{ ...mod, enabled: false }]);
    expect(disabled.debugOnlyPack).toBeUndefined();
    expect(disabled.canStart).toBe(true);
  });

  it('adds the debug kit and its dependencies through browser admission only once', () => {
    const kit = pack('fixture.kit', [marked.manifest.id], true);
    kit.manifest.debugStartKit = true;
    const withKit = {
      ...intake,
      content: { ...intake.content, availablePackInputs: [...intake.content.availablePackInputs, kit] },
    };
    expect(evaluateMods(withKit, []).admittedPacks).not.toContain(kit);
    const selected = evaluateMods(withKit, [kit, marked], true);
    expect(selected.admittedPacks.filter(({ manifest }) => manifest.id === kit.manifest.id)).toEqual([kit]);
    const automatic = evaluateMods(withKit, [], true);
    expect(automatic.admittedPacks).toContain(kit);
    expect(automatic.admittedPacks).toContain(marked);
    expect(automatic.admittedInOrder).toContain(kit);
    expect(automatic.canStart).toBe(true);
  });

  it.each(['link', 'screen'])('admits the start mod last after the debug kit on the %s path', (route) => {
    const kit = pack('fixture.kit', [marked.manifest.id], true);
    kit.manifest.debugStartKit = true;
    const withKit = {
      ...intake,
      content: { ...intake.content, availablePackInputs: [...intake.content.availablePackInputs, kit] },
    };
    const result =
      route === 'link'
        ? selectBundledMods(withKit, [ordinary.manifest.id], [], {
            debug: true,
            startMod: { form: 'id', id: root.manifest.id },
          })
        : evaluateMods(withKit, [ordinary, marked, middle, root], true);
    expect([...result.issues.values()].flat()).toEqual([]);
    const ids =
      'admittedPacks' in result
        ? result.admittedPacks.map(({ manifest }) => manifest.id)
        : result.admitted.map(({ id }) => id);
    expect(ids).toContain(kit.manifest.id);
    expect(ids.at(-1)).toBe(root.manifest.id);
  });

  it('refuses a kit pack whose manifest omits the debug-only marker', () => {
    const kit = pack('fixture.kit');
    kit.manifest.debugStartKit = true;
    expect(admitPacks([kit]).issues).not.toEqual([]);
    expect(admitPacks([{ ...kit, manifest: { ...kit.manifest, debugOnly: true } }]).issues).toEqual([]);
  });
});
