// An intact briefed building must hold under the support rule on natural ground, since support and collapse let a
// cell held only by luck fall in a later cascade (`docs/building-pathway.md`, "Fit check").
import type { Registry } from '@skelly/engine/content';
import { rootStyles } from '@skelly/engine/internal/core/buildingBriefs.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import type { ContentFile, KitRef, MapAssemblyDef } from '@skelly/engine/internal/core/schema.ts';
import { createSupport } from '@skelly/engine/internal/core/structureSupport.ts';
import {
  type CompiledTemplate,
  cellsOf,
  compileAssembly,
  compileMapPiece,
  compileTemplate,
  kitSlotChoices,
  placedBlockAt,
  placedCell,
  type Turn,
} from '@skelly/engine/internal/core/templates.ts';
import { type PackInput, selectBundledMods } from '@skelly/engine/packs';
import { expect, it } from 'vitest';
import { compileJsonnetFile } from '../../../tools/jsonnet/index.mjs';
import { productModIntake } from '../src/product/mods.ts';
import { baseRegistry, overlayContent } from './baseRegistry.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { sweepGroup } from './sweeps.ts';

/**
 * Buildings known not to hold, skipped by name until they do: issue #2031, buildings that do not hold.
 * Every entry is declared by a proof on the default content and still fails it, so the list cannot go stale.
 */
const KNOWN_UNSUPPORTED: ReadonlySet<string> = new Set([
  'bungalow',
  'corner_store',
  'garage',
  'gas_station',
  'hardware_store',
  'shed',
  'small_house',
]);

const declaresBriefed = ({ files }: PackInput): boolean =>
  files.some(({ data }) => (data as ContentFile).mapAssemblies?.some(({ brief }) => brief !== undefined) === true);

/** Each opt-in pack that declares a briefed building, as the game loads it on the defaults. */
const optInSelections = (): string[][] =>
  productModIntake.content.availablePackInputs
    .filter((pack) => pack.manifest.optIn && declaresBriefed(pack))
    .map(({ manifest }) => [manifest.id]);

interface Frame {
  readonly size: Vec3;
  readonly origin: Vec3;
  readonly turn: Turn;
}

/**
 * For each root cell that some slot alternative builds solid, the block of least span any alternative builds there,
 * walking every alternative at any depth in its inherited style as the fit check does
 * (`packages/engine/src/core/buildingBriefs.ts`, `slotVariants`).
 */
const weakestBlocks = (registry: Registry, root: MapAssemblyDef, style: string | undefined): Map<string, number> => {
  const spanOf = (block: number) => registry.blockMaterials.get(registry.blocks[block]!.material)?.span ?? 0;
  const weakest = new Map<string, number>();
  const walk = (assembly: MapAssemblyDef, frames: readonly Frame[], inherited: string | undefined): void => {
    const slots = [
      ...assembly.slots.map((slot) => ({ at: slot.at, turn: slot.turn, choices: kitSlotChoices(registry, slot) })),
      ...assembly.joins.map(({ seam }) => ({
        at: seam.at,
        turn: seam.turn,
        choices: [{ ref: { kind: 'piece', id: seam.piece } as KitRef }],
      })),
    ];
    for (const { at: origin, turn, choices } of slots) {
      for (const { ref } of choices) {
        const inner = ref.style ?? inherited;
        if (ref.kind === 'assembly') {
          const nested = registry.mapAssemblies.get(ref.id)!;
          walk(nested, [{ size: nested.size, origin, turn }, ...frames], inner);
          continue;
        }
        const piece = compileMapPiece(registry, registry.mapPieces.get(ref.id)!, {
          seed: 0,
          siteId: `support:${root.id}`,
          ...(inner === undefined ? {} : { style: inner }),
        });
        const lift: Frame[] = [{ size: piece.size, origin, turn }, ...frames];
        [...cellsOf(piece.size)].forEach((cell, index) => {
          const block = piece.blocks[index]!;
          if (piece.ownership?.[index] === 0 || piece.ground?.[index] || !registry.blocks[block]?.solid) {
            return;
          }
          const key = lift.reduce((lifted, frame) => placedCell(frame, lifted), cell).join(',');
          const known = weakest.get(key);
          if (known === undefined || spanOf(block) < spanOf(known)) {
            weakest.set(key, block);
          }
        });
      }
    }
  };
  walk(root, [], style);
  return weakest;
};

