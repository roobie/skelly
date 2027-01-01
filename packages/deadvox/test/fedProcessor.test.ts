import type { BlockEntity } from '@skelly/engine/internal/core/blockEntities.ts';
import type { WorkPlan } from '@skelly/engine/internal/core/crafting.ts';
import { fireProcessor } from '@skelly/engine/internal/core/processors.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { createCommandRouter } from '@skelly/engine/internal/game/commandRouter.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { fireControlPanel } from '@skelly/presentation/internal/ui/fireControlPanel.ts';
import { processControlPanel, processHint } from '@skelly/presentation/internal/ui/processPanel.ts';
import { describe, expect, it } from 'vitest';
import { routerPorts } from './commandRouterPorts.ts';
import {
  BURN,
  CHAR,
  FED,
  FED_KILN,
  FED_LEVEL,
  FED_MINUTES,
  fedKiln,
  handRecipe,
  KILN,
  kiln,
  LOG,
  PITH,
  processorContent,
  processRecipe,
  SHORT,
  SHORT_MINUTES,
  STARTER,
  TINDER,
  TINDER_MINUTES,
  tinder,
} from './fixtures/processorFixture.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { arrange, fixture } from './powerCableFixture.ts';

/** A stove hot enough for the recipe, which is no processor. */
const STOVE = 'process_fixture_stove';
/** Hand work out of the fired charge's type, and out of fuel. */
const FROM_LOGS = 'process_fixture_from_logs';
const FROM_TINDER = 'process_fixture_from_tinder';
const { registry, issues } = processorContent({
  base: true,
  items: [tinder],
  furniture: [
    fedKiln(),
    kiln(STOVE, { processor: undefined, heatSource: { level: FED_LEVEL, pocket: 0, fuels: ['wood'] } }),
  ],
  recipes: [
    processRecipe(FED, { processor: FED_KILN, heat: { level: FED_LEVEL }, timeGameMinutes: FED_MINUTES }),
    handRecipe(FROM_LOGS, { components: [[{ item: LOG, count: 1 }]] }),
    handRecipe(FROM_TINDER, { components: [[{ item: TINDER, count: 1 }]] }),
  ],
});
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}
const FEET: Vec3 = [5, 1, 5];
/** The fed kiln stands first, so it has the lowest uid; then a self-burning one and a stove. */
const PIECES: [string, Vec3][] = [
  [FED_KILN, [4, 1, 5]],
  [KILN, [4, 1, 4]],
  [STOVE, [5, 1, 4]],
];
const START = 43_200;
const FUEL = TINDER_MINUTES * 60;
const BATCH = FED_MINUTES * 60;
const CHAMBER = 0;
const FIREBOX = 1;
/** One step of the game's clock too few, in seconds. */
const MILLISECOND = 0.001;

const scene = (restore?: SaveSnapshot) => {
  const start = {
    ...[...registry.starts.values()][0]!,
    recipes: [FED, BURN, SHORT, FROM_LOGS, FROM_TINDER],
    skills: {},
    kit: [
      { id: 'logs', item: LOG, count: 10, destination: { kind: 'pile' as const, pos: FEET } },
      { id: 'pith', item: PITH, count: 2, destination: { kind: 'pile' as const, pos: FEET } },
      { id: 'tinder', item: TINDER, count: 10, destination: { kind: 'pile' as const, pos: FEET } },
      { id: 'lighter', item: STARTER, count: 1, destination: { kind: 'hand' as const, role: 'dominant' as const } },
    ],
  };
  const made = fixture(restore, start as unknown as Parameters<typeof fixture>[1], [], {
    content: registry,
    furniture: PIECES.map(([type, pos]) => ({ type, pos, size: [1, 1, 1] as Vec3, facing: 'n' as const })),
  });
  const { session } = made;
  const { inventory, entities } = session;
  const [fed, self, stove] = PIECES.map(([, pos]) => entities.atOrigin(pos)!) as [
    BlockEntity,
    BlockEntity,
    BlockEntity,
  ];
  const router = createCommandRouter(
    routerPorts({ registry, session: () => session, inventory: () => inventory, sim: () => session.sim }),
  );
  const stack = (type: string) =>
    [...inventory.items()].find(({ item, location }) => item.type === type && location.kind === 'pile')!.item;
  /** Moves from the pile into a pocket, as the inventory screen does. */
  const put = (piece: BlockEntity, into: number, type: string, units: number) => {
    entities.markSearched(piece);
    return inventory.move(stack(type), { kind: 'furniture', entity: piece, pocket: into }, units);
  };
  const stoke = (piece: BlockEntity, units: number) =>
    arrange(put(piece, piece === fed ? FIREBOX : CHAMBER, TINDER, units).ok ? undefined : 'no', 'stoke');
  /** The piece's own Light or Put out. */
  const light = (piece: BlockEntity, lit = true) =>
    router.applyScreenCommand({ kind: 'furniture.fire', entityUid: piece.uid, lit });
  const jump = (seconds: number) => session.sim.setDebugCalendarTime(START + seconds);
  const pocket = (piece: BlockEntity, index: number) =>
    piece.pockets![index]!.map(({ item }) => ({ type: item.type, count: item.count }));
  const save = () => session.snapshot({ worldId: 'w', characterId: 'c' });
  const count = (type: string) =>
    [...inventory.items()].filter(({ item }) => item.type === type).reduce((sum, { item }) => sum + item.count, 0);
  const fire = () => fireProcessor(inventory, fed, session.character);
  return { ...made, inventory, entities, fed, self, stove, stack, put, stoke, light, jump, pocket, save, count, fire };
};

