import {
  authoringIssues,
  authoringReuse,
  buildRegistry,
  type ContentIssue,
  type ContentSource,
} from '@skelly/engine/content';
import type { ContentFile } from '@skelly/engine/internal/core/schema.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { parkedRoom } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { describe, expect, it } from 'vitest';
import { compileJsonnetFile } from '../../../tools/jsonnet/index.mjs';
import { FIXTURE_MATERIAL, fixtureBreach, fixtureMaterials, fixtureSounds } from './economyFixtures.ts';
import { parkedVehicleSources } from './fixtures/parkedVehicles.ts';

// The map kit fixture's route assembly answers a fixture brief; each case breaks one fit rule.
const KITS = JSON.parse(compileJsonnetFile('packages/deadvox/test/fixtures/jsonnet/map-kits.jsonnet')) as ContentFile;

type Assembly = NonNullable<ContentFile['mapAssemblies']>[number];
type Brief = NonNullable<ContentFile['buildingBriefs']>[number];
type Setting = NonNullable<ContentFile['worldSettings']>[number];
type Piece = NonNullable<ContentFile['mapPieces']>[number];

const route = KITS.mapAssemblies!.find(({ id }) => id === 'fixture_route')!;
const roomA = KITS.mapPieces!.find(({ id }) => id === 'room_a')!;

const SERVICE = 'fixture_service';
const AFTERMATH = 'fixture_broken';

/**
 * Room A with its north-east column taken out of reserved circulation, so a fixture may stand there. Fitted and bare
 * rooms claim the same cells, so they are variants of one slot; the fixture stands beside the reserved floor.
 */
const serviceRoom = (id: string, fitted: boolean, style = roomA.style): Piece => {
  const piece = structuredClone(roomA);
  piece.id = id;
  piece.style = style;
  piece.ownership.layers.forEach((layer, y) => {
    if (y > 0) {
      layer[0] = y === 1 && fitted ? 'RRRS' : 'RRRA';
    }
  });
  if (fitted) {
    piece.layers[1]![0] = '...F';
    piece.palette.F = { furniture: 'fixture_fixture' };
  }
  return piece;
};

/**
 * A portless nook behind room A, two rows deep and with no reserved cells, its fixture in the far east corner. Only the
 * floor the nook leaves free reaches the fixture; a boxed nook puts crates on the cells west and north of it.
 */
const freeFloorNook = (id: string, boxed: boolean): Piece => {
  const crate = boxed ? 'S' : 'A';
  const air = ['AAAA', 'AAAA'];
  const open = ['....', '....'];
  return {
    id,
    style: roomA.style,
    size: [4, 5, 2],
    lootContext: roomA.lootContext,
    palette: { ...roomA.palette, F: { furniture: 'fixture_fixture' }, C: { furniture: 'fixture_crate' } },
    layers: [['====', '===='], boxed ? ['...C', '..CF'] : ['....', '...F'], open, open, open],
    ownership: { layers: [['SSSS', 'SSSS'], [`AAA${crate}`, `AA${crate}S`], air, air, air] },
    anchors: {},
    ports: [],
  };
};

/**
 * A tiny hall whose only ground-storey opening is a south doorway two cells wide, with two cells of wall beyond
 * the walk on north and west, so the entrance walk reaches the south edge alone; `open: false` walls it shut.
 */
const frontHall = (id: string, open: boolean): Piece => {
  const doorway = open ? '==..==' : '======';
  const passage = open ? 'SSRRSS' : 'SSSSSS';
  const walls = ['======', '======', '==...=', '==...=', '==...=', doorway];
  const claims = ['SSSSSS', 'SSSSSS', 'SSRRRS', 'SSRRRS', 'SSRRRS', passage];
  return {
    id,
    style: roomA.style,
    size: [6, 5, 6],
    lootContext: roomA.lootContext,
    palette: { ...roomA.palette },
    layers: [['======', '======', '======', '======', '======', '======'], walls, walls, walls, walls],
    ownership: {
      layers: [['SSSSSS', 'SSSSSS', 'SSSSSS', 'SSSSSS', 'SSSSSS', 'SSSSSS'], claims, claims, claims, claims],
    },
    anchors: {},
    ports: [],
  };
};

/** The hall as an answer whose declared front edge is `front`, over the open or shut doorway piece. */
const frontAnswer = (front: 'n' | 'e' | 's' | 'w', open = true): Assembly => ({
  id: 'fixture_answer',
  brief: 'fixture_brief',
  eligibility: { settlementKinds: ['fixture_kind'] },
  lootContext: route.lootContext,
  size: [6, 5, 6],
  slots: [
    {
      id: 'hall',
      at: [0, 0, 0],
      size: [6, 5, 6],
      turn: 0,
      choices: [{ ref: { kind: 'piece', id: open ? 'front_hall' : 'front_hall_shut' }, weight: 1 }],
    },
  ],
  joins: [],
  anchors: { entry: { kind: 'standing', at: [3, 1, 4] }, objective: { kind: 'standing', at: [4, 1, 3] } },
  ports: [],
  access: { ground: 'ground', entrance: [3, 1, 4], storeys: [{ id: 'ground', floor: 1 }], stairs: [], front },
});

const frontContent = (): Partial<ContentFile> => ({
  mapPieces: [...KITS.mapPieces!, frontHall('front_hall', true), frontHall('front_hall_shut', false)],
});

const frontBrief = (): Brief => brief({ plot: { along: 6, depth: 6 } });

const [, , NOOK_AT] = route.size;

/** The route answer with a nook slot behind its front room, built from `choices`. */
const nookAnswer = (choices: readonly string[]): Assembly =>
  answer({
    size: [route.size[0], route.size[1], NOOK_AT + 2],
    slots: [
      ...structuredClone(route.slots),
      {
        id: 'nook',
        at: [0, 0, NOOK_AT],
        size: [4, 5, 2],
        turn: 0,
        choices: choices.map((id) => ({ ref: { kind: 'piece', id }, weight: 1 })),
      },
    ],
  });

const nookBrief = (): Brief => brief({ plot: { along: route.size[0], depth: NOOK_AT + 2 }, program: SERVICED_PROGRAM });