/** An assembly compiled in one style it is placed in, with the draw the support proof stamps. */
const built = (registry: Registry, id: string, style: string | undefined): CompiledTemplate =>
  compileAssembly(registry, registry.mapAssemblies.get(id)!, {
    seed: 0,
    siteId: `support:${id}`,
    ...(style === undefined ? {} : { style }),
  });

/**
 * The solid cells of an assembly, built in one style it is placed in and set whole on natural ground, that the support
 * rule drops in its weakest variant. A slot's alternatives agree on which cells are solid
 * (`packages/engine/src/core/templates.ts`, `resolveSlot`) but not on how far their materials span, so each solid cell takes the least span any alternative
 * gives it. A shorter span never lets more cells hold, so when that holds every variant does; it may fail cells no one
 * draw weakens together, never pass one a draw drops. A style changes the blocks, so each style is built.
 */
const supportDrops = (registry: Registry, template: CompiledTemplate, weakest = new Map<string, number>()): Vec3[] => {
  const placement = { template, origin: [0, 0, 0] as Vec3, turn: 0 as const };
  const surface = template.groundLayer ?? 0;
  const ground = registry.blocks.findIndex(
    ({ solid, material }) => solid && !registry.blockMaterials.get(material)!.crumblesUnderLoad,
  );
  const stamped = (x: number, y: number, z: number) => placedBlockAt(placement, [x, y, z]);
  const natural = (x: number, y: number, z: number) => stamped(x, y, z) === undefined && y <= surface;
  const support = createSupport(registry, {
    blockSize: 0.5,
    minY: -2,
    maxY: template.size[1] + 1,
    block: (x, y, z) => {
      const block = stamped(x, y, z);
      if (block === undefined) {
        return natural(x, y, z) ? ground : 0;
      }
      return registry.blocks[block]?.solid ? (weakest.get(`${x},${y},${z}`) ?? block) : block;
    },
    natural,
  });
  const [sx, sy, sz] = template.size;
  const dropped: Vec3[] = [];
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const block = stamped(x, y, z);
        if (block !== undefined && registry.blocks[block]?.solid && !support.holds([x, y, z])) {
          dropped.push([x, y, z]);
        }
      }
    }
  }
  return dropped;
};

const unsupported = (
  registry: Registry,
  id: string,
  style: string | undefined,
  template = built(registry, id, style),
): Vec3[] => supportDrops(registry, template, weakestBlocks(registry, registry.mapAssemblies.get(id)!, style));

it('drops a building whose undrawn slot alternative has the same solid cells but spans too short to hold', () => {
  const fixture = JSON.parse(
    compileJsonnetFile('packages/deadvox/test/fixtures/jsonnet/weak-joist-stores.jsonnet'),
  ) as ContentFile;
  const registry = overlayContent(baseRegistry(), [{ source: 'weak-joist-stores', data: fixture }]);
  const { id } = fixture.mapAssemblies![0]!;
  const drawn: KitRef[] = [];
  compileAssembly(registry, registry.mapAssemblies.get(id)!, {
    seed: 0,
    siteId: `support:${id}`,
    onDraw: (path, ref) => (path.endsWith('/shell') ? drawn.push(ref) : undefined),
  });
  expect(
    drawn.map(({ style }) => style),
    'the draw builds the shell that holds',
  ).toEqual([undefined]);
  expect(unsupported(registry, id, undefined)).not.toEqual([]);
});

interface BriefedBuild {
  readonly registry: Registry;
  readonly id: string;
  readonly style: string | undefined;
}

/**
 * Each briefed building the selections load, once per style it is placed in, with the first registry that places it
 * there; a key in `known` was checked already.
 */
const briefedBuilds = (
  selections: readonly (readonly string[])[],
  known: ReadonlySet<string> = new Set(),
): Map<string, BriefedBuild> => {
  const builds = new Map<string, BriefedBuild>();
  for (const ids of selections) {
    const { registry } = withReusedBuilds(() => selectBundledMods(productModIntake, ids)).content;
    for (const assembly of [...registry.mapAssemblies.values()].filter(({ brief }) => brief !== undefined)) {
      // An opt-in pack may place a default building in a style of its own, so each style is checked once.
      for (const style of rootStyles(registry, assembly)) {
        const key = style === undefined ? assembly.id : `${assembly.id} in style ${style}`;
        if (!(builds.has(key) || known.has(key))) {
          builds.set(key, { registry, id: assembly.id, style });
        }
      }
    }
  }
  return builds;
};