/** The fed kiln firing, on this much fuel. */
const firing = (units: number) => {
  const made = scene();
  arrange(made.put(made.fed, CHAMBER, LOG, 5).ok ? undefined : 'no', 'load');
  made.stoke(made.fed, units);
  arrange(made.light(made.fed), 'light');
  arrange(made.fire(), 'fire');
  return made;
};

const done = (made: ReturnType<typeof scene>) => {
  made.inventory.settleStanding();
  return made.fed.process === undefined;
};

describe('firing on a firebox', () => {
  it('asks for its fire to be lit first, and costs no ignition of its own', () => {
    const made = scene();
    const { fed, light, put, fire, pocket, stoke, inventory } = made;
    put(fed, CHAMBER, LOG, 5);
    stoke(fed, 1);
    expect(fire()).toBe('notLit');
    expect(pocket(fed, CHAMBER)).toEqual([{ type: LOG, count: 5 }]);
    arrange(light(fed), 'light');
    const lighter = () => (inventory.hands.right ?? inventory.hands.left)!.charges;
    const before = lighter();
    expect(fire()).toBeUndefined();
    expect(lighter()).toBe(before);
  });

  it('does not take a stove burning beside it for its own fire', () => {
    const { fed, stove, put, stoke, light, fire } = scene();
    put(fed, CHAMBER, LOG, 5);
    stoke(stove, 5);
    arrange(light(stove), 'light the stove');
    expect(fire()).toBe('notLit');
  });
});

