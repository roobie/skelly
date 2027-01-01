// A self-burning processor made of fixture content: a kiln with one chamber, inert charges and a lighter.

import { baseContentSources } from '../baseContentFiles.ts';
import { buildFixtureRegistry } from '../economyFixtures.ts';

export const KILN = 'process_fixture_kiln';
export const BIG_KILN = 'process_fixture_big_kiln';
export const LOG = 'process_fixture_log';
export const PITH = 'process_fixture_pith';
export const CHAR = 'process_fixture_char';
export const STARTER = 'process_fixture_starter';
export const SPENT_STARTER = 'process_fixture_spent_starter';
/** Five logs into two char. */
export const BURN = 'process_fixture_burn';
/** Two pith into one char, in less time. */
export const SHORT = 'process_fixture_short';
/** An ordinary recipe on the same logs. */
export const SPLIT = 'process_fixture_split';
export const BURN_MINUTES = 2;
export const SHORT_MINUTES = 1;

const NAMES: Record<string, string> = {
  [LOG]: 'Log',
  [PITH]: 'Pith',
  [CHAR]: 'Char',
};

export const plain = (id: string, extra: object = {}) => ({
  id,
  name: NAMES[id] ?? id,
  category: 'material',
  size: [1, 1],
  weight: 100,
  stack: 10,
  ...extra,
});

export const kiln = (id: string, extra: object = {}) => ({
  id,
  name: id,
  size: [1, 1, 1],
  color: '#777777',
  massKg: 80,
  breach: { minimumStrength: 0.1, durability: 1 },
  container: { pockets: [{ grid: [4, 4], handlingSimSeconds: 0.5 }] },
  processor: { pocket: 0 },
  ruin: { debris: [] },
  ...extra,
});

/** A processor fed by its own firebox, the fuel it burns and the recipe fired in it. */
export const FED_KILN = 'process_fixture_fed_kiln';
export const TINDER = 'process_fixture_tinder';
export const FED = 'process_fixture_fed';
export const TINDER_MINUTES = 1;
export const FED_MINUTES = 3;
export const FED_LEVEL = 2;

export const tinder = plain(TINDER, { fuel: { kind: 'wood', burnTimeGameMinutes: TINDER_MINUTES } });

export const fedPockets = {
  pockets: [
    { name: 'Chamber', grid: [4, 4], handlingSimSeconds: 0.5 },
    { name: 'Fuel', grid: [4, 4], handlingSimSeconds: 0.5 },
  ],
};

export const fedKiln = (id: string = FED_KILN, extra: object = {}) =>
  kiln(id, {
    container: fedPockets,
    heatSource: { level: FED_LEVEL, pocket: 1, fuels: ['wood'] },
    ...extra,
  });

export const processRecipe = (id: string, extra: object = {}) => ({
  id,
  category: 'materials',
  tags: ['wood'],
  searchTerms: [],
  kind: 'process',
  processor: KILN,
  result: { item: CHAR, count: 2 },
  qualities: {},
  skills: {},
  timeGameMinutes: BURN_MINUTES,
  components: [[{ item: LOG, count: 5 }]],
  ...extra,
});

export const handRecipe = (id: string, extra: object = {}) => ({
  ...processRecipe(id),
  kind: undefined,
  processor: undefined,
  result: { item: CHAR, count: 1 },
  ...extra,
});

export interface ProcessorContent {
  readonly items?: readonly object[];
  readonly furniture?: readonly object[];
  readonly recipes?: readonly object[];
  readonly base?: boolean;
}

export const processorItems = [
  plain(LOG),
  plain(PITH),
  plain(CHAR),
  {
    id: STARTER,
    name: STARTER,
    category: 'tool',
    size: [1, 1],
    weight: 1,
    igniter: { capacity: 9, perIgnition: 1 },
  },
];

export const processorRecipes = [
  processRecipe(BURN),
  processRecipe(SHORT, {
    components: [[{ item: PITH, count: 2 }]],
    result: { item: CHAR, count: 1 },
    timeGameMinutes: SHORT_MINUTES,
  }),
  handRecipe(SPLIT),
];

/** A piece that is no processor. */
export const BOX = 'process_fixture_box';

/**
 * The fixture's content plus what a case adds; a repeated id replaces the fixture's own. `base` lays it over the base
 * stack, for a case that needs what only that has, at the price of building all of it.
 */
export const processorContent = ({ items = [], furniture = [], recipes = [], base = false }: ProcessorContent = {}) => {
  const merged = <T extends object>(standing: readonly T[], added: readonly object[]) => {
    const byId = new Map([...standing, ...added].map((entry) => [(entry as { id: string }).id, entry]));
    return [...byId.values()];
  };
  const own = { category: base ? 'materials' : 'fixture_category', tags: [] };
  return buildFixtureRegistry([
    ...(base ? baseContentSources() : []),
    {
      source: 'processor-fixture',
      data: {
        items: merged(processorItems, items),
        furniture: merged([kiln(KILN), kiln(BIG_KILN), kiln(BOX, { processor: undefined })], furniture),
        recipes: merged(processorRecipes, recipes).map((recipe) => ({ ...(recipe as object), ...own })),
      },
    },
  ]);
};
