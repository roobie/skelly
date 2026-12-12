import { common, fixture, look, notSiteDefault } from './start-kit.ts';

// Mutual assignability would accept `any`; comparing deferred conditionals only accepts identical types.
type Equal<A, B> = (<V>() => V extends A ? 1 : 2) extends <V>() => V extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

const row = { ...common, id: 'scenario', site: 'example', skills: { mechanics: 1 } };
const reset = look(row);
const overrides: { skills: { repair: number }; allSkills?: null } = { skills: { repair: 1 } };
const overridden = look(row, overrides);
const cleared = fixture({ id: 'test', site: 'example', allSkills: null });
declare const fixtureOverrides:
  | { id: string; site: string; allSkills: null }
  | { id: string; site: string; startTimeGameTimeOfDay: string };
const variant = fixture(fixtureOverrides);

declare const unionRow: typeof common & { site: string } & ({ id: 'wide'; viewRadiusM: 64 } | { id: 'plain' });
declare const radiusOverride: { viewRadiusM?: 32 };
const unionLook = look(unionRow, radiusOverride);
const nonDefault = notSiteDefault(fixture(unionRow));

// @ts-expect-error A fixture without its own kit shares the base kit's array, so a port copies it rather than pushing.
fixture({ id: 'test', site: 'example' }).kit.push({
  id: 'hammer',
  item: 'hammer',
  destination: { kind: 'hand', role: 'dominant' },
});

declare const maybeOverrides: typeof overrides | undefined;
// @ts-expect-error An absent override cannot guarantee the repair skill.
look(row, maybeOverrides);

export type StartKitChecks = [
  Expect<Equal<typeof reset.skills, Readonly<Record<string, number>>>>,
  Expect<Equal<typeof overridden.skills, { repair: number }>>,
  Expect<Equal<typeof overridden.allSkills, number | null>>,
  Expect<Equal<typeof cleared.allSkills, null>>,
  Expect<Equal<typeof variant.allSkills, number | null>>,
  Expect<Equal<typeof unionLook.viewRadiusM, 32 | 64 | undefined>>,
  Expect<Equal<Extract<typeof nonDefault, { id: 'wide' }>['viewRadiusM'], 64>>,
];