describe('a batch on a firebox', () => {
  it('stops when the fuel is out, gets nothing for the dark and goes on once relit', () => {
    const made = firing(1);
    const { fed, jump, stoke, light } = made;
    jump(BATCH * 4);
    stoke(fed, 5);
    expect(fed.fire).toBeUndefined();
    arrange(light(fed), 'relight');
    jump(BATCH * 4 + BATCH - FUEL - MILLISECOND);
    expect(done(made)).toBe(false);
    jump(BATCH * 4 + BATCH - FUEL);
    expect(done(made)).toBe(true);
  });

  it('stops while its fire is put out, and goes on from there', () => {
    const made = firing(5);
    const { fed, jump, light } = made;
    jump(FUEL);
    arrange(light(fed, false), 'put out');
    jump(BATCH * 4);
    expect(done(made)).toBe(false);
    arrange(light(fed), 'relight');
    jump(BATCH * 4 + BATCH - FUEL - MILLISECOND);
    expect(done(made)).toBe(false);
    jump(BATCH * 4 + BATCH - FUEL);
    expect(done(made)).toBe(true);
  });

  it('comes out the same in one long step over a burnout as in many short ones', () => {
    const state = (made: ReturnType<typeof scene>) => {
      made.inventory.settleStanding();
      return { process: made.fed.process, fire: made.fed.fire, firebox: made.pocket(made.fed, FIREBOX) };
    };
    const long = firing(2);
    long.jump(BATCH);
    const short = firing(2);
    for (let seconds = 7; seconds < BATCH; seconds += 7) {
      short.jump(seconds);
      short.inventory.settleStanding();
    }
    short.jump(BATCH);
    expect(state(short)).toEqual(state(long));
    expect(long.fed.process).toBeDefined();
  });

  it('is done when it is due exactly as its fuel ends', () => {
    const made = firing(BATCH / FUEL);
    made.jump(BATCH);
    expect(done(made)).toBe(true);
    expect(made.fed.fire).toBeUndefined();
  });

  it('leaves the fire burning when it finishes', () => {
    const made = firing(5);
    made.jump(BATCH);
    expect(done(made)).toBe(true);
    expect(made.pocket(made.fed, CHAMBER)).toEqual([{ type: CHAR, count: 2 }]);
    expect(made.fed.fire?.lit).toBe(true);
  });

  it.each([
    ['running', 0],
    ['paused', BATCH * 2],
  ])('keeps its chamber shut and its firebox in use while %s', (_, seconds) => {
    const { fed, jump, put, pocket, inventory } = firing(1);
    jump(seconds);
    // Work by hand wants both hands.
    const lighter = (inventory.hands.right ?? inventory.hands.left)!;
    arrange(inventory.move(lighter, { kind: 'pile', pos: FEET }).ok ? undefined : 'no', 'put the lighter down');
    expect(put(fed, CHAMBER, PITH, 2).ok).toBe(false);
    expect(pocket(fed, CHAMBER)).toEqual([]);
    expect(put(fed, FIREBOX, TINDER, 2).ok).toBe(true);
    const queued = fed.pockets![FIREBOX]![0]!.item;
    expect(inventory.move(queued, { kind: 'pile', pos: FEET }, 1).ok).toBe(true);
    const admitted = (recipe: string, item: typeof queued) =>
      inventory.beginWork({
        kind: 'craft',
        recipe,
        selectedAlternatives: {},
        liquids: [],
        components: [{ item, count: 1 }],
        tools: [],
        gather: 0,
        work: gameMinutes(1),
      } as unknown as WorkPlan) !== undefined;
    const charge = [...inventory.items()].find(({ location }) => location.kind === 'process')!.item;
    expect(admitted(FROM_LOGS, charge)).toBe(false);
    // The same shape of work is admitted on the queued fuel.
    expect(admitted(FROM_TINDER, queued)).toBe(true);
  });

  it('is saved paused and goes on after a load', () => {
    const made = firing(1);
    made.jump(BATCH * 2);
    const saved = made.save();
    const loaded = scene(saved);
    expect(loaded.fed.process).toEqual(made.fed.process);
    loaded.stoke(loaded.fed, 5);
    arrange(loaded.light(loaded.fed), 'relight');
    loaded.jump(BATCH * 2 + BATCH - FUEL);
    expect(done(loaded)).toBe(true);
  });

  it('is left as it stands by a planning copy that settles, which can be copied again', () => {
    const made = firing(5);
    made.jump(BATCH * 2);
    const copy = made.inventory.project();
    const planned = copy.entities.byUid(made.fed.uid)!;
    const state = () => structuredClone({ process: planned.process, fire: planned.fire, pockets: planned.pockets });
    const before = state();
    copy.settleStanding();
    expect(state()).toEqual(before);
    expect(() => copy.project()).not.toThrow();
  });

  it('drops its result when ruined after its due instant, however late that is noticed', () => {
    const made = firing(5);
    const { fed, jump, session, count, entities } = made;
    jump(BATCH * 3);
    const { durability } = registry.furniture.get(FED_KILN)!.breach;
    expect(session.bashFurniture(fed, bluntBlowLanding(registry, FED_KILN, durability))).toBe('ruined');
    expect(entities.stands(fed)).toBe(false);
    expect(count(CHAR)).toBe(2);
  });

  it.each([
    // The self-burning one's charge, and how long after the fed one it is fired. The fed one has the lower uid.
    ['self-burning', PITH, 2, 0],
    // Its own firing is shorter than the fed one's, but starts too late to finish before it.
    ['fed', LOG, 5, BATCH - SHORT_MINUTES * 60],
  ] as const)('finishes in the order of the instants when the %s one is done first', (first, type, load, after) => {
    const made = firing(5);
    const { fed, self, put, jump, inventory, session } = made;
    jump(after);
    arrange(put(self, CHAMBER, type, load).ok ? undefined : 'no', 'load the other');
    arrange(fireProcessor(inventory, self, session.character), 'fire the other');
    jump(BATCH * 4);
    // The way a world drop is made: nothing settles on the way to it.
    inventory.create(TINDER);
    const ofFed = fed.pockets![CHAMBER]![0]!.item.uid;
    const ofSelf = self.pockets![CHAMBER]![0]!.item.uid;
    expect(ofFed < ofSelf).toBe(first === 'fed');
  });
});