/**
 * How many solid cells drop, or undefined for a style the building cannot be built in, which validate's styles rule
 * reports. Only the compile is excused; an error in the support proof itself is the test's to report.
 */
const droppedCells = (registry: Registry, id: string, style: string | undefined): number | undefined => {
  let template: CompiledTemplate;
  try {
    template = built(registry, id, style);
  } catch {
    return undefined;
  }
  return unsupported(registry, id, style, template).length;
};

const ADMISSION_CANDIDATES = [
  'forest_shack',
  'hunting_hut',
  'small_campsite',
  'field_well',
  'wayside_wreck',
  'small_wood_lot',
  'small_army_tent',
  'chain_link_fence_panel',
  'chain_link_fence_corner',
  'wood_fence_panel',
  'wood_fence_corner',
  'farm_gravel_patch',
  'concrete_wall_panel',
  'concrete_wall_corner',
  'concrete_wall_doorway',
  'military_vehicle_park',
  'military_guard_tower',
  'campus_specimen_pens',
  'campus_holding_pen',
  'farm_fence_pen',
  'estate_fence_stock',
  'shed',
  'small_house',
  'bungalow',
  'corner_store',
  'gas_station',
  'hardware_store',
  'garage',
  'workshop_hall',
  'workshop_office',
  'workshop_parts_store',
  'workshop_yard',
] as const;

/** The legacy templates restrict themselves to cities; the workshop templates have no such restriction. */
const cityOnlyCandidates = new Set([
  'shed',
  'small_house',
  'bungalow',
  'corner_store',
  'gas_station',
  'hardware_store',
  'garage',
]);

const admissionEvidence = (): {
  declared: ReadonlySet<string>;
  rural: ReadonlyMap<string, boolean>;
  failing: ReadonlySet<string>;
  unexpectedDrops: Record<string, Vec3[]>;
} => {
  const { registry } = withReusedBuilds(() => selectBundledMods(productModIntake, [])).content;
  const declared = new Set<string>();
  const rural = new Map<string, boolean>();
  const failing = new Set<string>();
  const unexpectedDrops: Record<string, Vec3[]> = {};
  for (const id of ADMISSION_CANDIDATES) {
    const template = registry.templates.get(id);
    if (template === undefined) {
      continue;
    }
    declared.add(id);
    rural.set(id, template.eligibility?.settlementKinds.includes('rural') ?? true);
    const dropped = supportDrops(registry, compileTemplate(registry, template));
    if (dropped.length > 0) {
      failing.add(id);
      if (!KNOWN_UNSUPPORTED.has(id)) {
        unexpectedDrops[id] = dropped;
      }
    }
  }
  return { declared, rural, failing, unexpectedDrops };
};

/**
 * Every building a Holdout ask or a compound's child can place, with the style it is placed in: its own, or a row of a
 * pool it draws from.
 */
const holdoutPlaced = (): { registry: Registry; placed: { id: string; style: string | undefined }[] } => {
  const { registry } = withReusedBuilds(() => selectBundledMods(productModIntake, [])).content;
  const holdout = registry.scenarios.get('holdout');
  if (holdout?.kind !== 'composedSite') {
    throw new Error('Holdout is a composed site');
  }
  const pools = (ids: readonly string[]) =>
    ids.flatMap((id) => registry.mapPools.get(id)!.choices.map(({ ref }) => ({ id: ref.id, style: ref.style })));
  const placed = holdout.asks.flatMap((ask) => {
    if (ask.kind === 'roads') {
      return [];
    }
    if (ask.kind === 'fill') {
      return pools([...ask.mix.map(({ pool }) => pool), ask.rest.pool]);
    }
    return (ask.kind === 'compound' ? ask.children : [ask]).flatMap(({ template, pool, style }) =>
      template === undefined ? pools([pool!]) : [{ id: template, style }],
    );
  });
  return { registry, placed };
};

/** Every literal template a Holdout ask can place. */
const holdoutLiterals = (): string[] => {
  const { registry, placed } = holdoutPlaced();
  return placed.map(({ id }) => id).filter((id) => registry.templates.has(id));
};