const fixtureFurniture = (id: string, serves?: string[]): NonNullable<ContentFile['furniture']>[number] => ({
  id,
  name: id,
  size: [1, 1, 1],
  color: '#808080',
  massKg: 1,
  breach: fixtureBreach(),
  material: FIXTURE_MATERIAL,
  ...(serves ? { serves } : {}),
});

const servingLamp = (): NonNullable<ContentFile['furniture']>[number] => ({
  ...fixtureFurniture('fixture_lamp', [SERVICE]),
  mount: 'ceiling',
  solid: false,
  shape: [{ position: [0.4, 0.5, 0.4], size: [0.2, 0.5, 0.2] }],
});

const serviceContent = (): Partial<ContentFile> => ({
  furnitureMaterials: fixtureMaterials(),
  sounds: fixtureSounds(),
  furniture: [fixtureFurniture('fixture_fixture', [SERVICE]), fixtureFurniture('fixture_crate')],
  mapPieces: [
    ...KITS.mapPieces!,
    serviceRoom('fitted_room', true),
    serviceRoom('fitted_other_room', true, 'fixture_other'),
    serviceRoom('bare_other_room', false, 'fixture_other'),
    freeFloorNook('open_nook', false),
    freeFloorNook('boxed_nook', true),
  ],
});

/** The route answer with its front slot built from `choices`. */
const servicedAnswer = (choices: readonly string[], overrides: Partial<Assembly> = {}): Assembly => {
  const assembly = answer(overrides);
  assembly.slots[0]!.choices = choices.map((id) => ({ ref: { kind: 'piece', id }, weight: 1 }));
  return assembly;
};

const SERVICED_PROGRAM: Brief['program'] = {
  entry: { purpose: 'Where a body comes in.', serves: [SERVICE] },
  objective: { purpose: 'The far room.' },
};