describe('a saved fed batch is refused', () => {
  type Saved = SaveSnapshot & {
    character: {
      inventory: {
        entities: {
          entities: {
            process?: { leftGameMilliseconds?: number | undefined; doneAtGameMilliseconds?: number | undefined };
            fire?: { atGameMilliseconds: number } | undefined;
          }[];
        };
      };
    };
  };
  const forged = (change: (entity: Saved['character']['inventory']['entities']['entities'][number]) => void) => {
    const saved = structuredClone(firing(5).save()) as Saved;
    change(saved.character.inventory.entities.entities.find(({ process }) => process)!);
    return saved;
  };

  it.each([
    [
      'with more left than its recipe takes',
      (entity: Parameters<Parameters<typeof forged>[0]>[0]) => {
        entity.process!.leftGameMilliseconds = BATCH * 1000 + 1;
      },
    ],
    [
      'already done',
      (entity: Parameters<Parameters<typeof forged>[0]>[0]) => {
        entity.fire!.atGameMilliseconds = (START - BATCH) * 1000;
      },
    ],
    [
      'timed like a self-burning one',
      (entity: Parameters<Parameters<typeof forged>[0]>[0]) => {
        entity.process!.doneAtGameMilliseconds = (START + BATCH) * 1000;
        entity.process!.leftGameMilliseconds = undefined;
      },
    ],
  ])('that is %s', (_, change) => {
    const saved = forged(change);
    expect(() => scene(saved)).toThrow();
  });
});

describe('the opened fed processor', () => {
  it('shows its fire and its batch, and tells a paused batch from a burning one', () => {
    const made = firing(5);
    const { fed, inventory, session, jump, light } = made;
    const panel = () => processControlPanel(fed, inventory, session.character.knownRecipes)!;
    jump(FUEL);
    const burning = { status: panel().status, hint: processHint(fed, inventory) };
    expect(panel().fire?.payload?.kind).toBe('furniture.fire');
    expect(panel().payload?.kind).toBe('furniture.process');
    // At the same instant, so the time left is the same and only the pause differs.
    arrange(light(fed, false), 'put out');
    expect(panel().status).not.toBe(burning.status);
    expect(processHint(fed, inventory)).not.toBe(burning.hint);
  });

  it('shows a fire burnt out, and a batch paused, right after a clock jump', () => {
    const { fed, inventory, session, stove, stoke, light } = firing(1);
    stoke(stove, 1);
    arrange(light(stove), 'light the stove');
    const panel = () => processControlPanel(fed, inventory, session.character.knownRecipes)!;
    const burning = processHint(fed, inventory);
    session.jumpToCalendarGameSeconds(START + BATCH * 2);
    expect(panel().fire?.payload).toMatchObject({ lit: true });
    expect(fireControlPanel(stove, inventory)?.payload).toMatchObject({ lit: true });
    expect(processHint(fed, inventory)).not.toBe(burning);
  });

  it('shows a batch finished right after a clock jump past it', () => {
    const { fed, inventory, session } = firing(5);
    session.jumpToCalendarGameSeconds(START + BATCH * 2);
    expect(processControlPanel(fed, inventory, session.character.knownRecipes)?.payload).toBeUndefined();
    expect(processHint(fed, inventory)).toBeUndefined();
  });

  it('gives nothing back when a paused batch is given up', () => {
    const { fed, inventory, session, jump, count } = firing(1);
    const router = createCommandRouter(
      routerPorts({ registry, session: () => session, inventory: () => inventory, sim: () => session.sim }),
    );
    jump(BATCH * 2);
    const abort = processControlPanel(fed, inventory, session.character.knownRecipes)!.payload!;
    expect(router.applyScreenCommand(abort)).toBeUndefined();
    expect(fed.process).toBeUndefined();
    // Only the logs that were never loaded are left, and nothing was made.
    expect([count(LOG), count(CHAR)]).toEqual([5, 0]);
  });
});
