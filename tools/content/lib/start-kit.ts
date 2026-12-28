// The TypeScript copy of `tools/jsonnet/lib/start-kit.libsonnet`, paired with it while Jsonnet start mods still
// import that library; see `test/content-library-pairs.test.mjs`, `PAIRS`.
//
// `dayCycle.json` is a Jsonnet output not migrated yet, so this reads its compiled JSON.
import dayCycle from '../../../packages/mods/skelly.day-cycle/dayCycle.json' with { type: 'json' };
import { sortedSet } from './order.ts';
import {
  type Reentry,
  reentry,
  type StartAbility,
  type StartKitEntry,
  type StartPool,
  type StartWound,
} from './reentry.ts';
import owners from './start-kit-owners.json' with { type: 'json' };

type CellPosition = readonly [number, number, number];

interface StartPlacement {
  readonly template: string;
  readonly cell: readonly [number, number];
  readonly spawn: CellPosition;
  readonly minimumOpenDescents?: number;
  readonly descents: readonly unknown[];
  readonly fixedLoot?: readonly unknown[];
}

interface FixtureShadowMeasurement {
  readonly warmupFrames: number;
  readonly sampleFrames: number;
  readonly poses: readonly {
    readonly id: string;
    readonly crowd: 'near' | 'out-of-reach';
    readonly position: CellPosition;
    readonly yaw: number;
    readonly pitch: number;
  }[];
}

interface StartOverrides {
  readonly id?: string;
  readonly site?: string;
  readonly kit?: readonly StartKitEntry[];
  readonly wounds?: readonly StartWound[];
  readonly allSkills?: number | null;
  readonly skills?: Readonly<Record<string, number>>;
  readonly recipes?: readonly string[];
  readonly attributes?: Readonly<Record<string, number>>;
  readonly abilities?: readonly StartAbility[];
  readonly pools?: readonly StartPool[];
  readonly reentry?: Reentry;
  readonly defaultForSite?: true;
  readonly debugOnly?: true;
  readonly seed?: number;
  readonly storeys?: number;
  readonly density?: number | null;
  readonly startTimeGameTimeOfDay?: string;
  readonly viewRadiusM?: number;
  readonly startSeat?: string;
  readonly placement?: StartPlacement;
  readonly fixtureShadowMeasurement?: FixtureShadowMeasurement;
  readonly supportLoss?: readonly CellPosition[];
  readonly blockDamage?: readonly { readonly cell: CellPosition; readonly damage: number }[];
  readonly fires?: readonly { readonly cell: CellPosition; readonly strength: number }[];
  readonly switches?: readonly (
    | { readonly furniture: string; readonly at: CellPosition; readonly enabled: boolean }
    | { readonly furniture: string; readonly ask: string; readonly child: string; readonly enabled: boolean }
  )[];
}

// Generic spreads infer intersections, but an optional override leaves the inherited value intact when absent.
type Spread<A, B> = A extends unknown ? (B extends unknown ? SpreadPair<A, B> : never) : never;

type SpreadPair<A, B> = {
  [K in keyof A as B extends Record<K, unknown> ? never : K]: K extends keyof B
    ? Required<A>[K] | Required<B>[K]
    : A[K];
} & {
  [K in keyof B as K extends keyof A ? (B extends Record<K, unknown> ? K : never) : K]: B[K];
};

interface FixtureStartOverrides extends StartOverrides {
  readonly id: string;
  readonly site: string;
}

interface LayoutStartInput {
  readonly id: string;
  readonly startTimeGameTimeOfDay?: string | undefined;
}

interface CommonStart {
  readonly seed: number;
  readonly storeys: number;
  readonly density: number | null;
  readonly startTimeGameTimeOfDay: string;
  readonly reentry: Reentry;
  readonly kit: readonly StartKitEntry[];
  readonly wounds: readonly StartWound[];
  readonly skills: Readonly<Record<string, number>>;
  readonly recipes: readonly string[];
  readonly defaultForSite: true;
}

const ASCII_UPPER = /[A-Z]/g;
const asciiLower = (text: string): string => text.replace(ASCII_UPPER, (char) => char.toLowerCase());

/** The day-cycle document, used for shared start times such as noon, midnight and the default start time. */
export const day = dayCycle.dayCycle;