it('reports support and rural eligibility for every Holdout admission candidate', () => {
  const admission = admissionEvidence();
  const candidates: readonly string[] = ADMISSION_CANDIDATES;
  const placed = holdoutLiterals();
  expect(placed.length, 'Holdout places some literal template').toBeGreaterThan(0);
  expect(
    placed.filter((id) => !candidates.includes(id)),
    'literal templates Holdout places without admission evidence',
  ).toEqual([]);
  for (const id of ADMISSION_CANDIDATES) {
    expect(admission.declared.has(id), `admission candidate ${id} is declared`).toBe(true);
    expect(admission.rural.get(id), `${id} eligibility`).toBe(!cityOnlyCandidates.has(id));
  }
  expect(admission.unexpectedDrops, 'unsupported cells by admission template').toEqual({});
});

// A building Holdout composes for itself, such as the home compound, answers no brief, so no briefed proof covers it.
it('holds every unbriefed assembly Holdout places, intact on natural ground, under the support rule', () => {
  const { registry, placed } = holdoutPlaced();
  const unbriefed = placed.filter(({ id }) => {
    const assembly = registry.mapAssemblies.get(id);
    return assembly !== undefined && assembly.brief === undefined;
  });
  expect(unbriefed.length, 'Holdout places some unbriefed assembly').toBeGreaterThan(0);
  const dropped = Object.fromEntries(
    unbriefed.map(({ id, style }) => [
      style === undefined ? id : `${id} in style ${style}`,
      unsupported(registry, id, style),
    ]),
  );
  expect(
    Object.fromEntries(Object.entries(dropped).filter(([, cells]) => cells.length > 0)),
    'unsupported cells by unbriefed Holdout assembly',
  ).toEqual({});
});

/** The support proof of each build: drops of a build not known to fail, and which known ones still fail. */
const supportReport = (builds: ReadonlyMap<string, BriefedBuild>) => {
  const unskipped: string[] = [];
  const failing: Record<string, number> = {};
  const stillFailing = new Set<string>();
  const errors: Record<string, string> = {};
  for (const [key, { registry, id, style }] of builds) {
    let dropped: number | undefined;
    try {
      dropped = droppedCells(registry, id, style);
    } catch (error) {
      errors[key] = error instanceof Error ? error.message : String(error);
      continue;
    }
    if (dropped === undefined) {
      continue;
    }
    if (!KNOWN_UNSUPPORTED.has(id)) {
      unskipped.push(key);
      if (dropped > 0) {
        failing[key] = dropped;
      }
    } else if (dropped > 0) {
      stillFailing.add(id);
    }
  }
  return { unskipped, failing, stillFailing, errors };
};

const defaultBuilds = () => briefedBuilds([[]]);

it('holds every building that answers a brief in the default content, intact on natural ground, under the support rule', () => {
  const builds = defaultBuilds();
  const { unskipped, failing, stillFailing, errors } = supportReport(builds);
  expect(errors, 'support proofs that threw, by building and style').toEqual({});
  expect(unskipped.length, 'some building that is not skipped is checked').toBeGreaterThan(0);
  expect(failing).toEqual({});
  const admission = admissionEvidence();
  const declared = new Set([...[...builds.values()].map(({ id }) => id), ...admission.declared]);
  const stillFails = new Set([...stillFailing, ...admission.failing]);
  expect(
    [...KNOWN_UNSUPPORTED].filter((id) => !(declared.has(id) && stillFails.has(id))),
    'known unsupported buildings that are undeclared or hold; drop them from KNOWN_UNSUPPORTED',
  ).toEqual([]);
});

// Each opt-in pack costs a content build of its own, so the sweep over every pack and style runs on demand.
sweepGroup('building support across opt-in packs', () => {
  it('holds every building an opt-in pack adds or restyles, intact on natural ground, under the support rule', () => {
    const added = briefedBuilds(optInSelections(), new Set(defaultBuilds().keys()));
    expect(added.size, 'some opt-in pack adds or restyles a briefed building').toBeGreaterThan(0);
    const { unskipped, failing, errors } = supportReport(added);
    expect(errors, 'support proofs that threw, by building and style').toEqual({});
    expect(unskipped.length, 'some added build that is not skipped is checked').toBeGreaterThan(0);
    expect(failing).toEqual({});
  });
});