const answer = (overrides: Partial<Assembly> = {}): Assembly => ({
  ...structuredClone(route),
  id: 'fixture_answer',
  brief: 'fixture_brief',
  eligibility: { settlementKinds: ['fixture_kind'] },
  access: { ground: 'ground', entrance: [1, 1, 2], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
  ...overrides,
});

const brief = (overrides: Partial<Brief> = {}): Brief => ({
  id: 'fixture_brief',
  setting: 'fixture_setting',
  tags: ['fixture'],
  eligibility: { settlementKinds: ['fixture_kind'] },
  plot: { along: route.size[0], depth: route.size[2] },
  styles: ['fixture_style', 'fixture_other'],
  storeys: [1, 1],
  program: { entry: { purpose: 'Where a body comes in.' }, objective: { purpose: 'The far room.' } },
  references: ['A fixture reference.'],
  facade: 'A fixture facade.',
  cover: 'Fixture cover.',
  ...overrides,
});

const fitContent = (
  assembly: Assembly,
  answered: Brief,
  data: Partial<ContentFile> = {},
  setting: Partial<Setting> = {},
): ContentFile => {
  const kits = structuredClone(KITS);
  return {
    ...kits,
    ...data,
    mapAssemblies: [...kits.mapAssemblies!, assembly, ...(data.mapAssemblies ?? [])],
    worldSettings: [
      {
        id: 'fixture_setting',
        region: 'Here.',
        era: 'Now.',
        buildingCulture: 'Plain.',
        settlementKinds: ['fixture_kind'],
        tags: { fixture: 'A fixture tag.' },
        ...setting,
      },
    ],
    buildingBriefs: [answered],
  };
};

const contentIssues = (...args: Parameters<typeof fitContent>): ContentIssue[] => {
  const { registry, issues } = buildRegistry([{ source: 'fit-fixture.json', data: fitContent(...args) }]);
  return [...issues, ...authoringIssues(registry)];
};

const fitIssues = (...args: Parameters<typeof contentIssues>): ContentIssue[] =>
  contentIssues(...args).filter(({ message }) => message.includes('brief "fixture_brief"'));

const RULE = /breaks the (\w+) rule/;

const rulesOf = (issues: readonly ContentIssue[]) =>
  issues.map(({ path, message }) => ({ path, rule: RULE.exec(message)?.[1] }));

// The answer assembly is appended after the fixture kit's own assemblies, so its index follows the fixture's list.
const ANSWER = `mapAssemblies[${KITS.mapAssemblies!.length}]`;

describe('building fit check', () => {
  it('accepts an assembly that fits its brief over every slot variant', () => {
    expect(contentIssues(answer(), brief())).toEqual([]);
  });

  it('reports a footprint larger than the plot', () => {
    const issues = fitIssues(answer(), brief({ plot: { along: route.size[0] - 1, depth: route.size[2] } }));
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.size`, rule: 'plot' }]);
  });

  it('reports declared storeys outside the brief range', () => {
    const issues = fitIssues(answer(), brief({ storeys: [2, 3] }));
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.access.storeys`, rule: 'storeys' }]);
  });

  it('reports a style that only one slot variant builds in', () => {
    const issues = fitIssues(answer(), brief({ styles: ['fixture_style'] }));
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'styles' }]);
    expect(issues[0]!.message).toContain('front=piece:room_b');
  });

  it('reports a style a pool places the whole assembly in', () => {
    const issues = fitIssues(answer(), brief({ styles: ['fixture_style', 'fixture_other'] }), {
      mapPools: [
        {
          id: 'fixture_pool',
          choices: [{ ref: { kind: 'assembly', id: 'fixture_answer', style: 'fixture_third' }, weight: 1 }],
        },
      ],
      mapStyles: [...KITS.mapStyles!, { ...KITS.mapStyles![0]!, id: 'fixture_third' }],
    });
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'styles' }]);
    expect(issues[0]!.message).toContain('style "fixture_third"');
  });

  it('reports a style a pool asks of a wrapper whose one slot sets its own', () => {
    // The work sites' wrapper: one slot builds the whole route in a style of its own, so the pool's style reaches
    // nothing and the place that asked for it would get the slot's.
    const wrapper = answer({
      slots: [
        {
          id: 'build',
          at: [0, 0, 0],
          size: route.size,
          turn: 0,
          choices: [{ ref: { kind: 'assembly', id: 'fixture_route', style: 'fixture_style' }, weight: 1 }],
        },
      ],
      joins: [],
      ports: route.ports.map(({ id }) => ({ id, port: id, slot: 'build' })),
    });
    const issues = fitIssues(wrapper, brief(), {
      mapPools: [
        {
          id: 'fixture_pool',
          choices: [{ ref: { kind: 'assembly', id: 'fixture_answer', style: 'fixture_other' }, weight: 1 }],
        },
      ],
    });
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'styles' }]);
    expect(issues[0]!.message).toContain('builds no piece in it');
  });

  it('reports an entrance that reaches no opening on the front edge it defaults to', () => {
    // Two empty rows on the north side leave the entrance no floor to walk to the north edge, which is the front an
    // answer without `access.front` declares.
    const setback = 2;
    const shifted = structuredClone(route);
    const issues = fitIssues(
      answer({
        size: [route.size[0], route.size[1], route.size[2] + setback],
        slots: shifted.slots.map((slot) => ({ ...slot, at: [slot.at[0], slot.at[1], slot.at[2] + setback] })),
        joins: shifted.joins.map((join) => ({
          ...join,
          seam: { ...join.seam, at: [join.seam.at[0], join.seam.at[1], join.seam.at[2] + setback] },
        })),
        anchors: Object.fromEntries(
          Object.entries(shifted.anchors).map(([id, anchor]) => [
            id,
            { ...anchor, at: [anchor.at[0], anchor.at[1], anchor.at[2] + setback] },
          ]),
        ),
        access: { ground: 'ground', entrance: [1, 1, 2 + setback], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
      }),
      brief({ plot: { along: route.size[0], depth: route.size[2] + setback } }),
    );
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.access.entrance`, rule: 'entrance' }]);
  });

  it('accepts an entrance on the edge the building declares as its front', () => {
    // The hall's walk reaches only its south edge, and that is the edge it declares.
    expect(contentIssues(frontAnswer('s'), frontBrief(), frontContent())).toEqual([]);
  });

  it('reports an entrance that reaches no opening on the declared front edge', () => {
    const issues = fitIssues(frontAnswer('n'), frontBrief(), frontContent());
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.access.entrance`, rule: 'entrance' }]);
  });

  it('reports a front entrance the building itself obstructs', () => {
    const issues = fitIssues(frontAnswer('s', false), frontBrief(), frontContent());
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.access.entrance`, rule: 'entrance' }]);
  });

  /** The hall's answer with a declared local way from its lot's road connection to its door. */
  const approachAnswer = (front: 'n' | 's', surface = 'fixture_floor'): Assembly => {
    const hall = frontAnswer(front);
    return { ...hall, access: { ...hall.access!, approach: { kind: 'trail', surface } } };
  };

  it('accepts an approach over a doorway the entrance walk reaches', () => {
    expect(contentIssues(approachAnswer('s'), frontBrief(), frontContent())).toEqual([]);
  });

  it('reports an approach whose entrance reaches no opening on the front edge', () => {
    const issues = contentIssues(approachAnswer('n'), frontBrief(), frontContent());
    expect(issues.filter(({ message }) => message.includes('declares a way'))).toEqual([
      {
        source: 'fit-fixture.json',
        path: `${ANSWER}.access.approach`,
        message: 'declares a way but the entrance reaches no ground-storey opening on the front edge',
      },
    ]);
  });

  it('reports an approach surface no block provides', () => {
    const issues = contentIssues(approachAnswer('s', 'no_such_block'), frontBrief(), frontContent());
    expect(issues.filter(({ message }) => message.includes('no block'))).toEqual([
      {
        source: 'fit-fixture.json',
        path: `${ANSWER}.access.approach.surface`,
        message: 'no block "no_such_block"',
      },
    ]);
  });

  it('reports a program room without a standing anchor', () => {
    const issues = fitIssues(
      answer(),
      brief({ program: { entry: { purpose: 'In.' }, objective: { purpose: 'Far.' }, cellar: { purpose: 'Down.' } } }),
    );
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.anchors.cellar`, rule: 'program' }]);
  });

  describe('cellar rooms', () => {
    const CellarProgram: Brief['program'] = {
      entry: { purpose: 'In.' },
      objective: { purpose: 'Far.' },
      down: { purpose: 'Below.', cellar: true, serves: [SERVICE] },
    };
    // By default the cellar storey is declared at the floor the fixture has and the ground storey a layer over it: only
    // the declared storeys decide whether an answer has a cellar, and on which storey the fixture's floor lies.
    const cellared = (anchors: Assembly['anchors'] = route.anchors, cellar = 1): Assembly =>
      answer({
        size: [route.size[0], route.size[1] + cellar, route.size[2]],
        anchors,
        access: {
          ground: 'ground',
          entrance: [1, 1, 2],
          storeys: [
            { id: 'cellar', floor: cellar },
            { id: 'ground', floor: cellar + 1 },
          ],
          stairs: [],
        },
      });
    const cellarBrief = () => brief({ storeys: [1, 2], program: CellarProgram });
    const ruled = (issues: readonly ContentIssue[], rule: string) =>
      issues.filter(({ message }) => RULE.exec(message)?.[1] === rule);

    it('leaves a cellar room and its services out of an answer without a cellar', () => {
      expect(fitIssues(answer(), cellarBrief(), serviceContent())).toEqual([]);
    });

    it('counts no cellar storey against the brief storeys', () => {
      const issues = fitIssues(cellared(), brief({ storeys: [1, 1], program: CellarProgram }), serviceContent());
      expect(ruled(issues, 'storeys')).toEqual([]);
    });

    it('requires a cellar room and its services of an answer with a cellar storey', () => {
      const issues = fitIssues(cellared(), cellarBrief(), serviceContent());
      expect(rulesOf(ruled(issues, 'program'))).toEqual([{ path: `${ANSWER}.anchors.down`, rule: 'program' }]);
      expect(ruled(issues, 'services')[0]?.message).toContain(`no piece serves "${SERVICE}"`);
    });

    it('reports a cellar room whose anchor stands on no cellar storey', () => {
      const down: Assembly['anchors'] = { ...route.anchors, down: { kind: 'standing', at: [9, 1, 2] } };
      expect(ruled(fitIssues(cellared(down), cellarBrief(), serviceContent()), 'program')).toEqual([]);
      // The anchor stays on the fixture's supported floor, now below the declared cellar storey.
      const belowCellar = cellared(down, 2);
      const messages = ruled(fitIssues(belowCellar, cellarBrief(), serviceContent()), 'program').map(
        ({ message }) => message,
      );
      expect(messages).toContainEqual(expect.stringContaining('cellar room "down" stands on no cellar storey'));
    });
  });

  it('reports a program room no walk from the entrance reaches', () => {
    // A portless room behind an empty gap: its anchor stands, but no floor joins it to the entrance.
    const gap = 2;
    const room = KITS.mapPieces!.find(({ id }) => id === 'room_a')!;
    const islandAt = route.size[2] + gap;
    const issues = fitIssues(
      answer({
        size: [route.size[0], route.size[1], islandAt + room.size[2]],
        slots: [
          ...structuredClone(route.slots),
          {
            id: 'island',
            at: [0, 0, islandAt],
            size: [...room.size],
            turn: 0,
            choices: [{ ref: { kind: 'piece', id: 'island_room' }, weight: 1 }],
          },
        ],
        anchors: { ...route.anchors, island: { kind: 'standing', at: [1, 1, islandAt + 2] } },
      }),
      brief({
        plot: { along: route.size[0], depth: islandAt + room.size[2] },
        program: { entry: { purpose: 'In.' }, objective: { purpose: 'Far.' }, island: { purpose: 'Cut off.' } },
      }),
      { mapPieces: [...KITS.mapPieces!, { ...structuredClone(room), id: 'island_room', ports: [] }] },
    );
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.anchors.island`, rule: 'program' }]);
  });
});

const [, , DOOR_AT] = route.size;
const BACK_AT = DOOR_AT + 1;

/** A doorway alternative two cells wide and four high, from its layers and claims, bottom up. */
const doorPiece = (id: string, layers: string[], claims: string[], palette: Piece['palette'] = {}): Piece => ({
  id,
  style: roomA.style,
  size: [2, 4, 1],
  lootContext: roomA.lootContext,
  palette: { ...roomA.palette, ...palette },
  layers: layers.map((row) => [row]),
  ownership: { layers: claims.map((row) => [row]) },
  anchors: {},
  ports: [],
});

const LEAF = ['DD', 'DD', 'DD', 'DD'];
const CLAIMED = ['SS', 'SS', 'SS', 'SS'];
const OPEN = ['..', '..', '..', '..'];
const AIR = ['AA', 'AA', 'AA', 'AA'];
const leafPiece = (id: string, door: Piece['palette'][string]) => doorPiece(id, LEAF, CLAIMED, { D: door });

const doorContent = (): Partial<ContentFile> => {
  const furniture = fixtureFurniture('fixture_door');
  const door = {
    ...furniture,
    size: [2, 4, 1] as typeof furniture.size,
    door: { handlingSimSeconds: simSeconds(0.5), methods: {} },
  };
  return {
    furnitureMaterials: fixtureMaterials(),
    sounds: fixtureSounds(),
    furniture: [door, fixtureFurniture('fixture_crate')],
    items: [
      {
        id: 'fixture_key',
        name: 'Key',
        category: 'tool',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
        key: { lock: 'fixture_lock' },
      },
    ],
    boardings: [
      {
        id: 'fixture_boards',
        name: 'Boards',
        fits: 'door',
        color: '#808080',
        thicknessBlocks: 0.1,
        boards: [{ from: 0, height: 1 }],
      },
    ],
    mapPieces: [
      ...KITS.mapPieces!,
      { ...structuredClone(roomA), id: 'back_room', ports: [] },
      { ...doorPiece('sill', ['=='], ['SS']), size: [2, 1, 1] },
      leafPiece('leaf_door', { furniture: 'fixture_door', facing: 's' }),
      leafPiece('locked_door', { furniture: 'fixture_door', facing: 's', lock: { id: 'fixture_lock', locked: true } }),
      leafPiece('boarded_door', {
        furniture: 'fixture_door',
        facing: 's',
        boarding: { type: 'fixture_boards', side: 'front' },
      }),
      doorPiece('missing_door', OPEN, AIR),
      doorPiece('crated_door', ['C.', '..', '..', '..'], ['SA', 'AA', 'AA', 'AA'], {
        C: { furniture: 'fixture_crate' },
      }),
      doorPiece('walled_door', ['==', '==', '==', '=='], CLAIMED),
      doorPiece('unclaimed_door', OPEN, ['..', '..', '..', '..']),
    ],
  };
};

/**
 * The route answer with a portless back room behind its front room, joined to it only through a two-cell gap in an
 * unclaimed wall. The gap is a slot built from `choices`, over a sill of its own.
 */
const doorAnswer = (choices: readonly string[], doorway = true): Assembly =>
  answer({
    size: [route.size[0], route.size[1], BACK_AT + roomA.size[2]],
    slots: [
      ...structuredClone(route.slots),
      {
        id: 'sill',
        at: [1, 0, DOOR_AT],
        size: [2, 1, 1],
        turn: 0,
        choices: [{ ref: { kind: 'piece', id: 'sill' }, weight: 1 }],
      },
      {
        id: 'door',
        at: [1, 1, DOOR_AT],
        size: [2, 4, 1],
        turn: 0,
        choices: choices.map((id) => ({ ref: { kind: 'piece', id }, weight: 1 })),
        ...(doorway ? { doorway: true as const } : {}),
      },
      {
        id: 'back',
        at: [0, 0, BACK_AT],
        size: [...roomA.size],
        turn: 0,
        choices: [{ ref: { kind: 'piece', id: 'back_room' }, weight: 1 }],
      },
    ],
    anchors: { ...route.anchors, back: { kind: 'standing', at: [1, 1, BACK_AT + 2] } },
  });

const doorBrief = (): Brief =>
  brief({
    plot: { along: route.size[0], depth: BACK_AT + roomA.size[2] },
    program: { entry: { purpose: 'In.' }, objective: { purpose: 'Far.' }, back: { purpose: 'Through the door.' } },
  });

describe('building doorway contract', () => {
  it('walks through a doorway whose alternatives are a leaf, a locked leaf, a boarded leaf and no door', () => {
    expect(
      contentIssues(
        doorAnswer(['leaf_door', 'locked_door', 'boarded_door', 'missing_door']),
        doorBrief(),
        doorContent(),
      ),
    ).toEqual([]);
  });

  it('walks through no door leaf in a slot not declared a doorway', () => {
    const issues = fitIssues(doorAnswer(['leaf_door'], false), doorBrief(), doorContent());
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.anchors.back`, rule: 'program' }]);
  });

  const gapAnswer = (odds?: Assembly['aftermathOdds']) => {
    const size: Assembly['size'] = [2, 4, 1];
    const gap = (id: string, doorway: boolean): Assembly => ({
      id,
      lootContext: route.lootContext,
      size,
      slots: [
        {
          id: 'held',
          at: [0, 0, 0],
          size,
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'leaf_door' }, weight: 1 }],
          ...(doorway ? { doorway: true as const } : {}),
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    const assembly = doorAnswer(['leaf_door'], false);
    assembly.slots.find(({ id }) => id === 'door')!.choices = ['declared_gap', 'plain_gap'].map((id) => ({
      ref: { kind: 'assembly', id },
      weight: 1,
    }));
    return contentIssues({ ...assembly, ...(odds ? { aftermathOdds: odds } : {}) }, doorBrief(), {
      ...doorContent(),
      aftermathTags: [{ id: AFTERMATH }],
      mapAssemblies: [gap('declared_gap', true), { ...gap('plain_gap', false), aftermath: [AFTERMATH] }],
    });
  };

  it('walks through no doorway that only one of the alternative assemblies declares', () => {
    expect(rulesOf(gapAnswer())).toEqual([{ path: `${ANSWER}.anchors.back`, rule: 'program' }]);
  });

  it('walks through a doorway every alternative declares that the aftermath odds leave in the draw', () => {
    expect(gapAnswer({ [AFTERMATH]: 0 })).toEqual([]);
  });

  it.each([
    ['crated_door', 'holds "fixture_crate", which is not a door leaf that opens'],
    ['walled_door', 'fills cell [0,0,0] with a solid block'],
    ['unclaimed_door', 'leaves cell [0,0,0] unclaimed'],
  ])('reports a doorway alternative %s that closes the way', (blocked, reason) => {
    // A closed doorway may also cut the program walk; only the doorway report is this case's contract.
    const issues = fitIssues(doorAnswer([blocked]), doorBrief(), doorContent()).filter(
      ({ message }) => RULE.exec(message)?.[1] === 'doorways',
    );
    expect(issues.map(({ path }) => path)).toEqual([`${ANSWER}.slots`]);
    expect(issues[0]!.message).toContain(`door=piece:${blocked}`);
    expect(issues[0]!.message).toContain(reason);
  });
});