/** Base fields shared by normal starts before a scenario supplies its id, site and overrides. */
export const common: CommonStart = {
  seed: 1,
  storeys: 1,
  density: null,
  startTimeGameTimeOfDay: day.defaultStartGameTimeOfDay,
  reentry,
  kit: reentry.kit,
  wounds: [],
  skills: {},
  recipes: reentry.recipes,
  defaultForSite: true,
};

interface StartRow {
  readonly kit: readonly { readonly id: string }[];
}

// Omit on a whole union would discard fields unique to one start and separate each kit from its row.
type FilteredStart<T extends StartRow> = T extends unknown
  ? Omit<T, 'kit'> & { readonly kit: readonly T['kit'][number][] }
  : never;
type WithoutSiteDefault<T> = T extends unknown ? Omit<T, 'defaultForSite'> : never;

/** Drops inherited canned beans from `row.kit`, matching Jsonnet's `row + kit.withoutInheritedBeans`. */
export const withoutInheritedBeans = <T extends StartRow>(row: T): FilteredStart<T> => {
  const result: StartRow = {
    ...row,
    kit: row.kit.filter((entry) => entry.id !== 'beans'),
  };
  return result as FilteredStart<T>;
};

const debugReentry: Reentry = {
  ...withoutInheritedBeans(reentry),
  id: 'debug_reentry',
  allSkills: 10,
};

type LookRow<T extends StartRow> = Spread<
  FilteredStart<T>,
  { debugOnly: true; allSkills: number; skills: Readonly<Record<string, number>>; reentry: Reentry }
>;

/**
 * Turns a scenario's own start row into a debug fixture so the look keeps its placement: debug-only, every skill at
 * the top level and without inherited beans for the first character and every new one; see `docs/PROCESS.md`,
 * "Reviews by eye and by play". A start's own skills override `allSkills`, so this drops `row`'s skills before
 * applying any `overrides`.
 */
export function look<T extends StartRow>(row: T): LookRow<T>;
export function look<T extends StartRow, O extends StartOverrides>(row: T, overrides: O): Spread<LookRow<T>, O>;
export function look(row: StartRow, overrides?: StartOverrides): object {
  return {
    ...withoutInheritedBeans(row),
    debugOnly: true,
    allSkills: 10,
    skills: {},
    reentry: debugReentry,
    ...(overrides ?? {}),
  };
}

/**
 * Base fields of every debug, review and test fixture start (`common` under `look`), exposed so fixtures can extend
 * `fixtureBase.kit`, `fixtureBase.recipes` or `fixtureBase.reentry`.
 */
export const fixtureBase = look(common);

/** Every debug, review and test fixture start inherits `fixtureBase` with `overrides` applied on top. */
export function fixture<T extends FixtureStartOverrides>(overrides: T): Spread<typeof fixtureBase, T> {
  const result: object = { ...fixtureBase, ...overrides };
  return result as Spread<typeof fixtureBase, T>;
}

/**
 * Drops `defaultForSite` so a fixture beside another start's site leaves that start as the site's default and is
 * reached only as a start mod.
 */
export function notSiteDefault<T extends { readonly defaultForSite?: unknown }>(start: T): WithoutSiteDefault<T> {
  const { defaultForSite: _, ...rest } = start;
  return rest as WithoutSiteDefault<T>;
}

/** A start mod's manifest dependencies: its own packs plus the owners of every item and recipe the kit hands over. */
export const dependencies = (packs: readonly string[]): string[] => sortedSet([...packs, ...owners]);

/** Builds one normal start row per layout, inheriting `layout.startTimeGameTimeOfDay` when present. */
export const fromLayouts = (layouts: readonly LayoutStartInput[]) =>
  layouts.map((layout) => ({
    ...common,
    id: asciiLower(layout.id),
    site: layout.id,
    ...(layout.startTimeGameTimeOfDay === undefined ? {} : { startTimeGameTimeOfDay: layout.startTimeGameTimeOfDay }),
  }));

/** Like `fromLayouts`, with inherited beans removed from each start's kit for test sites. */
export const testStartsFromLayouts = (layouts: readonly LayoutStartInput[]) =>
  fromLayouts(layouts).map((start) => withoutInheritedBeans(start));