describe('building fits across selections', () => {
  it('walks an assembly again in a selection whose opt-in overrides a piece the assembly places', () => {
    const reuse = authoringReuse();
    // Parsed again for each registry, as validate parses every file again for each selection.
    const defaults = () => ({
      source: 'fit-fixture.json',
      data: fitContent(
        servicedAnswer(['fitted_room', 'fitted_other_room']),
        brief({ program: SERVICED_PROGRAM }),
        serviceContent(),
      ),
    });
    const fitOf = (sources: ContentSource[]) => {
      const { registry } = buildRegistry(sources);
      return authoringIssues(registry, { reuse }).filter(({ message }) => message.includes('brief "fixture_brief"'));
    };
    expect(fitOf([defaults()])).toEqual([]);
    const bare = { source: 'opt-in.json', data: { mapPieces: [serviceRoom('fitted_room', false)] } };
    expect(rulesOf(fitOf([defaults(), bare]))).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
  });
});

describe('building services check', () => {
  it('accepts a required service every front variant places beside the walk', () => {
    const issues = contentIssues(
      servicedAnswer(['fitted_room', 'fitted_other_room']),
      brief({ program: SERVICED_PROGRAM }),
      serviceContent(),
    );
    expect(issues).toEqual([]);
  });

  it('reports a required service no variant places', () => {
    const issues = fitIssues(answer(), brief({ program: SERVICED_PROGRAM }), serviceContent());
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
    expect(issues[0]!.message).toContain(`no piece serves "${SERVICE}"`);
  });

  it('reports a required service placed only where no walk from the entrance reaches', () => {
    // The fitted room stands behind an empty gap without ports: its fixture is beside reserved floor no walk joins.
    const gap = 2;
    const islandAt = route.size[2] + gap;
    const content = serviceContent();
    content.mapPieces!.push({ ...serviceRoom('fitted_island', true), ports: [] });
    content.mapPieces!.push({ ...serviceRoom('fitted_other_island', true, 'fixture_other'), ports: [] });
    const issues = fitIssues(
      answer({
        size: [route.size[0], route.size[1], islandAt + roomA.size[2]],
        slots: [
          ...structuredClone(route.slots),
          {
            id: 'island',
            at: [0, 0, islandAt],
            size: [...roomA.size],
            turn: 0,
            choices: [
              { ref: { kind: 'piece', id: 'fitted_island' }, weight: 1 },
              { ref: { kind: 'piece', id: 'fitted_other_island' }, weight: 1 },
            ],
          },
        ],
      }),
      brief({ plot: { along: route.size[0], depth: islandAt + roomA.size[2] }, program: SERVICED_PROGRAM }),
      content,
    );
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
    expect(issues[0]!.message).toContain(`no piece serving "${SERVICE}" stands beside a walk from the entrance`);
  });

  it('reports a slot variant that drops the required service', () => {
    const issues = fitIssues(
      servicedAnswer(['fitted_room', 'bare_other_room']),
      brief({ program: SERVICED_PROGRAM }),
      serviceContent(),
    );
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
    expect(issues[0]!.message).toContain('front=piece:bare_other_room');
  });

  it('asks no service of an alternative that odds set on an outer assembly zero', () => {
    const size: Assembly['size'] = [4, 5, 2];
    const content = serviceContent();
    content.aftermathTags = [{ id: AFTERMATH }];
    content.mapPieces!.find(({ id }) => id === 'boxed_nook')!.aftermath = [AFTERMATH];
    content.mapAssemblies = [
      {
        id: 'tuned_nook',
        lootContext: route.lootContext,
        size,
        slots: [
          {
            id: 'held',
            at: [0, 0, 0],
            size,
            turn: 0,
            choices: ['open_nook', 'boxed_nook'].map((id) => ({ ref: { kind: 'piece', id }, weight: 1 })),
          },
        ],
        joins: [],
        anchors: {},
        ports: [],
      },
    ];
    const assembly = nookAnswer(['open_nook']);
    assembly.slots.at(-1)!.choices = [{ ref: { kind: 'assembly', id: 'tuned_nook' }, weight: 1 }];
    expect(contentIssues({ ...assembly, aftermathOdds: { [AFTERMATH]: 0 } }, nookBrief(), content)).toEqual([]);
  });

  it('accepts a fixture reached through the floor its own variant leaves free', () => {
    expect(contentIssues(nookAnswer(['open_nook']), nookBrief(), serviceContent())).toEqual([]);
  });

  it('reports a fixture its own variant boxes in with furniture', () => {
    const issues = fitIssues(nookAnswer(['boxed_nook']), nookBrief(), serviceContent());
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
    expect(issues[0]!.message).toContain(`no piece serving "${SERVICE}" stands beside a walk from the entrance`);
  });

  it('reports the one variant of a slot that boxes its fixture in, without borrowing its sibling variant free floor', () => {
    const issues = fitIssues(nookAnswer(['open_nook', 'boxed_nook']), nookBrief(), serviceContent());
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
    expect(issues[0]!.message).toContain('nook=piece:boxed_nook');
  });

  it('reports a fixture its own variant shuts off with a parked vehicle', () => {
    const cars = parkedVehicleSources();
    const [wide, high, deep] = parkedRoom(
      buildRegistry(cars).registry,
      { blueprint: 'hatchback', facing: 'e' },
      0.5,
    ).size;
    // The room is as wide as the car, so the only way to the fixture at its far end is past the car.
    const depth = deep + 2;
    // A floor under the car's room and a layer of air over it.
    const tall = high + 2;
    const carNook = (parked: boolean): Piece => {
      const row = (cell: string) => cell.repeat(wide);
      const rows = (beside: string, beyond: string, far: string) => [
        ...Array.from({ length: deep }, () => row(beside)),
        row(beyond),
        far,
      ];
      const car = parked ? 'V' : '.';
      const claimed = parked ? 'S' : 'A';
      const level = rows(car, '.', row('.'));
      const fitted = rows(car, '.', `${'.'.repeat(wide - 1)}F`);
      const air = rows('.', '.', row('.'));
      const held = rows(claimed, 'A', row('A'));
      const free = rows('A', 'A', row('A'));
      return {
        id: 'car_nook',
        style: roomA.style,
        size: [wide, tall, depth],
        lootContext: roomA.lootContext,
        palette: {
          ...roomA.palette,
          F: { furniture: 'fixture_fixture' },
          V: { vehicle: { blueprint: 'hatchback', facing: 'e' } },
        },
        layers: [rows('=', '=', row('=')), fitted, ...Array.from({ length: high - 1 }, () => level), air],
        ownership: {
          layers: [
            rows('S', 'S', row('S')),
            rows(claimed, 'A', `${'A'.repeat(wide - 1)}S`),
            ...Array.from({ length: high - 1 }, () => held),
            free,
          ],
        },
        anchors: {},
        ports: [],
      };
    };
    const issuesOf = (parked: boolean) => {
      const content = serviceContent();
      content.mapPieces!.push(carNook(parked));
      const assembly = answer({
        size: [Math.max(wide, route.size[0]), Math.max(tall, route.size[1]), NOOK_AT + depth],
        slots: [
          ...structuredClone(route.slots),
          {
            id: 'nook',
            at: [0, 0, NOOK_AT],
            size: [wide, tall, depth],
            turn: 0,
            choices: [{ ref: { kind: 'piece', id: 'car_nook' }, weight: 1 }],
          },
        ],
      });
      const answered = brief({
        plot: { along: Math.max(wide, route.size[0]), depth: NOOK_AT + depth },
        program: SERVICED_PROGRAM,
      });
      const { registry, issues } = buildRegistry([
        ...cars,
        { source: 'fit-fixture.json', data: fitContent(assembly, answered, content) },
      ]);
      return [...issues, ...authoringIssues(registry)].filter(({ message }) =>
        message.includes('brief "fixture_brief"'),
      );
    };
    expect(issuesOf(false)).toEqual([]);
    expect(issuesOf(true).map(({ message }) => message)).toEqual([
      expect.stringContaining(`no piece serving "${SERVICE}" stands beside a walk from the entrance`),
    ]);
  });

  describe('a serving piece hung from the ceiling', () => {
    const LampHeight = roomA.size[1] + 3;
    /**
     * Room A three layers taller under a ceiling, a serving lamp hung from it over the north-east corner, a layer above
     * the head of a body standing there. With a `slab`, a solid block fills that layer under the lamp.
     */
    const lampRoom = (id: string, slab: boolean): Piece => {
      const rows = (row: string) => [row, row, row, row];
      const corner = (mark: string, rest: string) => [`${rest.repeat(3)}${mark}`, ...rows(rest.repeat(4)).slice(1)];
      const room = roomA.layers.slice(1).map(() => rows('....'));
      const reserved = roomA.layers.slice(1).map(() => rows('RRRR'));
      return {
        id,
        style: roomA.style,
        size: [4, LampHeight, 4],
        lootContext: roomA.lootContext,
        palette: { ...roomA.palette, L: { furniture: 'fixture_lamp' } },
        layers: [rows('===='), ...room, slab ? corner('=', '.') : rows('....'), corner('L', '.'), rows('====')],
        ownership: {
          layers: [rows('SSSS'), ...reserved, slab ? corner('S', 'A') : rows('AAAA'), corner('S', 'A'), rows('SSSS')],
        },
        anchors: {},
        ports: roomA.ports,
      };
    };
    const lampContent = (): Partial<ContentFile> => {
      const content = serviceContent();
      content.furniture!.push(servingLamp());
      content.mapPieces!.push(lampRoom('lamp_room', false), lampRoom('slab_lamp_room', true));
      return content;
    };
    const lampAnswer = (room: string): Assembly => {
      const assembly = answer({ size: [route.size[0], LampHeight, route.size[2]] });
      assembly.slots[0] = {
        ...assembly.slots[0]!,
        size: [4, LampHeight, 4],
        choices: [{ ref: { kind: 'piece', id: room }, weight: 1 }],
      };
      return assembly;
    };

    it('serves from under it, where a body stands on open floor', () => {
      expect(fitIssues(lampAnswer('lamp_room'), brief({ program: SERVICED_PROGRAM }), lampContent())).toEqual([]);
    });

    it('serves no body under it through a solid block', () => {
      const issues = fitIssues(lampAnswer('slab_lamp_room'), brief({ program: SERVICED_PROGRAM }), lampContent());
      expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
      expect(issues[0]!.message).toContain(`no piece serving "${SERVICE}" stands beside a walk from the entrance`);
    });
  });

  describe('alternative assemblies', () => {
    /** The nook slot's choices: each piece two assemblies down, so the alternatives part above the piece's own slot. */
    const nestedNook = (pieces: readonly string[], size: Assembly['size']) => {
      const holding = (id: string, kind: 'piece' | 'assembly', held: string): Assembly => ({
        id,
        lootContext: route.lootContext,
        size,
        slots: [{ id: 'held', at: [0, 0, 0], size, turn: 0, choices: [{ ref: { kind, id: held }, weight: 1 }] }],
        joins: [],
        anchors: {},
        ports: [],
      });
      return {
        slot: {
          id: 'nook',
          at: [0, 0, NOOK_AT] as Assembly['size'],
          size,
          turn: 0 as const,
          choices: pieces.map((piece) => ({ ref: { kind: 'assembly' as const, id: `outer_${piece}` }, weight: 1 })),
        },
        mapAssemblies: pieces.flatMap((piece) => [
          holding(`outer_${piece}`, 'assembly', `inner_${piece}`),
          holding(`inner_${piece}`, 'piece', piece),
        ]),
      };
    };

    const nestedIssues = (
      pieces: readonly string[],
      size: Assembly['size'],
      content: Partial<ContentFile>,
      { beside = [], sources = [] }: { beside?: Assembly['slots']; sources?: ContentSource[] } = {},
    ): string[] => {
      const { slot, mapAssemblies } = nestedNook(pieces, size);
      const [wide, tall, deep] = size;
      const along = Math.max(wide, route.size[0]);
      const assembly = answer({
        size: [along, Math.max(tall, route.size[1]), NOOK_AT + deep],
        slots: [...structuredClone(route.slots), slot, ...beside],
      });
      const answered = brief({ plot: { along, depth: NOOK_AT + deep }, program: SERVICED_PROGRAM });
      const { registry, issues } = buildRegistry([
        ...sources,
        { source: 'fit-fixture.json', data: fitContent(assembly, answered, { ...content, mapAssemblies }) },
      ]);
      return [...issues, ...authoringIssues(registry)].map(({ message }) => message);
    };

    const [, Under] = roomA.size;
    const NookSize: Assembly['size'] = [4, Under + 3, 2];

    /**
     * A portless nook with a serving lamp hung over its far row at `lampX`. `under` is what holds the cell over a
     * standing body's head in the north-east lamp's column: open air, a crate, or nothing claimed at all.
     */
    const lampNook = (id: string, lampX: number, under: 'A' | 'S' | '.'): Piece => {
      const far = (mark: string, rest: string, x: number) => [
        rest.repeat(4),
        `${rest.repeat(x)}${mark}${rest.repeat(3 - x)}`,
      ];
      const open = ['....', '....'];
      const air = ['AAAA', 'AAAA'];
      const body = Array.from({ length: Under - 1 }, () => open);
      return {
        id,
        style: roomA.style,
        size: [...NookSize],
        lootContext: roomA.lootContext,
        palette: { ...roomA.palette, L: { furniture: 'fixture_lamp' }, C: { furniture: 'fixture_crate' } },
        layers: [
          ['====', '===='],
          ...body,
          under === 'S' ? far('C', '.', 3) : open,
          far('L', '.', lampX),
          ['====', '===='],
        ],
        ownership: {
          layers: [
            ['SSSS', 'SSSS'],
            ...body.map(() => air),
            far(under, 'A', 3),
            far('S', 'A', lampX),
            ['SSSS', 'SSSS'],
          ],
        },
        anchors: {},
        ports: [],
      };
    };

    /** A piece that claims only the cell under the north-east lamp, as a crate or as open air. */
    const underLamp = (id: string, crate: boolean): Piece => {
      const only = (mark: string) =>
        Array.from({ length: NookSize[1] }, (_, y) => ['....', y === Under ? `...${mark}` : '....']);
      return {
        ...lampNook(id, 3, 'A'),
        layers: only(crate ? 'C' : '.'),
        ownership: { layers: only(crate ? 'S' : 'A') },
      };
    };

    const lampContent = (...pieces: Piece[]): Partial<ContentFile> => {
      const content = serviceContent();
      content.furniture!.push(servingLamp());
      content.mapPieces!.push(...pieces);
      return content;
    };

    it('lets no piece of one alternative assembly block the way in another', () => {
      const content = lampContent(lampNook('clear_nook', 3, 'A'), lampNook('crated_nook', 0, 'S'));
      expect(nestedIssues(['clear_nook', 'crated_nook'], NookSize, content)).toEqual([]);
    });

    it('lets a piece in a slot drawn beside an assembly block the way inside it', () => {
      // The nook leaves the cell under its lamp to the slot beside it, which is outside both its assemblies.
      const content = lampContent(
        lampNook('gapped_nook', 3, '.'),
        underLamp('open_under', false),
        underLamp('crate_under', true),
      );
      const issuesWith = (id: string) =>
        nestedIssues(['gapped_nook'], NookSize, content, {
          beside: [
            {
              id: 'under',
              at: [0, 0, NOOK_AT],
              size: NookSize,
              turn: 0,
              choices: [{ ref: { kind: 'piece', id }, weight: 1 }],
            },
          ],
        });
      expect(issuesWith('open_under')).toEqual([]);
      expect(issuesWith('crate_under')).toEqual([
        expect.stringContaining(`no piece serving "${SERVICE}" stands beside a walk from the entrance`),
      ]);
    });

    it('lets no alternative the aftermath odds zero block the way from the slot beside', () => {
      const content = lampContent(lampNook('gapped_nook', 3, '.'), underLamp('open_under', false), {
        ...underLamp('crate_under', true),
        aftermath: [AFTERMATH],
      });
      content.aftermathTags = [{ id: AFTERMATH }];
      const { slot, mapAssemblies } = nestedNook(['gapped_nook'], NookSize);
      const under: Assembly['slots'][number] = {
        id: 'under',
        at: [0, 0, NOOK_AT],
        size: NookSize,
        turn: 0,
        choices: ['open_under', 'crate_under'].map((id) => ({ ref: { kind: 'piece', id }, weight: 1 })),
      };
      const assembly = answer({
        size: [route.size[0], NookSize[1], NOOK_AT + NookSize[2]],
        slots: [...structuredClone(route.slots), slot, under],
        aftermathOdds: { [AFTERMATH]: 0 },
      });
      const answered = brief({
        plot: { along: route.size[0], depth: NOOK_AT + NookSize[2] },
        program: SERVICED_PROGRAM,
      });
      expect(contentIssues(assembly, answered, { ...content, mapAssemblies })).toEqual([]);
    });

    it('lets no vehicle of one alternative assembly block the way in another', () => {
      const cars = parkedVehicleSources();
      const [wide, high, deep] = parkedRoom(
        buildRegistry(cars).registry,
        { blueprint: 'hatchback', facing: 'e' },
        0.5,
      ).size;
      const size: Assembly['size'] = [wide, high + 2, deep + 3];
      // The car is as wide as the room, so it parts the front row from the far one. `parked` puts it there, with a
      // fixture of that nook's own in the front row, short of the car.
      const carNook = (id: string, parked: boolean): Piece => {
        const row = (cell: string) => cell.repeat(wide);
        const fixtureAt = (x: number, cell: string, rest: string) =>
          `${rest.repeat(x)}${cell}${rest.repeat(wide - 1 - x)}`;
        const layer = (front: string, beside: string, beyond: string, far: string) => [
          front,
          ...Array.from({ length: deep }, () => row(beside)),
          row(beyond),
          far,
        ];
        const [car, claimed, first, firstClaim] = parked
          ? (['V', 'S', fixtureAt(0, 'F', '.'), fixtureAt(0, 'S', 'A')] as const)
          : (['.', 'A', row('.'), row('A')] as const);
        const level = layer(row('.'), car, '.', row('.'));
        const fitted = layer(first, car, '.', fixtureAt(wide - 1, 'F', '.'));
        const air = layer(row('.'), '.', '.', row('.'));
        const held = layer(row('A'), claimed, 'A', row('A'));
        const free = layer(row('A'), 'A', 'A', row('A'));
        return {
          id,
          style: roomA.style,
          size: [...size],
          lootContext: roomA.lootContext,
          palette: {
            ...roomA.palette,
            F: { furniture: 'fixture_fixture' },
            V: { vehicle: { blueprint: 'hatchback', facing: 'e' } },
          },
          layers: [layer(row('='), '=', '=', row('=')), fitted, ...Array.from({ length: high - 1 }, () => level), air],
          ownership: {
            layers: [
              layer(row('S'), 'S', 'S', row('S')),
              layer(firstClaim, claimed, 'A', fixtureAt(wide - 1, 'S', 'A')),
              ...Array.from({ length: high - 1 }, () => held),
              free,
            ],
          },
          anchors: {},
          ports: [],
        };
      };
      const content = serviceContent();
      content.mapPieces!.push(carNook('clear_car_nook', false), carNook('parked_nook', true));
      expect(nestedIssues(['clear_car_nook', 'parked_nook'], size, content, { sources: cars })).toEqual([]);
    });

    it('lets a fixture be reached through a doorway only its own alternative assembly has', () => {
      // The open nook split in two: a doorway with no door over its near row, and its fixture in the far row.
      const row = (id: string, layers: string[], claims: string[]): Piece => ({
        ...freeFloorNook(id, false),
        size: [4, layers.length, 1],
        layers: layers.map((cells) => [cells]),
        ownership: { layers: claims.map((cells) => [cells]) },
      });
      const slot = (piece: string, [y, z]: [number, number], height: number): Assembly['slots'][number] => ({
        id: piece,
        at: [0, y, z],
        size: [4, height, 1],
        turn: 0,
        choices: [{ ref: { kind: 'piece', id: piece }, weight: 1 }],
      });
      const open = ['....', '....', '....', '....'];
      const air = ['AAAA', 'AAAA', 'AAAA', 'AAAA'];
      const content = serviceContent();
      content.mapPieces!.push(
        row('near_sill', ['===='], ['SSSS']),
        row('near_gap', open, air),
        row('far_row', ['====', '...F', ...open.slice(1)], ['SSSS', 'AAAS', ...air.slice(1)]),
      );
      content.mapAssemblies = [
        {
          id: 'doorway_nook',
          lootContext: route.lootContext,
          size: [4, 5, 2],
          slots: [
            slot('near_sill', [0, 0], 1),
            { ...slot('near_gap', [1, 0], 4), doorway: true },
            slot('far_row', [0, 1], 5),
          ],
          joins: [],
          anchors: {},
          ports: [],
        },
      ];
      const assembly = nookAnswer(['open_nook']);
      assembly.slots.at(-1)!.choices!.push({ ref: { kind: 'assembly', id: 'doorway_nook' }, weight: 1 });
      expect(fitIssues(assembly, nookBrief(), content)).toEqual([]);
    });
  });

  it('requires a standard of its settlement kind of an answer with its usage', () => {
    const standards = [{ settlementKind: 'fixture_kind', usage: 'Residential' as const, serves: [SERVICE] }];
    const residential = { lootContext: { usage: ['Residential' as const], tier: 'Tier1' as const } };
    const issues = fitIssues(answer(residential), brief(), serviceContent(), { standards });
    expect(rulesOf(issues)).toEqual([{ path: `${ANSWER}.slots`, rule: 'services' }]);
    expect(issues[0]!.message).toContain(`no piece serves "${SERVICE}"`);
  });

  it('leaves an answer without the standard usage to its brief rooms', () => {
    const standards = [{ settlementKind: 'fixture_kind', usage: 'Residential' as const, serves: [SERVICE] }];
    expect(fitIssues(answer(), brief(), serviceContent(), { standards })).toEqual([]);
  });
});
