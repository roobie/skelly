// Game content is data: JSON files with sections of definitions (schema.ts). Files
// are applied in order, so a mod loaded after the base pack can add new ids or
// override existing ones. Each file's shape is checked on its own; references
// between definitions are checked once every file is merged. A file with any issue
// is skipped whole, so one broken mod can't leave half-applied content behind.

import { type BaseIssue, safeParse } from 'valibot';
import { actionMenuIssues } from './actionMenuContent.ts';
import { checkActorOutfits } from './actorOutfits.ts';
import { actorWearFrame } from './actorWearFit.ts';
import { aftermathIssues } from './aftermathOdds.ts';
import { authoredLayoutIssues } from './authoredLayout.ts';
import { boardingFits, restingGunhouse } from './blockEntities.ts';
import { isFullCube } from './blockShape.ts';
import { buildingBriefIssues } from './buildingBriefs.ts';
import type { BundleAdmission } from './bundleAdmission.ts';
import { capabilityIssues, claimed } from './capabilities.ts';
import { cityBenchmarkIssues, excludedPoolChoiceIssues, scenarioFitIssues, scenarioPlanIssues } from './cityPlan.ts';
import { resolveSpawnTime, type SpawnTimeWindow } from './clock.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { composedSiteIssues } from './composeLayout.ts';
import { CONSUMABLE_SLOT, chargerCells } from './consumable.ts';
import { profileSurfaces } from './coverMix.ts';
import { checkDamageKinds } from './damageContent.ts';
import { maxAttainableToolLevels, maxRecoveryOutputs } from './disassembly.ts';
import { checkDropSounds } from './dropSounds.ts';
import { hordeMemberIssues } from './eventRules.ts';
import { isBoltAction } from './firearmAction.ts';
import { foodRateParts, isPerishableDef } from './food.ts';
import { BLOCK_FOOTSTEP_FAMILY, footstepEventForBlock } from './footsteps.ts';
import { liftableFurniture } from './furnitureMove.ts';
import { FUSED_MASS_FIGURE_SEED, fusedMassCollisionEnvelope } from './fusedMassFigure.ts';
import { guidanceIssues } from './guidance.ts';
import { burnGameMilliseconds, fitsFirebox } from './heat.ts';
import { admitsType, holderRefusal } from './holders.ts';
import {
  housingBlueprint,
  housingContentIssues,
  type SeededHousingPartSummary,
  seededHousingPartSummary,
} from './housing.ts';
import { visibleGridName } from './inventoryGridName.ts';
import {
  footprintScaleIssue,
  PILE_GRID,
  pileFitIssue,
  pocketScaleIssue,
  rigidPocketScaleIssue,
  rolledFitIssue,
} from './inventoryScale.ts';
import { itemPresentationIssues } from './itemPresentation.ts';
import {
  addIndexedFactoryCreatedItems,
  buoyancyClassOf,
  createFittedItemIndex,
  type FittedItemIndex,
  indexedComesWithComponentFitted,
  indexedDefaultFittedEntries,
  indexedFittedDistinctCount,
  indexedItemFittedSignature,
  indexedModelComponentFitted,
  itemStackLimit,
  MAX_DEFAULT_FITTED_NODES,
  prewarmFittedItemSignatures,
} from './items.ts';
import { crawlsAfterLegLoss } from './legLoss.ts';
import { vesselAccepts } from './liquids.ts';
import { lootTypeIssue, militaryLootItems } from './loot.ts';
import { isMachine, isMachineStation } from './machineWork.ts';
import {
  attachmentSlotsReason,
  isForbiddenAttachmentSlotId,
  isUnsafeItemSlotKey,
  itemHasFittedSlots,
  magazineWellCalibre,
  RESERVED_ITEM_SLOTS,
} from './magazine.ts';
import { mapKitFitIssues, mapKitIssues } from './mapKit.ts';
import {
  type MaterialOperation,
  type MaterialOperationContributor,
  materialCycle,
  type SharedOperationAttribution,
  type SharedOperationDistributor,
  type SharedOperationWeight,
} from './materialCycles.ts';
import { modelBodyMassKg } from './modelMass.ts';
import { parkedVehicleIssues } from './parkedVehicles.ts';
import { fitsOnePile } from './pileBound.ts';
import { templateStockIssues } from './placementLoot.ts';
import { POWER_UNITS, type PowerDeviceDef } from './powerContent.ts';
import { powerInstrumentIssues } from './powerInstruments.ts';
import { chamberTakes, chargeOfRecipe, inertMaterial, processDurationMs } from './processRules.ts';
import { RegistryReadMemo } from './registryReads.ts';
import { reversibleFamilyIssues } from './reversibleFamilies.ts';
import { blockTransitions, rubbleBlockIds } from './rubble.ts';
import { scenarioSources } from './scenarioComposition.ts';
import {
  type ActorBody,
  ActorBodySchema,
  type ActorClips,
  ActorClipsSchema,
  actorClipIssues,
  actorFigureKey,
  actorFigureKeyParts,
  actorFigureOwner,
} from './schema/actors.ts';
import { RECIPE_COMBINATION_CAP } from './schema/recipes.ts';
import { START_ROW_LISTS, type StartRow, type StartRowList, startRowKey } from './schema/starts.ts';

import {
  type ActorDef,
  type ActorFigureDef,
  ARM_SEGMENTS,
  type ArmSegment,
  type BlockDef,
  CONTENT_SECTION_KEYS,
  type ContentFile,
  ContentFileSchema,
  type ContentPatch,
  type ContentSection,
  type DayCycleDef,
  FIGURE_LIMB_JOINTS,
  FIGURE_LIMBS,
  type FigureDef,
  type FigureLimb,
  type FurnitureDef,
  figurePartModels,
  type HandsModelDef,
  HELD_DISPLAY_KIND,
  type ItemDef,
  LEG_SEGMENTS,
  type LootEntry,
  type ModelDef,
  PATTERN_SETTINGS,
  type PartBlueprintDef,
  type RecipeCategoryDef,
  type RecipeDef,
  type RecoveryWork,
  type ScenarioDef,
  type SiteLayoutDef,
  type TemplateDef,
} from './schema.ts';
import { rivalDefaultStarts, startRowIssues } from './startIssues.ts';
import { stowageSlot } from './stowage.ts';
import { ownershipShapeIssues } from './templateOwnership.ts';
import {
  templateDoorIssues,
  templateFrontOpening,
  templateGroundLootIssues,
  templateSpatialIssues,
  templateSpawnClearanceIssues,
  templateSpillIssues,
} from './templateSpatial.ts';
import { cellsOf, compileTemplate, findPieces, pieceSize, templateLockIds, templateResolves } from './templates.ts';
import { paletteVehicleIssues } from './templateVehicles.ts';
import { vehicleContentIssues } from './vehicleBlueprint.ts';
import { checkWearSlots } from './wearSlotContent.ts';
import { MESH_REACH } from './world.ts';
import { validateWornState, wornSlotOf } from './wornState.ts';

const appendAll = <T>(target: T[], items: readonly T[]): void => {
  for (const item of items) {
    target.push(item);
  }
};

export type {
  ActorDef,
  DamageKindDef,
  FigureDef,
  FurnitureDef,
  ItemDef,
  LootEntry,
  MeleeClassDef,
  ModelDef,
  RecipeDef,
  SoundDef,
  TemplateDef,
} from './schema.ts';
/** A parsed JSON file and where it came from (for error messages). */
export interface ContentSource {
  source: string;
  data: unknown;
}

export interface ContentIssue {
  source: string;
  path: string;
  message: string;
}

type RegistryMaps = {
  [S in Exclude<ContentSection, 'blocks'>]: Map<string, NonNullable<ContentFile[S]>[number]>;
};

export interface Registry extends RegistryMaps {
  /** Index is the runtime block id stored in chunks. Index 0 is always air. */
  blocks: BlockDef[];
  blockIds: Map<string, number>;
  /** Where each model was defined; its file is a path within that content file's pack. */
  modelOrigins: Map<string, { source: string; path: string }>;
  /** Where each sound event was defined; variant paths are relative to this content file's pack. */
  soundOrigins: Map<string, { source: string; path: string }>;
  /** Every cursor row with its content file, in stack order, so an unloadable winner can fall back to an earlier row. */
  cursorStack: { cursor: NonNullable<ContentFile['cursors']>[number]; source: string }[];
  dayCycle: DayCycleDef | undefined;
  contentOrigins: Map<string, { source: string; path: string }>;
}

const AIR: BlockDef = { id: 'air', material: 'air', name: 'Air', color: '#000000', solid: false };

import { abilityIssues } from './abilities.ts';
import { FIGURE_VARIANTS, figureVariantOf } from './actorModels.ts';
import { bodySkeleton } from './bones.ts';
import { remnantCuts, severableParts } from './boneTree.ts';
import { castRuleIssues } from './castRules.ts';
import { BLEND_CLASS_LIMIT, blendClasses } from './softEdge.ts';

const SECTIONS = CONTENT_SECTION_KEYS;
// Bound the combinatorial expansion of recipe alternatives (`RECIPE_COMBINATION_CAP`, defined in `schema/recipes.ts`).

// ---- shape (one file) ----

type Issue = BaseIssue<unknown>;

/** "items[0].light.beam", with palette characters in brackets: `palette["#"]`. */
const formatPath = (issue: Issue): string => {
  const keys = (issue.path ?? []).map((item) => item.key as string | number);
  return keys
    .map((key, i) => {
      if (typeof key === 'number') {
        return `[${key}]`;
      }
      if (keys[i - 1] === 'palette') {
        return `["${key}"]`;
      }
      return i === 0 ? key : `.${key}`;
    })
    .join('');
};

/** A union reports its own "wrong type"; the issues from the branch that nearly matched say more. */
const flatten = (issue: Issue): Issue[] => {
  const depth = issue.path?.length ?? 0;
  const deeper = (issue.issues ?? []).filter((sub) => (sub.path?.length ?? 0) > depth);
  return issue.type === 'union' && deeper.length > 0 ? deeper.flatMap(flatten) : [issue];
};

const messageOf = (issue: Issue): string => {
  if (issue.type === 'strict_object') {
    const key = issue.path?.at(-1)?.key;
    return issue.input === undefined ? 'missing' : `unknown field "${String(key)}"`;
  }
  return issue.message;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks inside one template: layer sizes, and that every character is in the palette. */
const templateIssues = (
  template: Pick<TemplateDef, 'size' | 'layers' | 'ownership'> & { palette: Readonly<Record<string, unknown>> },
  path: string,
): [string, string][] => {
  const [sx, , sz] = template.size;
  const out: [string, string][] = ownershipShapeIssues(template).map(([at, message]) => [`${path}${at}`, message]);
  if (template.layers.length !== template.size[1]) {
    out.push([`${path}.layers`, `has ${template.layers.length} layers; size[1] is ${template.size[1]}`]);
  }
  template.layers.forEach((layer, y) => {
    if (layer.length !== sz) {
      out.push([`${path}.layers[${y}]`, `has ${layer.length} rows; size[2] is ${sz}`]);
    }
    layer.forEach((row, z) => {
      const cells = [...row];
      if (cells.length !== sx) {
        out.push([`${path}.layers[${y}][${z}]`, `has ${cells.length} cells; size[0] is ${sx}`]);
      }
      for (const c of new Set(cells)) {
        if (!(c in template.palette)) {
          out.push([`${path}.layers[${y}][${z}]`, `"${c}" is not in the palette`]);
        }
      }
    });
  });
  return out;
};

/** Checks that need only the file itself, not the rest of the registry. */
const fileIssues = (file: ContentFile): [string, string][] => {
  const out: [string, string][] = [];
  for (const section of SECTIONS) {
    const seen = new Set<string>();
    (file[section] ?? []).forEach((def, i) => {
      if (seen.has(def.id)) {
        out.push([`${section}[${i}].id`, `duplicate id "${def.id}" in this file`]);
      }
      seen.add(def.id);
    });
  }
  (file.blocks ?? []).forEach((block, i) => {
    if (block.id === AIR.id) {
      out.push([`blocks[${i}].id`, '"air" is built in']);
    }
  });
  (file.ui ?? []).forEach((tuning, i) => {
    appendAll(out, actionMenuIssues(tuning.actionMenu, `ui[${i}].actionMenu`));
  });
  (file.templates ?? []).forEach((template, i) => {
    appendAll(out, templateIssues(template, `templates[${i}]`));
  });
  (file.mapPieces ?? []).forEach((piece, i) => {
    appendAll(out, templateIssues(piece, `mapPieces[${i}]`));
  });
  (file.recipes ?? []).forEach((recipe, i) => {
    const combinations = recipe.components.reduce((count, group) => count * BigInt(group.length), 1n);
    if (combinations > RECIPE_COMBINATION_CAP) {
      out.push([
        `recipes[${i}].components`,
        `${combinations} component combinations exceeds maximum ${RECIPE_COMBINATION_CAP}`,
      ]);
    }
  });
  return out;
};

/** Valibot's issues as content issues, with readable paths. */
export const schemaIssues = (source: string, issues: readonly Issue[]): ContentIssue[] =>
  issues.flatMap(flatten).map((issue) => ({ source, path: formatPath(issue), message: messageOf(issue) }));

interface ParsedFile {
  readonly file?: ContentFile;
  readonly issues: readonly ContentIssue[];
}

/**
 * The documents a run has parsed, for one that builds a registry for each of several selections over the same ones.
 * A shared file's rows are then the same objects in every registry, so it is parsed once and `RegistryReadMemo`
 * compares its rows by identity. The rows are frozen, because a write to one would reach every other selection.
 */
export type ParsedFiles = WeakMap<object, ParsedFile & { readonly source: string }>;
export const parsedFiles = (): ParsedFiles => new WeakMap();

const deepFreeze = (value: unknown): void => {
  if (typeof value === 'object' && value !== null && !ArrayBuffer.isView(value) && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
};

const sharedParse = (content: ContentSource, parsed: ParsedFiles | undefined): ParsedFile => {
  const { source, data } = content;
  if (!(parsed && isObject(data))) {
    return parseContent(content);
  }
  const known = parsed.get(data);
  if (known?.source === source) {
    return known;
  }
  const fresh = parseContent(content);
  deepFreeze(fresh.file);
  parsed.set(data, { ...fresh, source });
  return fresh;
};

/** Parses one authored content file into its runtime representation. */
const parseContent = ({ source, data }: ContentSource): ParsedFile => {
  if (!isObject(data)) {
    return { issues: [{ source, path: '', message: `expected an object with any of: ${SECTIONS.join(', ')}` }] };
  }
  const result = safeParse(ContentFileSchema, data);
  if (!result.success) {
    return { issues: schemaIssues(source, result.issues) };
  }
  const issues = fileIssues(result.output).map(([path, message]) => ({ source, path, message }));
  return { file: result.output, issues };
};

/** Checks one content file on its own. An empty list means the file is usable. */
export const validateContent = (source: ContentSource): ContentIssue[] => [...parseContent(source).issues];

// ---- merging ----

/** The day cycle content; a spawn window's named times and the default start need it. */
export const requireDayCycle = (registry: Registry): DayCycleDef => {
  if (registry.dayCycle === undefined) {
    throw new Error('content defines no day cycle');
  }
  return registry.dayCycle;
};

/** Where the definition that won came from, for issues found after merging. */
interface Origin {
  source: string;
  path: string;
}

const emptyRegistry = (): Registry => ({
  // Object.fromEntries loses key-specific types; every ordinary section receives its native map.
  ...(Object.fromEntries(
    SECTIONS.filter((section) => section !== 'blocks').map((section) => [section, new Map()]),
  ) as RegistryMaps),
  blocks: [AIR],
  blockIds: new Map([[AIR.id, 0]]),
  modelOrigins: new Map(),
  soundOrigins: new Map(),
  cursorStack: [],
  dayCycle: undefined,
  contentOrigins: new Map(),
});

/** An element of a keyed list on an entry, which has an origin of its own. */
interface ElementAddress {
  list: string;
  element: string;
}

/** Where an element's own origin is kept beside its entry's, such as `loot:<table>.entries[<row>]`. */
export const elementOriginKey = (section: ContentSection, id: string, { list, element }: ElementAddress): string =>
  `${section}:${id}.${list}[${element}]`;

/** Notes where each of a table's rows was written, given the list that holds them. */
const noteRows = (origins: Map<string, Origin>, table: string, rows: readonly LootEntry[], list: Origin): void => {
  for (const [i, { id }] of rows.entries()) {
    origins.set(elementOriginKey('loot', table, { list: 'entries', element: id }), {
      source: list.source,
      path: `${list.path}[${i}]`,
    });
  }
};

type StartRows = { readonly [L in StartRowList]?: readonly StartRow<L>[] | undefined };

/** Notes where each start row was written, given the entry or patch payload that holds its lists. */
const noteStartRows = (origins: Map<string, Origin>, start: string, rows: StartRows, at: Origin): void => {
  for (const list of START_ROW_LISTS) {
    for (const [i, row] of (rows[list] ?? []).entries()) {
      origins.set(elementOriginKey('starts', start, { list, element: startRowKey(list, row) }), {
        source: at.source,
        path: `${at.path}.${list}[${i}]`,
      });
    }
  }
};

const noteDefinedRows = (origins: Map<string, Origin>, source: string, file: ContentFile): void => {
  for (const [i, table] of (file.loot ?? []).entries()) {
    noteRows(origins, table.id, table.entries, { source, path: `loot[${i}].entries` });
  }
  for (const [i, start] of (file.starts ?? []).entries()) {
    noteStartRows(origins, start.id, start, { source, path: `starts[${i}]` });
  }
};

/** The nested tables rolling `from` passes through to reach `to`, ending with `to`, if it reaches it at all. */
const trailTo = (registry: Registry, from: string, to: string, seen = new Set<string>()): string[] | undefined => {
  if (from === to) {
    return [to];
  }
  if (seen.has(from)) {
    return undefined;
  }
  seen.add(from);
  for (const entry of registry.loot.get(from)?.entries ?? []) {
    const rest = entry.table === undefined ? undefined : trailTo(registry, entry.table, to, seen);
    if (rest) {
      return [from, ...rest];
    }
  }
  return undefined;
};

/** Adds a patch's rows to the merged table, or explains why it applies nothing. */
const applyLootPatch = (
  registry: Registry,
  patch: Extract<ContentPatch, { section: 'loot' }>,
  { source, path }: Origin,
): ContentIssue[] => {
  const table = registry.loot.get(patch.id);
  if (!table) {
    return [
      {
        source,
        path: `${path}.id`,
        message: `no loot table "${patch.id}" to patch; define it, depend on the pack that defines it, or fix the id`,
      },
    ];
  }
  const taken = new Set(table.entries.map(({ id }) => id));
  const repeated = patch.add.entries.flatMap(({ id }, i) =>
    taken.has(id)
      ? [{ source, path: `${path}.add.entries[${i}].id`, message: `loot table "${table.id}" already has row "${id}"` }]
      : [],
  );
  if (repeated.length > 0) {
    return repeated;
  }
  registry.loot.set(table.id, { ...table, entries: [...table.entries, ...patch.add.entries] });
  // Patches apply in load order, so a loop through an added row is one this row closed: blaming it keeps the
  // definitions it reaches, where the table-level loop check would drop them.
  const loops = patch.add.entries.flatMap(({ table: next }, i) => {
    const trail = next === undefined ? undefined : trailTo(registry, next, table.id);
    return trail
      ? [
          {
            source,
            path: `${path}.add.entries[${i}].table`,
            message: `nested tables loop: ${[table.id, ...trail].join(' → ')}`,
          },
        ]
      : [];
  });
  if (loops.length > 0) {
    registry.loot.set(table.id, table);
    return loops;
  }
  noteRows(registry.contentOrigins, table.id, patch.add.entries, { source, path: `${path}.add.entries` });
  return [];
};

/** Adds a patch's rows to the merged start, or explains why it applies nothing. */
const applyStartPatch = (
  registry: Registry,
  patch: Extract<ContentPatch, { section: 'starts' }>,
  { source, path }: Origin,
): ContentIssue[] => {
  const start = registry.starts.get(patch.id);
  if (!start) {
    return [
      {
        source,
        path: `${path}.id`,
        message: `no start "${patch.id}" to patch; define it, depend on the pack that defines it, or fix the id`,
      },
    ];
  }
  const repeated = START_ROW_LISTS.flatMap((list) => {
    const taken = new Set(start[list].map((row) => startRowKey(list, row)));
    return (patch.add[list] ?? []).flatMap((row, i) => {
      const key = startRowKey(list, row);
      return taken.has(key)
        ? [
            {
              source,
              path: `${path}.add.${list}[${i}]`,
              message: `start "${start.id}" already has ${list} row "${key}"`,
            },
          ]
        : [];
    });
  });
  if (repeated.length > 0) {
    return repeated;
  }
  registry.starts.set(start.id, {
    ...start,
    kit: [...start.kit, ...(patch.add.kit ?? [])],
    abilities: [...start.abilities, ...(patch.add.abilities ?? [])],
    pools: [...start.pools, ...(patch.add.pools ?? [])],
  });
  noteStartRows(registry.contentOrigins, start.id, patch.add, { source, path: `${path}.add` });
  return [];
};

/** Runs after every file's definitions merge, so a patch applies to whichever definition of its target won. */
const applyPatches = (registry: Registry, files: readonly { source: string; file: ContentFile }[]): ContentIssue[] =>
  files.flatMap(({ source, file }) =>
    (file.patches ?? []).flatMap((patch, i) => {
      const at = { source, path: `patches[${i}]` };
      return patch.section === 'loot' ? applyLootPatch(registry, patch, at) : applyStartPatch(registry, patch, at);
    }),
  );

const merge = (files: readonly { source: string; file: ContentFile }[]) => {
  const registry = emptyRegistry();
  const origins = registry.contentOrigins;
  const note = (section: ContentSection, id: string, source: string, i: number) =>
    origins.set(`${section}:${id}`, { source, path: `${section}[${i}]` });

  for (const { source, file } of files) {
    if (file.dayCycle !== undefined) {
      registry.dayCycle = file.dayCycle;
    }
    (file.blocks ?? []).forEach((block, i) => {
      const existing = registry.blockIds.get(block.id);
      if (existing === undefined) {
        registry.blockIds.set(block.id, registry.blocks.length);
        registry.blocks.push(block);
      } else {
        registry.blocks[existing] = block; // an override keeps the runtime id
      }
      note('blocks', block.id, source, i);
    });
    for (const section of SECTIONS) {
      if (section === 'blocks') {
        continue;
      }
      const map = registry[section];
      (file[section] ?? []).forEach((def, i) => {
        if (section === 'skills') {
          const skill = def as NonNullable<ContentFile['skills']>[number];
          registry.skills.set(skill.id, skill);
          note(section, skill.id, source, i);
          return;
        }
        (map as Map<string, typeof def>).set(def.id, def);
        note(section, def.id, source, i);
      });
    }
    (file.models ?? []).forEach((model, i) => {
      registry.modelOrigins.set(model.id, { source, path: `models[${i}]` });
    });
    (file.sounds ?? []).forEach((sound, i) => {
      registry.soundOrigins.set(sound.id, { source, path: `sounds[${i}]` });
    });
    for (const cursor of file.cursors ?? []) {
      registry.cursorStack.push({ cursor, source });
    }
    noteDefinedRows(origins, source, file);
  }
  return { registry, origins, issues: applyPatches(registry, files) };
};

// ---- references (after merging) ----

/** A path inside an element, blamed on whichever file wrote the element rather than on the entry's file. */
export interface ElementPath extends ElementAddress {
  path: string;
}

type Report = (section: ContentSection, id: string, path: string | ElementPath, message: string) => void;

const vesselHasState = (item: ItemDef, registry: Registry): boolean =>
  [
    item.stack,
    item.container,
    item.wearable,
    item.firearm,
    item.light,
    item.igniter,
    item.explosive,
    item.consumable,
    item.consumableSlot,
    item.model && registry.models.get(item.model)?.gun,
  ].some(Boolean);

const isSafePerishable = (registry: Registry, def: ItemDef): boolean =>
  !(def.serving && !registry.items.has(def.serving.food)) && isPerishableDef(registry, def);

const checkVessels = (item: ItemDef, registry: Registry, report: Report): void => {
  const transitions = [
    ...(item.unpack?.inPlace ? [[item.unpack.item, '.unpack.item'] as const] : []),
    ...(item.serving ? [[item.serving.empty, '.serving.empty'] as const] : []),
  ];
  for (const [type, path] of transitions) {
    const next = registry.items.get(type);
    if (
      !next ||
      vesselHasState(item, registry) ||
      vesselHasState(next, registry) ||
      item.twoHanded !== next.twoHanded ||
      item.size.some((value, index) => value !== next.size[index])
    ) {
      report('items', item.id, path, 'in-place vessels require stateless, unstacked items with matching size and grip');
    }
  }
  if (item.unpack?.inPlace) {
    const next = registry.items.get(item.unpack.item);
    if (next && isSafePerishable(registry, item) && !isSafePerishable(registry, next)) {
      report('items', item.id, '.unpack.item', 'in-place opening cannot drop perishability');
    }
  }
  if (item.serving && !registry.items.get(item.serving.food)?.food) {
    report('items', item.id, '.serving.food', 'serving must reference edible food');
  }
};

// A door keeps only its bar's item type, and lifting the bar hands back a fresh one.
const checkDoorBar = (item: ItemDef, registry: Registry, report: Report): void => {
  if (item.doorBar && (!item.twoHanded || vesselHasState(item, registry))) {
    report('items', item.id, '.doorBar', 'a door bar is a stateless, unstacked item held in both hands');
  }
};

const checkUnpacking = (item: ItemDef, registry: Registry, qualities: ReadonlySet<string>, report: Report): void => {
  checkVessels(item, registry, report);
  checkDoorBar(item, registry, report);
  if (!item.unpack) {
    return;
  }
  if (item.unpack.inPlace && item.unpack.count !== 1) {
    report('items', item.id, '.unpack.count', 'in-place opening yields one vessel');
  }
  const payload = registry.items.get(item.unpack.item);
  if (!payload) {
    report('items', item.id, '.unpack.item', `no item "${item.unpack.item}"`);
  } else if (item.unpack.count > (payload.stack ?? 1)) {
    report('items', item.id, '.unpack.count', 'payload must fit one stack');
  }
  if (item.container) {
    report('items', item.id, '.unpack', 'sealed packages are not containers');
  }
  for (const quality of Object.keys(item.unpack.qualities ?? {})) {
    if (!qualities.has(quality)) {
      report('items', item.id, `.unpack.qualities.${quality}`, `no tool quality "${quality}"`);
    }
  }
};

const checkRecoveryYields = (
  { section, id, path, yields }: { section: ContentSection; id: string; path: string; yields: RecoveryWork['yields'] },
  registry: Registry,
  qualities: ReadonlySet<string>,
  report: Report,
) => {
  yields.forEach((yieldItem, index) => {
    if (!registry.items.has(yieldItem.item)) {
      report(section, id, `${path}[${index}].item`, `no item "${yieldItem.item}"`);
    } else if (section === 'items' && yieldItem.item === id) {
      report(section, id, `${path}[${index}].item`, 'disassembly cannot yield the input item itself');
    }
    const quality = yieldItem.toolModifier?.quality;
    if (quality !== undefined && !qualities.has(quality)) {
      report(section, id, `${path}[${index}].toolModifier.quality`, `no tool quality "${quality}"`);
    }
  });
};

interface RecoveryQualitySets {
  readonly mandatory: ReadonlySet<string>;
  readonly modifier: ReadonlySet<string>;
}

const declaredQualitySets = (registry: Registry): RecoveryQualitySets => {
  const modifier = new Set([...registry.items.values()].flatMap((item) => Object.keys(item.tool?.qualities ?? {})));
  const mandatory = new Set([
    ...modifier,
    ...[...registry.furniture.values()].flatMap((furniture) => Object.keys(furniture.workstation?.qualities ?? {})),
  ]);
  return { mandatory, modifier };
};

const checkRecoveryWork = (
  {
    section,
    id,
    path,
    work,
  }: { section: 'items' | 'furniture' | 'boardings'; id: string; path: string; work: RecoveryWork },
  registry: Registry,
  qualities: RecoveryQualitySets,
  report: Report,
) => {
  for (const quality of Object.keys(work.qualities ?? {})) {
    if (!qualities.mandatory.has(quality)) {
      report(section, id, `${path}.qualities.${quality}`, `no tool quality "${quality}"`);
    }
  }
  checkRecoveryYields(
    { section, id, path: `${path}.yields`, yields: work.yields },
    registry,
    qualities.modifier,
    report,
  );
};

const checkDisassembly = (item: ItemDef, registry: Registry, qualities: RecoveryQualitySets, report: Report) => {
  if (item.disassembly) {
    checkRecoveryWork(
      { section: 'items', id: item.id, path: '.disassembly', work: item.disassembly },
      registry,
      qualities,
      report,
    );
  }
  item.salvage?.forEach((output, index) => {
    if (!registry.items.has(output.item)) {
      report('items', item.id, `.salvage[${index}].item`, `no item "${output.item}"`);
    }
  });
  if (item.salvage && item.salvageTimeGameMinutes === undefined) {
    report('items', item.id, '.salvageTimeGameMinutes', 'a salvage list needs an authored work time');
  }
  if (!item.salvage && item.salvageTimeGameMinutes !== undefined) {
    report('items', item.id, '.salvageTimeGameMinutes', 'a salvage work time needs a salvage list');
  }
  checkLiquidRecovery(item, registry, qualities.modifier, report);
};

const checkLiquidRecovery = (item: ItemDef, registry: Registry, qualities: ReadonlySet<string>, report: Report) => {
  const { disassembly } = item;
  const liquidRecipeResult = [...registry.recipes.values()].some(
    (recipe) =>
      'item' in recipe.result &&
      recipe.result.item === item.id &&
      recipe.components.some((group) => group.some((row) => 'liquid' in row)),
  );
  for (const [path, capability, recovery] of [
    ['.disassembly.liquidRecovery', disassembly, disassembly?.liquidRecovery],
    ['.salvageLiquidRecovery', item.salvage, item.salvageLiquidRecovery],
  ] as const) {
    if (liquidRecipeResult && capability && !recovery) {
      report('items', item.id, path, 'a liquid recipe result needs authored liquid recovery');
    }
    const quality = recovery?.toolModifier?.quality;
    if (quality !== undefined && !qualities.has(quality)) {
      report('items', item.id, `${path}.toolModifier.quality`, `no tool quality "${quality}"`);
    }
  }
  if (item.salvageLiquidRecovery && !item.salvage) {
    report('items', item.id, '.salvageLiquidRecovery', 'salvage liquid recovery needs a salvage capability');
  }
};

const checkBook = (item: ItemDef, registry: Registry, report: Report) => {
  if (item.book && item.category !== 'book') {
    report('items', item.id, '.book', 'book component requires the book category');
  }
  if (registry.recipes.size === 0) {
    return;
  }
  item.book?.recipes.forEach((recipe, index) => {
    if (!registry.recipes.has(recipe)) {
      report('items', item.id, `.book.recipes[${index}]`, `no recipe "${recipe}"`);
    }
  });
};

const checkItemLightModel = (item: ItemDef, registry: Registry, report: Report) => {
  if (
    item.light?.emissive !== undefined &&
    item.model !== undefined &&
    !registry.models.get(item.model)?.emissiveMaterial
  ) {
    report('items', item.id, '.model', 'an emissive light model needs an emissive material');
  }
  if (item.light?.flame && item.model !== undefined && !registry.models.get(item.model)?.anchors?.flame) {
    report('items', item.id, '.model', 'a flame light model needs a flame anchor');
  }
  if (item.light?.wornSwitch === true && !item.wearable) {
    report('items', item.id, '.light.wornSwitch', 'a worn-switch light needs a wearable component');
  }
};

/** A charge placed on a face is drawn with its model's `support` anchor on the face point. */
const checkItemFaceMount = (item: ItemDef, registry: Registry, report: Report) => {
  if (
    item.explosive?.blast.materialTargets === 'face-neighbours' &&
    (item.model === undefined || !registry.models.get(item.model)?.anchors?.support)
  ) {
    report('items', item.id, '.model', 'a face-mounted charge needs a model with a support anchor');
  }
};

const checkItemHeldDisplay = (item: ItemDef, registry: Registry, report: Report) => {
  if (item.heldDisplay === undefined) {
    return;
  }
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  if (!model?.display) {
    report('items', item.id, '.model', 'a held display needs a model with a display');
  }
  if (item.heldDisplay === HELD_DISPLAY_KIND.compass && !model?.anchors?.needle_mount) {
    report('items', item.id, '.model', 'a held compass needs a model with a needle_mount anchor');
  }
  if (item.heldDisplay === HELD_DISPLAY_KIND.compass && !model?.dial) {
    report('items', item.id, '.model', 'a held compass needs a model with a dial');
  }
};

const checkItemConsumable = (item: ItemDef, registry: Registry, report: Report) => {
  for (const [index, type] of (item.consumableSlot?.accepts ?? []).entries()) {
    if (registry.items.get(type)?.consumable === undefined) {
      report('items', item.id, `.consumableSlot.accepts[${index}]`, `"${type}" is not a consumable`);
    }
  }
  if (item.consumable && item.consumableSlot) {
    report('items', item.id, '.consumableSlot', 'a consumable cannot draw on a consumable of its own');
  }
  if (
    item.consumable?.rechargeable &&
    !Number.isSafeInteger(item.consumable.capacity * item.consumable.rechargeable.microjoulesPerCharge)
  ) {
    report('items', item.id, '.consumable', 'rechargeable capacity must be a safe integer number of microjoules');
  }
};

const checkItemFuel = (item: ItemDef, report: Report) => {
  if (!item.fuel) {
    return;
  }
  const burn = burnGameMilliseconds(item.fuel.burnTimeGameMinutes);
  if (burn === 0 || !Number.isSafeInteger(burn * itemStackLimit(item))) {
    report('items', item.id, '.fuel.burnTimeGameMinutes', 'must be a safe whole number of game milliseconds');
  }
};

/** Its firebox exists, and something it takes fits in it. */
const checkFurnitureHeat = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const source = furniture.heatSource;
  if (!source) {
    return;
  }
  if (furniture.door) {
    report('furniture', furniture.id, '.heatSource', 'a door is not a heat source');
  }
  if (!furniture.container?.pockets[source.pocket]?.grid) {
    report('furniture', furniture.id, '.heatSource.pocket', 'must name a grid pocket of this furniture');
    return;
  }
  if (![...registry.items.values()].some((item) => fitsFirebox(registry, furniture, item))) {
    report('furniture', furniture.id, '.heatSource.fuels', 'no fuel of these kinds fits the firebox');
  }
};

const checkItemLight = (item: ItemDef, hasIgniter: boolean, registry: Registry, report: Report) => {
  const { light, igniter } = item;
  if (igniter && igniter.perIgnition > igniter.capacity) {
    report('items', item.id, '.igniter.perIgnition', 'must not exceed fuel capacity');
  }
  if (light && item.consumableSlot && light.burnTimeGameHours !== undefined) {
    report(
      'items',
      item.id,
      '.light.burnTimeGameHours',
      'lights that draw on a consumable cannot also have a burn time',
    );
  }
  if (light?.fuelPerGameHour !== undefined && !igniter) {
    report('items', item.id, '.light.fuelPerGameHour', 'self-fuelled lights need an igniter');
  }
  if (light?.fuelPerGameHour !== undefined && item.consumableSlot) {
    report('items', item.id, '.light.fuelPerGameHour', 'lights that draw on a consumable cannot also fuel themselves');
  }
  if (light?.fuelPerGameHour !== undefined && light.burnTimeGameHours !== undefined) {
    report('items', item.id, '.light.fuelPerGameHour', 'self-fuelled lights cannot also have a burn time');
  }
  checkLiquidFuel(item, registry, report);
  if (
    light?.burning &&
    light.burnTimeGameHours === undefined &&
    light.fuelPerGameHour === undefined &&
    !light.liquidFuel
  ) {
    report('items', item.id, '.light.burning', 'burning rules need a burn time or a fuel rate');
  }
  if (light?.burning?.ignition === 'firestarter' && !hasIgniter) {
    report('items', item.id, '.light.burning.ignition', 'needs at least one item with an igniter component');
  }
};

const checkLiquidFuel = (item: ItemDef, registry: Registry, report: Report): void => {
  const { light } = item;
  if (!light?.liquidFuel) {
    return;
  }
  if (
    !item.vessel ||
    item.consumableSlot ||
    item.igniter ||
    light.burnTimeGameHours !== undefined ||
    light.fuelPerGameHour !== undefined
  ) {
    report('items', item.id, '.light.liquidFuel', 'liquid fuel requires a vessel and no other light fuel mechanism');
  }
  for (const liquid of light.liquidFuel.accepts) {
    if (!(registry.liquids.has(liquid) && item.vessel && vesselAccepts(item.vessel, liquid))) {
      report('items', item.id, '.light.liquidFuel.accepts', 'fuel must be registered and accepted by the vessel');
    }
  }
};

/** Whether a firearm's exported mounts accept any attachment whose model is a suppressor. */
const acceptsSuppressor = (model: ModelDef | undefined, suppressors: ReadonlySet<string>): boolean =>
  Object.values(model?.gun?.compatibility ?? {}).some((ids) => ids.some((id) => suppressors.has(id)));

const suppressorAttachmentIds = (registry: Registry): Set<string> => {
  const suppressors = new Set<string>();
  for (const candidate of registry.items.values()) {
    const candidateModel = candidate.model === undefined ? undefined : registry.models.get(candidate.model);
    if (candidateModel?.gun?.attachment?.kind === 'suppressor') {
      suppressors.add(candidateModel.gun.attachment.id);
    }
  }
  return suppressors;
};

/** Authored shot selections must resolve, and a gun that can mount a suppressor must author the quiet event. */
const checkFirearmSounds = (
  item: ItemDef,
  model: ModelDef | undefined,
  registry: Registry,
  args: { readonly suppressors: ReadonlySet<string>; readonly report: Report },
): void => {
  const { suppressors, report } = args;
  const firearm = item.firearm!;
  for (const field of ['shotSound', 'shotBodySound', 'dryFireSound', 'boltOpenSound', 'boltCloseSound'] as const) {
    const sound = firearm[field];
    if (sound !== undefined && !registry.sounds.has(sound)) {
      report('items', item.id, `.firearm.${field}`, `no sound event "${sound}"`);
    }
    if (field.startsWith('bolt') && (sound !== undefined) !== (firearm.bolt === true)) {
      report(
        'items',
        item.id,
        `.firearm.${field}`,
        'a bolt gun needs each bolt stroke sound, and only a bolt gun has one',
      );
    }
  }
  if (firearm.suppressedShotSound !== undefined) {
    if (!registry.sounds.has(firearm.suppressedShotSound)) {
      report('items', item.id, '.firearm.suppressedShotSound', `no sound event "${firearm.suppressedShotSound}"`);
    }
  } else if (acceptsSuppressor(model, suppressors)) {
    report(
      'items',
      item.id,
      '.firearm.suppressedShotSound',
      'a suppressor-mountable firearm needs a suppressed shot sound',
    );
  }
};

const checkMeleeModel = (item: ItemDef, registry: Registry, report: Report): void => {
  const model = item.weapon?.melee && item.model !== undefined ? registry.models.get(item.model) : undefined;
  if (model && model.hold === undefined) {
    report('items', item.id, '.model', `melee model "${model.id}" has no hold pose`);
  }
};

const checkMeleeSounds = (item: ItemDef, registry: Registry, report: Report): void => {
  const melee = item.weapon?.melee;
  for (const field of ['swingSound', 'hitSound', 'hitLayerSound'] as const) {
    const sound = melee?.[field];
    if (sound !== undefined && !registry.sounds.has(sound)) {
      report('items', item.id, `.weapon.melee.${field}`, `no sound event "${sound}"`);
    }
  }
};

const checkFirearmHandling = (
  item: ItemDef,
  firearm: NonNullable<ItemDef['firearm']>,
  registry: Registry,
  report: Report,
): void => {
  const model = item.model ? registry.models.get(item.model) : undefined;
  if (Boolean(model?.gun?.revolver) !== Boolean(firearm.revolver)) {
    report('items', item.id, '.firearm.revolver', 'revolver model and handling tuning must be present together');
  }
  if ((firearm.pump || firearm.bolt) && firearm.roundLoadSimSeconds === undefined) {
    report('items', item.id, '.firearm.roundLoadSimSeconds', 'an integral-magazine firearm needs a round load time');
  }
  if (
    firearm.bolt &&
    (firearm.pump ||
      !model?.gun?.internalMagazine ||
      !model.anchors?.loading_port ||
      !(model.gun.action && isBoltAction(model.gun.action)))
  ) {
    report('items', item.id, '.firearm.bolt', 'a bolt firearm needs a turning action and integral loading port');
  }
  if (magazineWellCalibre(registry, item.id) !== undefined && firearm.handling.magazine === undefined) {
    report('items', item.id, '.firearm.handling.magazine', 'a magazine-fed firearm needs magazine handling times');
  }
};

const hasDrawnCollision = (model: ModelDef): boolean => {
  const parts = Object.values(model.parts ?? {});
  return (
    Boolean(model.collision?.length) || (parts.length > 0 && parts.every((part) => Boolean(part.collision?.length)))
  );
};

const MAX_DEFAULT_ATTACHMENT_REPORTS = 16;

const checkDefaultAttachmentsFit = (
  args: {
    readonly item: ItemDef;
    readonly model: ModelDef;
    readonly modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>;
  },
  registry: Registry,
  report: Report,
): void => {
  const { item, model, modelAttachments } = args;
  const info = modelAttachments.get(model.id);
  if (!info) {
    return;
  }
  const missingLimit = Math.min(info.missingAttachmentIds.length, MAX_DEFAULT_ATTACHMENT_REPORTS);
  for (let index = 0; index < missingLimit; index += 1) {
    report(
      'items',
      item.id,
      '.model',
      `no item model registered for attachment "${info.missingAttachmentIds[index]!}"`,
    );
  }
  if (info.missingAttachmentIds.length > MAX_DEFAULT_ATTACHMENT_REPORTS) {
    report(
      'items',
      item.id,
      '.model',
      `${info.missingAttachmentIds.length - MAX_DEFAULT_ATTACHMENT_REPORTS} additional default attachments have no registered item model`,
    );
  }
  if (!info.hasResolved) {
    return;
  }
  if (!itemHasFittedSlots(registry, item.id)) {
    report('items', item.id, '.model', 'This item has no fitted-item slots');
    return;
  }
  if (info.attachmentReason) {
    report('items', item.id, '.model', info.attachmentReason);
  }
};

const checkItemFirearm = (
  item: ItemDef,
  registry: Registry,
  args: {
    readonly modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>;
    readonly suppressors: ReadonlySet<string>;
    readonly report: Report;
  },
): void => {
  const { modelAttachments, suppressors, report } = args;
  if (item.firearm?.pump && item.firearm.dispersionRadians !== 0) {
    report('items', item.id, '.firearm.dispersionRadians', 'pump pellet spread owns its cone');
  }
  // The fitted magazine is drawn at this slot, so a magazine-fed gun's model shows whether one is fitted.
  if (magazineWellCalibre(registry, item.id) !== undefined && !registry.models.get(item.model!)?.gun?.slots?.magazine) {
    report('items', item.id, '.model', 'a magazine-fed firearm needs a model with a magazine slot');
  }
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  if (item.firearm && model?.grip && model.anchors?.muzzle && !hasDrawnCollision(model)) {
    report('items', item.id, '.model', 'a firearm needs drawn collision for every body part to guard lean');
  }
  if ((model?.gun?.attachment || model?.gun?.rounds) && !model.collision?.length) {
    report('items', item.id, '.model', 'a firearm attachment or magazine needs drawn collision to guard lean');
  }
  if (item.firearm) {
    checkFirearmSounds(item, model, registry, { suppressors, report });
    checkFirearmHandling(item, item.firearm, registry, report);
  }
  if (model) {
    checkDefaultAttachmentsFit({ item, model, modelAttachments }, registry, report);
  }
};

const addLootTableItems = (
  registry: Registry,
  tableId: string,
  items: Set<string>,
  visitedTables: Set<string>,
): void => {
  if (visitedTables.has(tableId)) {
    return;
  }
  visitedTables.add(tableId);
  for (const entry of registry.loot.get(tableId)?.entries ?? []) {
    if (entry.item) {
      items.add(entry.item);
    } else if (entry.table) {
      addLootTableItems(registry, entry.table, items, visitedTables);
    }
  }
  for (const { item } of registry.loot.get(tableId)?.cartridgeOdds ?? []) {
    items.add(item);
  }
};

const addDerivedItems = (
  registry: Registry,
  item: ItemDef,
  items: Set<string>,
  state: { readonly attachmentItems: ReadonlyMap<string, string>; readonly seenModels: Set<string> },
): void => {
  for (const yieldItem of item.disassembly?.yields ?? []) {
    items.add(yieldItem.item);
  }
  if (item.packaging) {
    items.add(item.packaging.holder);
  }
  if (item.model === undefined || state.seenModels.has(item.model)) {
    return;
  }
  state.seenModels.add(item.model);
  const model = registry.models.get(item.model);
  for (const fitted of model?.gun?.attachments ?? []) {
    const childId = state.attachmentItems.get(fitted.id);
    if (childId !== undefined) {
      items.add(childId);
    }
  }
};

const addFixedLootItems = (registry: Registry, items: Set<string>): void => {
  const sources = [...registry.layouts.values()].flatMap((layout) =>
    layout.buildings.flatMap((building) => building.fixedLoot ?? []),
  );
  appendAll(sources, scenarioSources(registry).fixedLoot);
  for (const source of sources) {
    for (const fixed of source.items) {
      items.add(fixed.item);
    }
  }
};

const obtainableItems = (registry: Registry, attachmentItems: ReadonlyMap<string, string>): ReadonlySet<string> => {
  const items = new Set<string>();
  const visitedTables = new Set<string>();
  for (const tableId of registry.loot.keys()) {
    addLootTableItems(registry, tableId, items, visitedTables);
  }
  for (const recipe of registry.recipes.values()) {
    if ('item' in recipe.result) {
      items.add(recipe.result.item);
    }
  }
  const derivedState = { attachmentItems, seenModels: new Set<string>() };
  for (const item of registry.items.values()) {
    addDerivedItems(registry, item, items, derivedState);
  }
  addFixedLootItems(registry, items);
  return items;
};

const checkItemOptic = (item: ItemDef, registry: Registry, obtainable: ReadonlySet<string>, report: Report): void => {
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  const attachment = model?.gun?.attachment;
  const range = attachment?.properties.magnification;
  const variable =
    attachment?.kind === 'optic' && item.opticView !== 'unavailable' && range !== undefined && range.min < range.max;
  if (attachment?.kind === 'optic' && attachment.properties.aperture && item.opticUnityImage === undefined) {
    report('items', item.id, '.opticUnityImage', 'an optic window needs an authored unity image policy');
  }
  if (item.opticUnityImage !== undefined && attachment?.kind !== 'optic') {
    report('items', item.id, '.opticUnityImage', 'a unity image policy needs an optic model');
  }
  if (item.opticMagnification !== undefined && attachment?.kind !== 'optic') {
    report('items', item.id, '.opticMagnification', 'an initial ADS magnification needs an optic model');
    return;
  }
  if (item.opticMagnification !== undefined && range === undefined) {
    report('items', item.id, '.opticMagnification', 'the optic model exports no magnification range');
  } else if (
    item.opticMagnification !== undefined &&
    range &&
    (item.opticMagnification < range.min || item.opticMagnification > range.max)
  ) {
    report('items', item.id, '.opticMagnification', 'the initial ADS magnification is outside the exported range');
  }
  if (obtainable.has(item.id) && variable && item.opticMagnification === undefined) {
    report(
      'items',
      item.id,
      '.opticMagnification',
      'an obtainable variable-power optic needs an initial ADS magnification',
    );
  }
  checkOpticZoom(item, variable, obtainable.has(item.id), report);
};

const EFFECT_ATTACHMENT_KINDS: ReadonlySet<string> = new Set(['suppressor', 'foregrip']);

const checkItemAttachmentEffects = (item: ItemDef, registry: Registry, report: Report): void => {
  const kind = item.model === undefined ? undefined : registry.models.get(item.model)?.gun?.attachment?.kind;
  const effects = item.firearmAttachmentEffects;
  if (effects === undefined && kind !== undefined && EFFECT_ATTACHMENT_KINDS.has(kind)) {
    report('items', item.id, '.firearmAttachmentEffects', `a ${kind} model needs ${kind} attachment effects`);
  } else if (effects !== undefined && effects.kind !== kind) {
    report('items', item.id, '.firearmAttachmentEffects.kind', `${effects.kind} effects need a ${effects.kind} model`);
  }
};

const checkOpticZoom = (item: ItemDef, variable: boolean, obtainable: boolean, report: Report): void => {
  if (item.opticZoom !== undefined && !variable) {
    report('items', item.id, '.opticZoom', 'zoom tuning needs a variable-power optic model');
  }
  if (variable && (obtainable || item.opticMagnification !== undefined) && !item.opticZoom) {
    report('items', item.id, '.opticZoom', 'a supported variable-power optic needs zoom tuning');
  }
};

const checkContainerWidth = ({
  section,
  id,
  container,
  registry,
  report,
}: {
  section: 'items' | 'furniture';
  id: string;
  container: NonNullable<ItemDef['container']>;
  registry: Registry;
  report: Report;
}): void => {
  container.accepts?.forEach((type, index) => {
    if (!registry.items.has(type)) {
      report(section, id, `.container.accepts[${index}]`, `no item "${type}"`);
    }
  });
  if (container.stockpile && (container.pockets.length !== 1 || container.pockets[0]?.layout !== 'pile')) {
    report(section, id, '.container.pockets', 'a stockpile needs exactly one pile pocket');
  }
  if (
    container.pockets.some((pocket) => pocket.layout === 'pile' && pocket.slot === undefined) &&
    container.maxCount === undefined &&
    container.maxMassGrams === undefined &&
    container.maxVolumeCm3 === undefined
  ) {
    report(section, id, '.container', 'a pile needs a content capacity limit');
  }
  if (container.maxVolumeCm3 !== undefined) {
    for (const item of registry.items.values()) {
      if (admitsType(container, item) && item.volumeCm3 === undefined) {
        report(section, id, '.container.maxVolumeCm3', `accepted item "${item.id}" needs volumeCm3`);
      }
    }
  }
  const limit = claimed(registry.inventory, 'player')?.containerMaxWidthCells;
  if (limit === undefined || container.wideReason) {
    return;
  }
  container.pockets.forEach((pocket, index) => {
    if (pocket.grid && pocket.grid[0] > limit) {
      report(
        section,
        id,
        `.container.pockets[${index}].grid[0]`,
        `pocket width ${pocket.grid[0]} exceeds inventory limit ${limit}; add a wideReason for an exception`,
      );
    }
  });
};

/** A slot pocket is a slot of its owner's model, so a save names a slot the part can show; one slot is one pocket. */
const checkSlotPockets = ({
  section,
  id,
  container,
  registry,
  report,
}: {
  section: 'items' | 'furniture';
  id: string;
  container: NonNullable<ItemDef['container']>;
  registry: Registry;
  report: Report;
}): void => {
  const seen = new Set<string>();
  container.pockets.forEach(({ slot, layout }, index) => {
    if (slot === undefined) {
      return;
    }
    const path = `.container.pockets[${index}].slot`;
    if (layout !== 'pile') {
      report(section, id, path, 'a stowage slot is a pile pocket');
    }
    if (section !== 'items' || !stowageSlot(registry, id, slot)) {
      report(section, id, path, `no model stowage slot "${slot}"`);
    }
    if (seen.has(slot)) {
      report(section, id, path, `another pocket is slot "${slot}"`);
    }
    seen.add(slot);
  });
};

// A holder that held holders, or held by naming items, would lose what exempts it from the nesting rules.
const checkHolder = (item: ItemDef, registry: Registry, report: Report): void => {
  if (item.form !== undefined && !registry.forms.has(item.form)) {
    report('items', item.id, '.form', `no form "${item.form}"`);
  }
  if (item.labelFinish !== undefined && !registry.finishes.has(item.labelFinish)) {
    report('items', item.id, '.labelFinish', `no finish "${item.labelFinish}"`);
  }
  const holds = item.container?.holds;
  if (!holds) {
    return;
  }
  const { pockets, accepts, maxCount, maxVolumeCm3 } = item.container!;
  if (pockets.length !== 1 || pockets[0]?.layout !== 'pile') {
    report('items', item.id, '.container.pockets', 'a holder needs exactly one pile pocket');
  }
  if (maxCount === undefined && maxVolumeCm3 === undefined) {
    report('items', item.id, '.container', 'a holder needs maxCount or maxVolumeCm3');
  }
  if (accepts) {
    report('items', item.id, '.container.accepts', 'a holder admits by form, not by item');
  }
  if (item.form !== undefined) {
    report('items', item.id, '.form', 'a holder cannot itself be contents');
  }
  holds.forms.forEach((form, index) => {
    if (!registry.forms.has(form)) {
      report('items', item.id, `.container.holds.forms[${index}]`, `no form "${form}"`);
    }
  });
};

// What an item breaks down into is what it is made of: when all of it swims in one class, a category guess that
// differs is a misfire the author would not see until a crossing.
const checkBuoyancy = (item: ItemDef, registry: Registry, report: Report): void => {
  if (item.buoyancy !== undefined) {
    if (!registry.buoyancyClasses.has(item.buoyancy)) {
      report('items', item.id, '.buoyancy', `no buoyancy class "${item.buoyancy}"`);
    }
    return;
  }
  const guess = buoyancyClassOf(registry, item.id);
  const parts = [...(item.disassembly?.yields ?? []), ...(item.salvage ?? [])].map((part) => part.item);
  if (!guess || parts.length === 0 || parts.some((part) => !registry.items.has(part))) {
    return;
  }
  const made = new Set(parts.map((part) => buoyancyClassOf(registry, part)?.id));
  const [only] = made;
  if (made.size === 1 && only !== undefined && only !== guess.id) {
    report(
      'items',
      item.id,
      '.buoyancy',
      `breaks down only into "${only}" gear but swims as its category's "${guess.id}"; name its class`,
    );
  }
};

// Two classes claiming one category would leave its items' lift to load order, once any item of it arrives.
const checkBuoyancyClaims = (registry: Registry, report: Report): void => {
  const claimant = new Map<string, string>();
  for (const kind of registry.buoyancyClasses.values()) {
    for (const category of new Set(kind.categories)) {
      const first = claimant.get(category);
      if (first === undefined) {
        claimant.set(category, kind.id);
      } else {
        report('buoyancyClasses', kind.id, '.categories', `buoyancy class "${first}" already claims "${category}"`);
      }
    }
  }
};

interface FittedItemMass {
  readonly perUnitGrams: number;
  readonly liquidGrams: number;
  readonly slotsGrams: number;
  readonly singleUnitGrams: number;
}

const staticContainerRoom = (limit: number | undefined, total: number, count: number): number => {
  if (limit === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  const unit = total / count;
  return unit === 0 ? Number.POSITIVE_INFINITY : Math.floor(limit / unit);
};

const exceedsPackagingCapacity = (
  item: ItemDef,
  count: number,
  container: NonNullable<ItemDef['container']>,
  fittedMass: ReadonlyMap<string, FittedItemMass>,
): boolean => {
  if (staticContainerRoom(container.maxCount, count, count) < count) {
    return true;
  }
  if (
    item.volumeCm3 !== undefined &&
    staticContainerRoom(container.maxVolumeCm3, item.volumeCm3 * count, count) < count
  ) {
    return true;
  }
  if (container.maxMassGrams !== undefined) {
    const mass = fittedMass.get(item.id);
    if (mass !== undefined) {
      // Match `weightOf` left-to-right IEEE-754 addition order: `(perUnit * count) + liquid + slots`.
      const totalGrams = mass.perUnitGrams * count + mass.liquidGrams + mass.slotsGrams;
      if (staticContainerRoom(container.maxMassGrams, totalGrams, count) < count) {
        return true;
      }
    }
  }
  return false;
};

// A full package is one stack, so spawning fills a holder as moving that stack would, validated statically without
// constructing item trees or throwing on malformed dependencies reported elsewhere.
const checkPackaging = (
  item: ItemDef,
  registry: Registry,
  report: Report,
  fittedMass: ReadonlyMap<string, FittedItemMass>,
): void => {
  const { packaging } = item;
  if (!packaging) {
    return;
  }
  if (packaging.count > (item.stack ?? 1)) {
    report('items', item.id, '.packaging.count', `a package is one stack, at most ${item.stack ?? 1}`);
    return;
  }
  const container = registry.items.get(packaging.holder)?.container;
  if (!container?.holds || holderRefusal(registry, container.holds, { type: item.id }, [])) {
    report('items', item.id, '.packaging.holder', `"${packaging.holder}" is no holder for form "${item.form}"`);
    return;
  }
  if (exceedsPackagingCapacity(item, packaging.count, container, fittedMass)) {
    report('items', item.id, '.packaging.count', `"${packaging.holder}" holds fewer than ${packaging.count}`);
  }
};

const itemGridNames = (item: ItemDef): Set<string> => {
  const [width, height] = item.size;
  return new Set([visibleGridName(item.name, width, height), visibleGridName(item.name, height, width)]);
};

/** Grid names can only collide between items of one category and footprint, so only those share a bucket. */
const checkInventoryNameCollisions = (items: readonly ItemDef[], report: Report): void => {
  const buckets = new Map<string, { item: ItemDef; names: Set<string> }[]>();
  for (const item of items) {
    const key = `${item.category}:${[...item.size].sort((a, b) => a - b).join('x')}`;
    const bucket = buckets.get(key) ?? [];
    bucket.push({ item, names: itemGridNames(item) });
    buckets.set(key, bucket);
  }
  for (const first of items) {
    const bucket = buckets.get(`${first.category}:${[...first.size].sort((a, b) => a - b).join('x')}`)!;
    const at = bucket.findIndex(({ item }) => item === first);
    for (const { item: second, names: secondNames } of bucket.slice(at + 1)) {
      if ([...secondNames].some((name) => bucket[at]!.names.has(name))) {
        report('items', second.id, '.name', `visible grid name collides with "${first.id}"`);
      }
    }
  }
};

const checkTorsoFits = (item: ItemDef, index: number, registry: Registry, report: Report): void => {
  const fits = item.figureModels![index]!.overTorso;
  if (!fits) {
    return;
  }
  const path = `.figureModels[${index}].overTorso`;
  for (const [fit, model] of Object.entries(fits)) {
    if (!registry.models.has(model)) {
      report('items', item.id, `${path}.${fit}`, `no model "${model}"`);
    }
  }
  for (const under of registry.items.values()) {
    const fit = under.wearable?.figureFit;
    if (fit && !Object.hasOwn(fits, fit)) {
      report('items', item.id, path, `no fit "${fit}" selected by "${under.id}"`);
    }
  }
};

const checkWearableModels = (item: ItemDef, registry: Registry, report: Report): void => {
  const view = item.wearable?.viewModel;
  if (view && !registry.models.has(view.model)) {
    report('items', item.id, '.wearable.viewModel.model', `no model "${view.model}"`);
  }
  for (const [index, entry] of (item.figureModels ?? []).entries()) {
    const path = `.figureModels[${index}]`;
    if (!registry.models.has(entry.model)) {
      report('items', item.id, `${path}.model`, `no model "${entry.model}"`);
    }
    checkTorsoFits(item, index, registry, report);
    checkFigureAttachment(item, index, registry, report);
  }
};

const checkFigureAttachment = (item: ItemDef, index: number, registry: Registry, report: Report): void => {
  const entry = item.figureModels![index]!;
  const path = `.figureModels[${index}]`;
  for (const figure of registry.figures.values()) {
    const frame = figure.attachmentFrames[entry.frame];
    if (!frame) {
      report('items', item.id, `${path}.frame`, `figure "${figure.id}" has no frame "${entry.frame}"`);
      continue;
    }
    const models = figurePartModels(figure, frame.part);
    const draws = (name: string): boolean =>
      models.some((id) => {
        const drawn = registry.models.get(id);
        return drawn?.parts?.[name] !== undefined || drawn?.pieces?.includes(name) === true;
      });
    for (const [coverIndex, name] of (entry.covers ?? []).entries()) {
      if (!draws(name)) {
        report(
          'items',
          item.id,
          `${path}.covers[${coverIndex}]`,
          `figure "${figure.id}": part "${frame.part}" draws no part or region "${name}"`,
        );
      }
    }
  }
};

const checkItemMass = (item: ItemDef, registry: Registry, report: Report): void => {
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  if (item.model !== undefined && model === undefined) {
    return;
  }
  const hasParts = model?.parts !== undefined;
  if (hasParts === (item.weight !== undefined)) {
    report(
      'items',
      item.id,
      '.weight',
      hasParts
        ? 'an assembly sums its model parts and cannot author an item weight'
        : 'an atom needs an authored item weight',
    );
  }
  // Stowed, an item weighs and blocks where its seat puts its parts (`stowage.ts`, `stowedBodies`); an atom has none
  // to place.
  if (!hasParts && model?.stowage?.seats !== undefined) {
    report('items', item.id, '.model', 'a stowable item needs a model with parts, which place its mass in a slot');
  }
};

/** A model part that names an item is that item fitted, so the item must exist and weigh what the part does. */
const partItemIssue = (registry: Registry, itemId: string, massKg: number): string | undefined => {
  const item = registry.items.get(itemId);
  if (item === undefined) {
    return `no item "${itemId}"`;
  }
  const itemModel = item.model === undefined ? undefined : registry.models.get(item.model);
  const grams = itemModel?.parts === undefined ? item.weight : modelBodyMassKg(itemModel) * 1000;
  // A missing weight is checkItemMass's report.
  return grams !== undefined && Math.abs(grams - massKg * 1000) > 1e-9 * grams
    ? `item "${itemId}" weighs ${grams} g, not the part's ${massKg * 1000} g`
    : undefined;
};

const checkModelPartItems = (registry: Registry, report: Report): void => {
  for (const model of registry.models.values()) {
    for (const [id, part] of Object.entries(model.parts ?? {})) {
      const issue = part.item === undefined ? undefined : partItemIssue(registry, part.item, part.massKg);
      if (issue !== undefined) {
        report('models', model.id, `.parts.${id}.item`, issue);
      }
    }
  }
};

const checkModelAttachmentSlots = (model: ModelDef, report: Report): void => {
  const seenSlotIds = new Set<string>();
  for (const [index, slot] of (model.gun?.attachmentSlots ?? []).entries()) {
    if (RESERVED_ITEM_SLOTS.has(slot.id)) {
      report('models', model.id, `.gun.attachmentSlots[${index}].id`, `attachment slot "${slot.id}" is reserved`);
    } else if (isUnsafeItemSlotKey(slot.id)) {
      report(
        'models',
        model.id,
        `.gun.attachmentSlots[${index}].id`,
        `attachment slot "${slot.id}" is not a valid slot key`,
      );
    } else if (seenSlotIds.has(slot.id)) {
      report('models', model.id, `.gun.attachmentSlots[${index}].id`, `duplicate attachment slot "${slot.id}"`);
    }
    seenSlotIds.add(slot.id);
  }
};

const checkModelPieces = (registry: Registry, report: Report): void => {
  for (const model of registry.models.values()) {
    for (const [index, piece] of (model.pieces ?? []).entries()) {
      if (model.parts?.[piece] !== undefined) {
        report('models', model.id, `.pieces[${index}]`, `region "${piece}" is also a part`);
      }
    }
    checkModelAttachmentSlots(model, report);
  }
};

const rejectStackFields = (item: ItemDef, report: Report, message: string, disallowSingle = true): void => {
  for (const field of ['stack', 'stockpileStack'] as const) {
    const limit = item[field];
    if (limit !== undefined && (disallowSingle || limit > 1)) {
      report('items', item.id, `.${field}`, message);
    }
  }
};

const checkStockpileStack = (item: ItemDef, registry: Registry, report: Report): void => {
  if (item.cable) {
    rejectStackFields(item, report, 'a cable\u2019s length and plugs belong to one coil, so it cannot stack');
  }
  if (item.vessel || item.explosive) {
    rejectStackFields(item, report, 'per-instance liquid or explosive state cannot stack');
  }
  if (item.vehicle) {
    // A stack merge loses the part's identity, which seeds where its wear shows.
    rejectStackFields(item, report, 'a vehicle part keeps its own identity and wear, so it cannot stack');
  }
  const hasFittedSlots =
    itemHasFittedSlots(registry, item.id) ||
    item.firearm !== undefined ||
    (registry.models.get(item.model ?? '')?.gun?.attachments?.length ?? 0) > 0;
  if (hasFittedSlots) {
    rejectStackFields(item, report, 'per-instance fitted slot state cannot stack', false);
  }
  if (item.stockpileStack !== undefined && item.stack !== undefined && item.stockpileStack < item.stack) {
    report('items', item.id, '.stockpileStack', 'a stockpile stack cannot be smaller than the carried stack');
  }
};

const checkPaperMap = (item: ItemDef, report: Report): void => {
  if (item.paperMap && (item.stack !== undefined || item.book !== undefined || item.readable !== undefined)) {
    report('items', item.id, '.paperMap', 'paper maps cannot stack or declare another reading capability');
  }
};

const checkVessel = (item: ItemDef, registry: Registry, report: Report): void => {
  const { vessel } = item;
  if (!vessel) {
    return;
  }
  if (
    item.consumable ||
    item.consumableSlot ||
    item.igniter ||
    item.light?.burnTimeGameHours !== undefined ||
    item.light?.fuelPerGameHour !== undefined ||
    item.serving ||
    item.food ||
    item.unpack
  ) {
    report('items', item.id, '.vessel', 'liquid vessels cannot declare another consumable balance or unpacking');
  }
  for (const liquid of vessel.accepts === 'any' ? [] : vessel.accepts) {
    if (!registry.liquids.has(liquid)) {
      report('items', item.id, '.vessel.accepts', `no liquid "${liquid}"`);
    }
  }
  const initial = vessel.initialContents;
  if (initial.kind === 'filled') {
    if (!(vesselAccepts(vessel, initial.liquid) && registry.liquids.has(initial.liquid))) {
      report('items', item.id, '.vessel.initialContents', 'initial liquid must be registered and accepted');
    }
    if (initial.volumeMicrolitres > vessel.capacityMicrolitres) {
      report('items', item.id, '.vessel.initialContents', 'initial volume exceeds capacity');
    }
  }
};

/** A vehicle part holds liquid exactly when it is a fuel tank, so a placement can fill only a tank. */
const checkFuelTank = (item: ItemDef, report: Report): void => {
  if (item.vehicle && item.vehicle.capabilities.includes('fuel') !== (item.vessel !== undefined)) {
    report('items', item.id, '.vessel', 'a vehicle part is a vessel exactly when it has the fuel capability');
  }
};

const checkDebugStartKits = (items: readonly ItemDef[], report: Report): void => {
  const kits = items.filter((item) => item.debugStartKit);
  if (kits.length > 1) {
    for (const item of kits) {
      report('items', item.id, '.debugStartKit', 'only one item may be the debug start kit');
    }
  }
  for (const item of kits) {
    if (!item.wearable) {
      report('items', item.id, '.debugStartKit', 'the debug start kit must be wearable');
    }
  }
};

interface FittedSlotEdge {
  readonly slot: string;
  readonly item: string;
}

const MAX_FITTED_LOOP_PREVIEW = 8;

interface FittedSlotCollision {
  readonly path: string;
  readonly message: string;
}

interface ModelDefaultAttachmentInfo {
  readonly edges: readonly FittedSlotEdge[];
  readonly collisions: readonly FittedSlotCollision[];
  readonly missingAttachmentIds: readonly string[];
  readonly unresolved: boolean;
  readonly hasConsumableSlot: boolean;
  readonly hasResolved: boolean;
  readonly attachmentReason: string | undefined;
}

const attachmentSlotCollision = (
  attachment: { readonly id: string; readonly mountedAt: string },
  seenAttachmentSlots: ReadonlySet<string>,
): FittedSlotCollision | undefined => {
  if (RESERVED_ITEM_SLOTS.has(attachment.mountedAt)) {
    return {
      path: '.model',
      message: `default attachment "${attachment.id}" collides with reserved "${attachment.mountedAt}" slot`,
    };
  }
  if (isUnsafeItemSlotKey(attachment.mountedAt)) {
    return {
      path: '.model',
      message: `default attachment "${attachment.id}" uses invalid slot key "${attachment.mountedAt}"`,
    };
  }
  if (seenAttachmentSlots.has(attachment.mountedAt)) {
    return {
      path: '.model',
      message: `default attachment "${attachment.id}" duplicates slot "${attachment.mountedAt}"`,
    };
  }
  return undefined;
};

const analyzeModelDefaultAttachments = (
  registry: Registry,
  model: ModelDef,
  attachmentItems: ReadonlyMap<string, string>,
): ModelDefaultAttachmentInfo | undefined => {
  const attachments = model.gun?.attachments;
  if (!attachments?.length) {
    return undefined;
  }
  const effective: Record<string, FittedSlotEdge> = Object.create(null);
  const validSlots: Record<string, { readonly type: string }> = Object.create(null);
  const collisions: FittedSlotCollision[] = [];
  const missingAttachmentIds: string[] = [];
  const seenMissing = new Set<string>();
  const seenAttachmentSlots = new Set<string>();
  let unresolved = false;
  let hasResolved = false;
  for (const attachment of attachments) {
    const collision = attachmentSlotCollision(attachment, seenAttachmentSlots);
    if (collision) {
      collisions.push(collision);
    }
    seenAttachmentSlots.add(attachment.mountedAt);
    const childId = attachmentItems.get(attachment.id);
    if (childId === undefined) {
      unresolved = true;
      if (!seenMissing.has(attachment.id)) {
        seenMissing.add(attachment.id);
        missingAttachmentIds.push(attachment.id);
      }
      continue;
    }
    effective[attachment.mountedAt] = { slot: attachment.mountedAt, item: childId };
    if (!isForbiddenAttachmentSlotId(attachment.mountedAt)) {
      validSlots[attachment.mountedAt] = { type: childId };
      hasResolved = true;
    }
  }
  return {
    edges: Object.values(effective),
    collisions,
    missingAttachmentIds,
    unresolved,
    hasConsumableSlot: Object.hasOwn(effective, CONSUMABLE_SLOT),
    hasResolved,
    attachmentReason: hasResolved ? attachmentSlotsReason(registry, model, validSlots) : undefined,
  };
};

/** Computes per-model default attachment edges, collisions, and validation once per model across all items. */
const buildModelDefaultAttachments = (
  registry: Registry,
  attachmentItems: ReadonlyMap<string, string>,
): Map<string, ModelDefaultAttachmentInfo> => {
  const infoByModel = new Map<string, ModelDefaultAttachmentInfo>();
  for (const model of registry.models.values()) {
    const info = analyzeModelDefaultAttachments(registry, model, attachmentItems);
    if (info) {
      infoByModel.set(model.id, info);
    }
  }
  return infoByModel;
};

interface FittedGraphEdge {
  readonly slot: string;
  readonly target: string;
}

const itemGraphNode = (id: string): string => `i:${id}`;
const modelGraphNode = (id: string): string => `m:${id}`;
const isModelGraphNode = (node: string): boolean => node.startsWith('m:');
const graphNodeRawId = (node: string): string => node.slice(2);

const appendItemFittedNode = (
  registry: Registry,
  item: ItemDef,
  modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>,
  graph: {
    readonly nodes: string[];
    readonly edges: Map<string, FittedGraphEdge[]>;
    readonly unresolvedFitted: Set<string>;
  },
): void => {
  const node = itemGraphNode(item.id);
  graph.nodes.push(node);
  const outgoing: FittedGraphEdge[] = [];
  const modelInfo = item.model === undefined ? undefined : modelAttachments.get(item.model);
  if (item.consumableSlot?.comesWith && !modelInfo?.hasConsumableSlot) {
    const child = item.consumableSlot.comesWith;
    outgoing.push({ slot: CONSUMABLE_SLOT, target: itemGraphNode(child) });
    if (!registry.items.has(child)) {
      graph.unresolvedFitted.add(item.id);
    }
  }
  if (modelInfo) {
    if (modelInfo.unresolved) {
      graph.unresolvedFitted.add(item.id);
    }
    if (modelInfo.edges.length > 0) {
      outgoing.push({ slot: '.model', target: modelGraphNode(item.model!) });
    }
  }
  graph.edges.set(node, outgoing);
};

/**
 * Builds the default-fitted dependency graph using one shared virtual node per model with default attachments,
 * keeping total graph size O(|items| + |models| + sum |model.attachments|) even when many items share one model.
 */
const buildDefaultFittedGraph = (
  registry: Registry,
  modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>,
): {
  nodes: string[];
  edges: Map<string, FittedGraphEdge[]>;
  unresolvedFitted: Set<string>;
} => {
  const graph = {
    nodes: [] as string[],
    edges: new Map<string, FittedGraphEdge[]>(),
    unresolvedFitted: new Set<string>(),
  };
  for (const [modelId, info] of modelAttachments) {
    if (info.edges.length === 0) {
      continue;
    }
    const node = modelGraphNode(modelId);
    graph.nodes.push(node);
    graph.edges.set(
      node,
      info.edges.map(({ slot, item }) => ({ slot, target: itemGraphNode(item) })),
    );
  }
  for (const item of registry.items.values()) {
    appendItemFittedNode(registry, item, modelAttachments, graph);
  }
  return graph;
};

interface FittedTarjanFrame {
  readonly id: string;
  readonly selfIndex: number;
  readonly children: readonly string[];
  next: number;
}

interface FittedTarjanState {
  readonly edges: ReadonlyMap<string, readonly FittedGraphEdge[]>;
  readonly index: Map<string, number>;
  readonly lowlink: Map<string, number>;
  readonly stack: string[];
  readonly onStack: Set<string>;
  readonly sccs: string[][];
  nextIndex: number;
}

const popFittedScc = (state: FittedTarjanState, root: string): string[] => {
  const component: string[] = [];
  while (state.stack.length > 0) {
    const member = state.stack.pop()!;
    state.onStack.delete(member);
    component.push(member);
    if (member === root) {
      break;
    }
  }
  return component;
};

const pushFittedTarjanFrame = (state: FittedTarjanState, callStack: FittedTarjanFrame[], id: string): void => {
  const selfIndex = state.nextIndex;
  state.nextIndex += 1;
  state.index.set(id, selfIndex);
  state.lowlink.set(id, selfIndex);
  state.stack.push(id);
  state.onStack.add(id);
  const children = (state.edges.get(id) ?? []).map(({ target }) => target).filter((target) => state.edges.has(target));
  callStack.push({ id, selfIndex, children, next: 0 });
};

const stepFittedTarjan = (state: FittedTarjanState, callStack: FittedTarjanFrame[]): void => {
  const frame = callStack.at(-1)!;
  if (frame.next < frame.children.length) {
    const child = frame.children[frame.next]!;
    frame.next += 1;
    if (!state.index.has(child)) {
      pushFittedTarjanFrame(state, callStack, child);
    } else if (state.onStack.has(child)) {
      state.lowlink.set(frame.id, Math.min(state.lowlink.get(frame.id)!, state.index.get(child)!));
    }
    return;
  }
  callStack.pop();
  if (state.lowlink.get(frame.id) === frame.selfIndex) {
    state.sccs.push(popFittedScc(state, frame.id));
  }
  const parent = callStack.at(-1);
  if (parent) {
    state.lowlink.set(parent.id, Math.min(state.lowlink.get(parent.id)!, state.lowlink.get(frame.id)!));
  }
};

/** Iterative Tarjan SCC over the default-fitted slot graph; emits SCCs in reverse topological order (sinks first). */
const defaultFittedSccs = (
  nodes: readonly string[],
  edges: ReadonlyMap<string, readonly FittedGraphEdge[]>,
): string[][] => {
  const state: FittedTarjanState = {
    edges,
    index: new Map(),
    lowlink: new Map(),
    stack: [],
    onStack: new Set(),
    sccs: [],
    nextIndex: 0,
  };
  for (const id of nodes) {
    if (state.index.has(id)) {
      continue;
    }
    const callStack: FittedTarjanFrame[] = [];
    pushFittedTarjanFrame(state, callStack, id);
    while (callStack.length > 0) {
      stepFittedTarjan(state, callStack);
    }
  }
  return state.sccs;
};

/** Formats a bounded loop preview from `startItemId` within its cyclic SCC, omitting virtual model nodes. */
const fittedLoopPreview = (
  startItemId: string,
  sccIndex: number,
  sccOf: ReadonlyMap<string, number>,
  edges: ReadonlyMap<string, readonly FittedGraphEdge[]>,
): { path: string; loop: string[] } => {
  const startNode = itemGraphNode(startItemId);
  const firstEdge = (edges.get(startNode) ?? []).find(({ target }) => sccOf.get(target) === sccIndex)!;
  const path = firstEdge.slot === CONSUMABLE_SLOT ? '.consumableSlot.comesWith' : '.model';
  const loop = [startItemId];
  let current = firstEdge.target;
  const visited = new Set<string>([startNode]);
  let steps = 0;
  const maxSteps = MAX_FITTED_LOOP_PREVIEW * 2 + 2;
  while (steps < maxSteps) {
    steps += 1;
    if (!isModelGraphNode(current)) {
      loop.push(graphNodeRawId(current));
      if (current === startNode || visited.has(current) || loop.length > MAX_FITTED_LOOP_PREVIEW) {
        break;
      }
    } else if (visited.has(current)) {
      break;
    }
    visited.add(current);
    const nextEdge = (edges.get(current) ?? []).find(({ target }) => sccOf.get(target) === sccIndex);
    if (!nextEdge) {
      break;
    }
    current = nextEdge.target;
  }
  if (current !== startNode) {
    loop.push('…', startItemId);
  }
  return { path, loop };
};

const safeItemTypeWeightGrams = (registry: Registry, itemId: string): number | undefined => {
  const def = registry.items.get(itemId);
  if (!def) {
    return undefined;
  }
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  if (def.model !== undefined && model === undefined) {
    return undefined;
  }
  if (model?.parts !== undefined) {
    return def.weight === undefined ? modelBodyMassKg(model) * 1000 : undefined;
  }
  return def.weight;
};

const safeInitialLiquidGrams = (registry: Registry, item: ItemDef): number | undefined => {
  const initial = item.vessel?.initialContents;
  if (!initial || initial.kind === 'empty') {
    return 0;
  }
  const liquid = registry.liquids.get(initial.liquid);
  return liquid ? (initial.volumeMicrolitres / 1000) * liquid.densityGramsPerMillilitre : undefined;
};

const safeDefaultSlotsGrams = (
  edges: readonly FittedSlotEdge[],
  fittedMass: ReadonlyMap<string, FittedItemMass>,
): number | undefined => {
  // `edges` already reflects `Object.values` effective slot order.
  let total = 0;
  for (const { item: childId } of edges) {
    const child = fittedMass.get(childId);
    if (!child) {
      return undefined;
    }
    total += child.singleUnitGrams;
  }
  return total;
};

const combinedSlotMassGrams = (
  comesWith: string,
  modelId: string,
  modelInfo: ModelDefaultAttachmentInfo,
  state: {
    readonly fittedMass: ReadonlyMap<string, FittedItemMass>;
    readonly combinedCache: Map<string, number | undefined>;
  },
): number | undefined => {
  const key = `${modelId}\0${comesWith}`;
  if (state.combinedCache.has(key)) {
    return state.combinedCache.get(key);
  }
  // Reproduce `Object.values` enumeration order when an item has both `consumableSlot.comesWith` and model defaults.
  const slots: Record<string, FittedSlotEdge> = Object.create(null);
  slots[CONSUMABLE_SLOT] = { slot: CONSUMABLE_SLOT, item: comesWith };
  for (const edge of modelInfo.edges) {
    slots[edge.slot] = edge;
  }
  const total = safeDefaultSlotsGrams(Object.values(slots), state.fittedMass);
  state.combinedCache.set(key, total);
  return total;
};

const resolveItemSlotsGrams = (
  item: ItemDef,
  modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>,
  state: {
    readonly fittedMass: ReadonlyMap<string, FittedItemMass>;
    readonly modelSlotsMass: ReadonlyMap<string, number>;
    readonly combinedCache: Map<string, number | undefined>;
  },
): number | undefined => {
  const modelInfo = item.model === undefined ? undefined : modelAttachments.get(item.model);
  const comesWith = item.consumableSlot?.comesWith;
  if (!comesWith || modelInfo?.hasConsumableSlot) {
    if (!modelInfo || modelInfo.edges.length === 0) {
      return 0;
    }
    return state.modelSlotsMass.get(item.model!);
  }
  if (!modelInfo || modelInfo.edges.length === 0) {
    return state.fittedMass.get(comesWith)?.singleUnitGrams;
  }
  return combinedSlotMassGrams(comesWith, item.model!, modelInfo, state);
};

const computeFittedItemMass = (
  registry: Registry,
  item: ItemDef,
  modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>,
  state: {
    readonly fittedMass: ReadonlyMap<string, FittedItemMass>;
    readonly modelSlotsMass: ReadonlyMap<string, number>;
    readonly combinedCache: Map<string, number | undefined>;
  },
): FittedItemMass | undefined => {
  const own = safeItemTypeWeightGrams(registry, item.id);
  const serving = item.serving ? safeItemTypeWeightGrams(registry, item.serving.food) : 0;
  const liquid = safeInitialLiquidGrams(registry, item);
  const slots = resolveItemSlotsGrams(item, modelAttachments, state);
  if (own === undefined || serving === undefined || liquid === undefined || slots === undefined) {
    return undefined;
  }
  const perUnitGrams = own + serving;
  return {
    perUnitGrams,
    liquidGrams: liquid,
    slotsGrams: slots,
    singleUnitGrams: perUnitGrams + liquid + slots,
  };
};

const countFittedTreeNodes = (
  baseCount: number,
  edges: readonly FittedGraphEdge[],
  treeNodes: ReadonlyMap<string, number>,
): number => {
  let total = baseCount;
  for (const { target } of edges) {
    total = Math.min(MAX_DEFAULT_FITTED_NODES + 1, total + (treeNodes.get(target) ?? 1));
    if (total > MAX_DEFAULT_FITTED_NODES) {
      return total;
    }
  }
  return total;
};

const analyzeAcyclicFittedNode = (
  registry: Registry,
  node: string,
  nodeEdges: readonly FittedGraphEdge[],
  state: {
    readonly unresolvedFitted: ReadonlySet<string>;
    readonly modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>;
    readonly fittedMass: Map<string, FittedItemMass>;
    readonly modelSlotsMass: Map<string, number>;
    readonly combinedCache: Map<string, number | undefined>;
    readonly treeNodes: Map<string, number>;
  },
): void => {
  if (isModelGraphNode(node)) {
    const modelId = graphNodeRawId(node);
    const info = state.modelAttachments.get(modelId)!;
    state.treeNodes.set(node, countFittedTreeNodes(0, nodeEdges, state.treeNodes));
    if (!info.unresolved) {
      const slotsGrams = safeDefaultSlotsGrams(info.edges, state.fittedMass);
      if (slotsGrams !== undefined) {
        state.modelSlotsMass.set(modelId, slotsGrams);
      }
    }
    return;
  }
  const itemId = graphNodeRawId(node);
  state.treeNodes.set(node, countFittedTreeNodes(1, nodeEdges, state.treeNodes));
  if (state.unresolvedFitted.has(itemId)) {
    return;
  }
  const item = registry.items.get(itemId);
  if (!item) {
    return;
  }
  // SCCs are in reverse topological order (sinks first), so fitted children and models are already resolved.
  const mass = computeFittedItemMass(registry, item, state.modelAttachments, state);
  if (mass !== undefined) {
    state.fittedMass.set(itemId, mass);
  }
};

const analyzeFittedSccs = (
  registry: Registry,
  sccs: readonly (readonly string[])[],
  args: {
    readonly edges: ReadonlyMap<string, readonly FittedGraphEdge[]>;
    readonly unresolvedFitted: ReadonlySet<string>;
    readonly modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>;
  },
): {
  sccOf: Map<string, number>;
  cyclicSccs: Set<number>;
  fittedMass: Map<string, FittedItemMass>;
  treeNodes: Map<string, number>;
} => {
  const { edges, unresolvedFitted, modelAttachments } = args;
  const sccOf = new Map<string, number>();
  const cyclicSccs = new Set<number>();
  const fittedMass = new Map<string, FittedItemMass>();
  const treeNodes = new Map<string, number>();
  const state = {
    unresolvedFitted,
    modelAttachments,
    fittedMass,
    modelSlotsMass: new Map<string, number>(),
    combinedCache: new Map<string, number | undefined>(),
    treeNodes,
  };
  for (let i = 0; i < sccs.length; i += 1) {
    const scc = sccs[i]!;
    for (const node of scc) {
      sccOf.set(node, i);
    }
    const only = scc[0]!;
    const nodeEdges = edges.get(only) ?? [];
    if (scc.length > 1 || nodeEdges.some(({ target }) => target === only)) {
      cyclicSccs.add(i);
      continue;
    }
    analyzeAcyclicFittedNode(registry, only, nodeEdges, state);
  }
  return { sccOf, cyclicSccs, fittedMass, treeNodes };
};

const reportModelCollisionsForItem = (
  itemId: string,
  collisions: readonly FittedSlotCollision[],
  report: Report,
): void => {
  const limit = Math.min(collisions.length, MAX_DEFAULT_ATTACHMENT_REPORTS);
  for (let index = 0; index < limit; index += 1) {
    const collision = collisions[index]!;
    report('items', itemId, collision.path, collision.message);
  }
  if (collisions.length > MAX_DEFAULT_ATTACHMENT_REPORTS) {
    report(
      'items',
      itemId,
      '.model',
      `${collisions.length - MAX_DEFAULT_ATTACHMENT_REPORTS} additional default attachment slot collisions`,
    );
  }
};

/**
 * Checks default-fitted slot cycles, slot-key collisions, and tree-expansion limits iteratively in O(V + E),
 * and computes each acyclic item's static factory mass without constructing instances or throwing.
 */
const checkDefaultFittedLoops = (
  registry: Registry,
  items: readonly ItemDef[],
  modelAttachments: ReadonlyMap<string, ModelDefaultAttachmentInfo>,
  report: Report,
): { readonly fittedMass: Map<string, FittedItemMass>; readonly hasInvalidFitted: boolean } => {
  const { nodes, edges, unresolvedFitted } = buildDefaultFittedGraph(registry, modelAttachments);
  const sccs = defaultFittedSccs(nodes, edges);
  const { sccOf, cyclicSccs, fittedMass, treeNodes } = analyzeFittedSccs(registry, sccs, {
    edges,
    unresolvedFitted,
    modelAttachments,
  });
  let hasInvalidFitted = false;
  for (const item of items) {
    const modelInfo = item.model === undefined ? undefined : modelAttachments.get(item.model);
    if (modelInfo && modelInfo.collisions.length > 0) {
      reportModelCollisionsForItem(item.id, modelInfo.collisions, report);
    }
    const node = itemGraphNode(item.id);
    const sccIndex = sccOf.get(node);
    if (sccIndex !== undefined && cyclicSccs.has(sccIndex)) {
      hasInvalidFitted = true;
      const fittedLoop = fittedLoopPreview(item.id, sccIndex, sccOf, edges);
      report('items', item.id, fittedLoop.path, `default fitted slots loop: ${fittedLoop.loop.join(' → ')}`);
    } else if ((treeNodes.get(node) ?? 0) > MAX_DEFAULT_FITTED_NODES) {
      hasInvalidFitted = true;
      const path = item.consumableSlot?.comesWith ? '.consumableSlot.comesWith' : '.model';
      report('items', item.id, path, `default fitted slot expansion exceeds ${MAX_DEFAULT_FITTED_NODES} items`);
    }
  }
  return { fittedMass, hasInvalidFitted };
};

const checkItems = (registry: Registry, report: Report): boolean => {
  const items = [...registry.items.values()];
  checkInventoryNameCollisions(items, report);
  checkDebugStartKits(items, report);
  const { attachmentItems } = createFittedItemIndex(registry);
  const modelAttachments = buildModelDefaultAttachments(registry, attachmentItems);
  const suppressors = suppressorAttachmentIds(registry);
  const { fittedMass, hasInvalidFitted } = checkDefaultFittedLoops(registry, items, modelAttachments, report);
  const obtainable = obtainableItems(registry, attachmentItems);
  const qualities = declaredQualitySets(registry);
  const hasIgniter = items.some((item) => item.igniter !== undefined);
  const cellMetres = claimed(registry.inventory, 'player')?.cellMetres;
  for (const item of items) {
    if (item.container) {
      checkContainerWidth({ section: 'items', id: item.id, container: item.container, registry, report });
      checkSlotPockets({ section: 'items', id: item.id, container: item.container, registry, report });
      const issue = rigidPocketScaleIssue(item);
      if (issue) {
        report('items', item.id, '.container.pockets', issue);
      }
    }
    checkHolder(item, registry, report);
    checkBuoyancy(item, registry, report);
    checkPackaging(item, registry, report, fittedMass);
    checkItemMass(item, registry, report);
    checkVessel(item, registry, report);
    checkFuelTank(item, report);
    checkItemConsumable(item, registry, report);
    checkItemLight(item, hasIgniter, registry, report);
    checkItemFuel(item, report);
    checkItemLightModel(item, registry, report);
    checkItemFaceMount(item, registry, report);
    checkItemHeldDisplay(item, registry, report);
    checkItemFirearm(item, registry, { modelAttachments, suppressors, report });
    checkMeleeModel(item, registry, report);
    checkMeleeSounds(item, registry, report);
    checkItemOptic(item, registry, obtainable, report);
    checkItemAttachmentEffects(item, registry, report);
    checkUnpacking(item, registry, qualities.modifier, report);
    checkDisassembly(item, registry, qualities, report);
    checkBook(item, registry, report);
    checkPaperMap(item, report);
    checkStockpileStack(item, registry, report);
    checkToolCut(item, registry, report);
    checkWearableModels(item, registry, report);
    if (item.model !== undefined && !registry.models.has(item.model)) {
      report('items', item.id, '.model', `no model "${item.model}"`);
    }
    const scaleIssue = (cellMetres && footprintScaleIssue(registry, item, cellMetres)) ?? pileFitIssue(item, PILE_GRID);
    if (scaleIssue) {
      report('items', item.id, '.size', scaleIssue);
    }
  }
  return hasInvalidFitted;
};

/** Follows nested tables; a table that leads back to itself would roll forever. */
const findLoop = (registry: Registry, start: string): string[] | undefined => {
  const walk = (id: string, trail: string[]): string[] | undefined => {
    if (trail.includes(id)) {
      return [...trail, id];
    }
    for (const entry of registry.loot.get(id)?.entries ?? []) {
      const loop = entry.table === undefined ? undefined : walk(entry.table, [...trail, id]);
      if (loop) {
        return loop;
      }
    }
    return undefined;
  };
  const loop = walk(start, []);
  return loop?.[0] === start ? loop : undefined;
};

const checkLootEntry = (registry: Registry, table: string, entry: LootEntry, report: Report) => {
  const row = (path: string) => ({ list: 'entries', element: entry.id, path });
  if (entry.item !== undefined && !registry.items.has(entry.item)) {
    report('loot', table, row('.item'), `no item "${entry.item}"`);
  }
  if (entry.table !== undefined && !registry.loot.has(entry.table)) {
    report('loot', table, row('.table'), `no loot table "${entry.table}"`);
  }
  const packing = entry.fill === undefined ? entry.loose && '.loose' : '.fill';
  if (packing && !registry.items.get(entry.item ?? '')?.packaging) {
    report('loot', table, row(packing), 'only an entry of a packaged item is filled or loose');
  }
};

const checkLoot = (registry: Registry, report: Report) => {
  for (const table of registry.loot.values()) {
    for (const entry of table.entries) {
      checkLootEntry(registry, table.id, entry, report);
    }
    table.cartridgeOdds?.forEach(({ item }, i) => {
      if (registry.items.get(item)?.ammo === undefined) {
        report('loot', table.id, `.cartridgeOdds[${i}].item`, `"${item}" is not a cartridge`);
      }
    });
    const loop = findLoop(registry, table.id);
    if (loop) {
      report('loot', table.id, '.entries', `nested tables loop: ${loop.join(' → ')}`);
    }
  }
};

const checkSearchNoise = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const { searchNoise } = furniture;
  const sound = searchNoise && registry.sounds.get(searchNoise.sound);
  if (searchNoise && !sound) {
    report('furniture', furniture.id, '.searchNoise.sound', `no sound event "${searchNoise.sound}"`);
  } else if (searchNoise && sound && !sound.noise.enabled) {
    report('furniture', furniture.id, '.searchNoise.sound', 'search sound must emit hearing noise');
  }
};

const militaryOnly = (id: string) => `"${id}" is military loot only`;

const checkInstalledEconomy = (registry: Registry, item: ItemDef, report: Report) => {
  const economy = registry.itemEconomy.get(item.id);
  if (!economy) {
    return;
  }
  for (const usage of economy.usage) {
    for (const tier of economy.tiers) {
      const issue = lootTypeIssue(registry, item.id, { usage: [usage], tier });
      if (issue !== undefined) {
        report('itemEconomy', item.id, '', issue);
      }
    }
  }
};

const itemSupplyOutputs = (item: ItemDef): (readonly [string, string])[] => [
  ...(item.unpack ? [['.unpack.item', item.unpack.item] as const] : []),
  ...(item.serving
    ? [['.serving.food', item.serving.food] as const, ['.serving.empty', item.serving.empty] as const]
    : []),
  ...(item.disassembly?.yields ?? []).map((output, i) => [`.disassembly.yields[${i}].item`, output.item] as const),
  ...(item.salvage ?? []).map((output, i) => [`.salvage[${i}].item`, output.item] as const),
];

const checkItemEconomyRows = (registry: Registry, report: Report) => {
  for (const row of registry.itemEconomy.values()) {
    if (!registry.items.has(row.id)) {
      report('itemEconomy', row.id, '.id', `no item "${row.id}"`);
    }
  }
};

/** Military-only supply cannot be manufactured through an ordinary recipe or salvage source. */
const checkMilitaryLoot = (registry: Registry, report: Report) => {
  const military = militaryLootItems(registry);
  for (const item of registry.items.values()) {
    checkInstalledEconomy(registry, item, report);
    const outputs = itemSupplyOutputs(item);
    for (const [path, output] of military.has(item.id) ? [] : outputs) {
      if (military.has(output)) {
        report('items', item.id, path, `${militaryOnly(output)}; salvage may not yield it`);
      }
    }
  }
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind !== 'repair' && 'item' in recipe.result && military.has(recipe.result.item)) {
      report('recipes', recipe.id, '.result.item', `${militaryOnly(recipe.result.item)}; no recipe may make it`);
    }
  }
};

const checkMaterial = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const material = registry.furnitureMaterials.get(furniture.material);
  if (!material) {
    report('furniture', furniture.id, '.material', `no furniture material "${furniture.material}"`);
  } else if (furniture.door && !material.methods) {
    report('furniture', furniture.id, '.material', `door material "${material.id}" must list its forcing methods`);
  }
};

const checkBlowSounds = (registry: Registry, report: Report, section: 'furnitureMaterials' | 'blockMaterials') => {
  const materials =
    section === 'furnitureMaterials' ? registry.furnitureMaterials.values() : registry.blockMaterials.values();
  for (const material of materials) {
    for (const [result, sound] of Object.entries(material.blowSounds)) {
      if (!registry.sounds.get(sound)?.noise.enabled) {
        report(section, material.id, `.blowSounds.${result}`, 'blows need a sound that alerts hearing');
      }
    }
  }
};

const checkDoorForcing = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const { door } = furniture;
  if (!door) {
    return;
  }
  const material = registry.furnitureMaterials.get(furniture.material);
  for (const [id, method] of Object.entries(door.methods)) {
    const path = `.door.methods.${id}`;
    if (material?.methods && !material.methods.includes(id)) {
      report('furniture', furniture.id, path, `material "${material.id}" does not admit method "${id}"`);
    }
    const sound = registry.sounds.get(method.strikeSound);
    if (!sound?.noise.enabled) {
      report('furniture', furniture.id, `${path}.strikeSound`, 'forcing strikes need a sound that alerts hearing');
    }
    if (method.fuel !== undefined) {
      checkForcingFuel(registry, { furniture: furniture.id, path, method }, report);
    }
  }
};

const checkForcingFuel = (
  registry: Registry,
  at: { furniture: string; path: string; method: { quality: string; level: number; fuel?: number | undefined } },
  report: Report,
) => {
  const { method } = at;
  for (const item of registry.items.values()) {
    if ((item.tool?.qualities[method.quality] ?? 0) < method.level) {
      continue;
    }
    const capacity = smallestConsumableCapacity(registry, item);
    if (capacity === undefined) {
      report('furniture', at.furniture, `${at.path}.fuel`, `"${item.id}" meets the method but has no consumable slot`);
    } else if (capacity < method.fuel!) {
      report('furniture', at.furniture, `${at.path}.fuel`, `a full consumable for "${item.id}" cannot cover one cut`);
    }
  }
};

/** The fill of the smallest full consumable the device accepts; undefined without a consumable slot. */
const smallestConsumableCapacity = (registry: Registry, item: ItemDef): number | undefined => {
  const capacities = (item.consumableSlot?.accepts ?? []).flatMap((type) => {
    const capacity = registry.items.get(type)?.consumable?.capacity;
    return capacity === undefined ? [] : [capacity];
  });
  return capacities.length === 0 ? undefined : Math.min(...capacities);
};

const checkToolCut = (item: ItemDef, registry: Registry, report: Report) => {
  const cut = item.tool?.cut;
  if (!cut) {
    return;
  }
  if (!registry.sounds.get(cut.strikeSound)?.noise.enabled) {
    report('items', item.id, '.tool.cut.strikeSound', 'cutting strikes need a sound that alerts hearing');
  }
  const capacity = smallestConsumableCapacity(registry, item);
  const clockRatio = registry.dayCycle?.clockRatio;
  const slot = item.consumableSlot;
  if (
    slot &&
    capacity !== undefined &&
    clockRatio !== undefined &&
    capacity < slot.drainPerGameHour * cut.strikeIntervalSimSeconds * clockRatio
  ) {
    report('items', item.id, '.consumableSlot.drainPerGameHour', 'a full consumable cannot cover one cutting strike');
  }
};

const checkChargerBattery = (registry: Registry, furniture: FurnitureDef, type: string, report: Report) => {
  const charger = furniture.charger!;
  const grid = furniture.container?.pockets[charger.pocket]?.grid;
  const item = registry.items.get(type);
  if (!item?.consumable?.rechargeable) {
    report('furniture', furniture.id, '.container.accepts', `"${type}" is not rechargeable`);
  } else if (
    grid &&
    !((item.size[0] <= grid[0] && item.size[1] <= grid[1]) || (item.size[1] <= grid[0] && item.size[0] <= grid[1]))
  ) {
    report('furniture', furniture.id, '.charger.pocket', `"${type}" does not fit`);
  }
};

const checkFurnitureCharger = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const { power, charger } = furniture;
  if (charger) {
    const device = power && registry.powerDevices.get(power.device);
    const rate = device?.kind === 'consumer' ? device.demandWatts * POWER_UNITS.rate * charger.efficiency : 0;
    if (!Number.isSafeInteger(rate) || rate <= 0 || power?.light) {
      report(
        'furniture',
        furniture.id,
        '.charger',
        'needs a positive consumer with exact delivered microjoules per game millisecond and no light',
      );
    }
    checkChargerCradle(furniture, report);
    for (const type of chargerCells(furniture)) {
      checkChargerBattery(registry, furniture, type, report);
    }
  }
};

/** A charger's container is one cradle for one cell, the pocket stock furnishes into first. */
const checkChargerCradle = (furniture: FurnitureDef, report: Report) => {
  const { container, charger } = furniture;
  if (!container?.pockets[charger!.pocket]?.grid) {
    report('furniture', furniture.id, '.charger.pocket', 'needs a container pocket');
  }
  if (chargerCells(furniture).length === 0) {
    report('furniture', furniture.id, '.container.accepts', 'a charger needs the rechargeable cells it takes');
  }
  if (container?.maxCount !== 1) {
    report('furniture', furniture.id, '.container.maxCount', 'a charger charges one cell, so its container holds one');
  }
  if ((container?.pockets.length ?? 0) > 1) {
    report(
      'furniture',
      furniture.id,
      '.container.pockets',
      'a charger has one cradle, since stock furnishes into the first pocket that fits',
    );
  }
};

const checkGeneratorStart = (
  furniture: string,
  { fuelLitres, enabled }: NonNullable<FurnitureDef['power']>,
  { tank }: Extract<PowerDeviceDef, { kind: 'generator' }>,
  report: Report,
): void => {
  if (tank && fuelLitres > tank.capacityLitres) {
    report('furniture', furniture, '.power.fuelLitres', 'the starting fill is more than the tank holds');
  }
  if (enabled && fuelLitres === 0) {
    report('furniture', furniture, '.power.enabled', 'a generator with no fuel cannot start switched on');
  }
};

/** A powered workstation serves the recipes that name it and nothing else, so its power gates no tool quality. */
const checkFurnitureMachine = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  if (!isMachine(furniture)) {
    const station = furniture.workstation?.id;
    if (isMachineStation(registry, station)) {
      report('furniture', furniture.id, '.workstation.id', `"${station}" is powered elsewhere, so it needs power here`);
    }
    return;
  }
  if (registry.powerDevices.get(furniture.power!.device)?.kind !== 'consumer') {
    report('furniture', furniture.id, '.power.device', 'a powered workstation draws on a consumer');
  }
  if (Object.keys(furniture.workstation!.qualities).length > 0) {
    report('furniture', furniture.id, '.workstation.qualities', 'a powered workstation lends no tool qualities');
  }
};

/** A cold store holds food, and a served device is what keeps it cold. */
const checkFurnitureColdStore = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  if (furniture.coldFoodRate === undefined) {
    return;
  }
  if (!furniture.container) {
    report('furniture', furniture.id, '.coldFoodRate', 'a cold store needs a container');
  }
  if (registry.powerDevices.get(furniture.power?.device ?? '')?.kind !== 'consumer') {
    report('furniture', furniture.id, '.coldFoodRate', 'a cold store draws on a consumer');
  }
  if (foodRateParts(furniture.coldFoodRate) === 0) {
    report('furniture', furniture.id, '.coldFoodRate', 'the rate is below the smallest food rate');
  }
};

const checkFurnitureTurret = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const { turret, power } = furniture;
  if (!turret) {
    return;
  }
  if (registry.powerDevices.get(power?.device ?? '')?.kind !== 'consumer') {
    report('furniture', furniture.id, '.turret', 'a turret draws on a consumer');
  }
  if (power?.instruments?.kind !== 'turret') {
    report('furniture', furniture.id, '.turret', 'a turret needs a turret look for its head');
  }
  if (!registry.damageKinds.has(turret.beam.kind)) {
    report('furniture', furniture.id, '.turret.beam.kind', `no damage kind "${turret.beam.kind}"`);
  }
  const sound = registry.sounds.get(turret.beam.sound);
  if (!sound) {
    report('furniture', furniture.id, '.turret.beam.sound', `no sound event "${turret.beam.sound}"`);
  } else if (!sound.noise.enabled || sound.minIntervalSimSeconds !== 0) {
    // An interval, or two turrets firing at once, would swallow a shot.
    report('furniture', furniture.id, '.turret.beam.sound', 'every shot must play and make noise');
  }
  if (turret.lockSound !== undefined && !registry.sounds.has(turret.lockSound)) {
    report('furniture', furniture.id, '.turret.lockSound', `no sound event "${turret.lockSound}"`);
  }
  if (turret.pivot.some((value, axis) => value > furniture.size[axis]!)) {
    report('furniture', furniture.id, '.turret.pivot', 'must stay within the furniture size');
  }
  // A gun that swung out of its piece could look from past a wall.
  const reach = Math.abs(turret.trunnionRightBlocks);
  if ([0, 2].some((axis) => turret.pivot[axis]! < reach || turret.pivot[axis]! + reach > furniture.size[axis]!)) {
    report('furniture', furniture.id, '.turret.trunnionRightBlocks', 'must stay within the furniture size all round');
  }
  // It is cover, and nothing finds a piece in a cell that is not its own. A box flush with a face may round past it.
  const outside = restingGunhouse(furniture).some(({ position, size }) =>
    position.some((from, axis) => from < -1e-9 || from + size[axis]! > furniture.size[axis]! + 1e-9),
  );
  if (outside) {
    report(
      'furniture',
      furniture.id,
      '.power.instruments.yoke',
      'must stay within the furniture size as the head rests',
    );
  }
};

const checkFurniturePower = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  checkFurnitureMachine(registry, furniture, report);
  checkFurnitureTurret(registry, furniture, report);
  checkFurnitureColdStore(registry, furniture, report);
  checkFurnitureCharger(registry, furniture, report);
  for (const { path, message } of powerInstrumentIssues(registry, furniture)) {
    report('furniture', furniture.id, path, message);
  }
  const { power } = furniture;
  if (!power) {
    return;
  }
  const device = registry.powerDevices.get(power.device);
  if (!device) {
    report('furniture', furniture.id, '.power.device', `no power device "${power.device}"`);
  } else if (device.kind !== 'generator' && power.fuelLitres !== 0) {
    report('furniture', furniture.id, '.power.fuelLitres', 'only a generator holds fuel');
  }
  if (device?.kind === 'generator') {
    checkGeneratorStart(furniture.id, power, device, report);
  }
  if (device && (device.kind === 'generator' && device.tank !== undefined) !== (power.filler !== undefined)) {
    report('furniture', furniture.id, '.power.filler', 'a generator tank and a filler come together');
  }
  if (power.light && device?.kind !== 'consumer') {
    report('furniture', furniture.id, '.power.light', 'a light must be a consumer');
  }
  if (device?.kind === 'consumer' && device.shock && !furniture.fence) {
    report('furniture', furniture.id, '.power.device', `"${device.id}" shocks only from a piece marked fence`);
  }
};

const checkBoardingRecovery = (registry: Registry, qualities: RecoveryQualitySets, report: Report) => {
  for (const boarding of registry.boardings.values()) {
    if (boarding.takeApart) {
      checkRecoveryWork(
        { section: 'boardings', id: boarding.id, path: '.takeApart', work: boarding.takeApart },
        registry,
        qualities,
        report,
      );
    }
  }
};

const checkSeeThroughDoor = ({ id, seeThrough, door, shape }: FurnitureDef, report: Report) => {
  if (seeThrough && door && !shape && !door.detail) {
    report('furniture', id, '.shape', 'a see-through door draws only its shape or door detail');
  }
};

const checkFurniture = (registry: Registry, report: Report) => {
  const cellMetres = claimed(registry.inventory, 'player')?.cellMetres;
  checkBlowSounds(registry, report, 'furnitureMaterials');
  const qualities = declaredQualitySets(registry);
  for (const furniture of registry.furniture.values()) {
    if (liftableFurniture(furniture) && furniture.massKg === undefined) {
      report('furniture', furniture.id, '.massKg', 'liftable furniture needs an estimated mass');
    }
    checkFurniturePower(registry, furniture, report);
    checkFurnitureHeat(registry, furniture, report);
    checkFurnitureProcessor(furniture, report);
    if (furniture.container) {
      checkContainerWidth({ section: 'furniture', id: furniture.id, container: furniture.container, registry, report });
      checkSlotPockets({ section: 'furniture', id: furniture.id, container: furniture.container, registry, report });
    }
    furniture.container?.pockets.forEach(({ grid }, index) => {
      const issue = cellMetres && grid && pocketScaleIssue(furniture, grid, cellMetres);
      if (issue) {
        report('furniture', furniture.id, `.container.pockets[${index}].grid`, issue);
      }
    });
    checkSearchNoise(registry, furniture, report);
    checkMaterial(registry, furniture, report);
    checkDoorForcing(registry, furniture, report);
    checkSeeThroughDoor(furniture, report);
    if (furniture.window) {
      const shards = registry.items.get(furniture.window.shards.item);
      if (shards?.groundHazard !== 'sharp') {
        report('furniture', furniture.id, '.window.shards.item', 'pane shards need a sharp ground-hazard item');
      }
    }
    const takeApart = furniture.takeApart?.yield;
    if (takeApart) {
      checkRecoveryWork(
        { section: 'furniture', id: furniture.id, path: '.takeApart.yield', work: takeApart },
        registry,
        qualities,
        report,
      );
    }
    furniture.ruin?.debris.forEach(({ item }, index) => {
      if (!registry.items.has(item)) {
        report('furniture', furniture.id, `.ruin.debris[${index}].item`, `no item "${item}"`);
      }
    });
    checkCorpse(registry, furniture, report);
  }
  checkBoardingRecovery(registry, qualities, report);
};

const checkCorpse = (registry: Registry, furniture: FurnitureDef, report: Report) => {
  const { corpse } = furniture;
  if (!corpse) {
    return;
  }
  const figure = registry.figures.get(corpse.figure);
  if (!figure) {
    report('furniture', furniture.id, '.corpse.figure', `no figure "${corpse.figure}"`);
  }
  const worn: Record<string, { type: string }> = {};
  for (const type of corpse.worn) {
    const item = { type };
    const slot = registry.items.has(type) ? wornSlotOf(registry, item) : undefined;
    if (!slot || worn[slot]) {
      report('furniture', furniture.id, '.corpse.worn', `invalid or overlapping garment "${type}"`);
    } else {
      worn[slot] = item;
    }
  }
  try {
    validateWornState(registry, worn);
  } catch (error) {
    report('furniture', furniture.id, '.corpse.worn', error instanceof Error ? error.message : String(error));
  }
};

type PaletteThing = Exclude<TemplateDef['palette'][string], string>;

const checkPaletteObjectRefs = (registry: Registry, entry: PaletteThing): [string, string][] => {
  const found: [string, string][] = [];
  const furniture = entry.furniture === undefined ? undefined : registry.furniture.get(entry.furniture);
  if (entry.lock && furniture && !furniture.door) {
    found.push(['.lock', 'only a door can have a lock']);
  }
  if (entry.fixed && furniture?.cover) {
    found.push(['.fixed', 'a cover must be liftable, so it cannot be fitted']);
  }
  const boarding = entry.boarding && registry.boardings.get(entry.boarding.type);
  if (entry.boarding && !boarding) {
    found.push(['.boarding.type', `no boarding "${entry.boarding.type}"`]);
  }
  if (boarding && furniture && !boardingFits(furniture, boarding)) {
    found.push(['.boarding', `boarding "${boarding.id}" fits a ${boarding.fits}, not this piece`]);
  }
  if (entry.spawn !== undefined && !registry.actors.has(entry.spawn)) {
    found.push(['.spawn', `no actor type "${entry.spawn}"`]);
  }
  return found;
};

const paletteLootIssues = (
  registry: Registry,
  furniture: FurnitureDef | undefined,
  table: string | undefined,
): [string, string][] => {
  if (table === undefined) {
    return [];
  }
  const found: [string, string][] = [];
  if (!registry.loot.has(table)) {
    found.push(['.loot', `no loot table "${table}"`]);
  }
  if (furniture && furniture.container === undefined) {
    found.push(['.loot', 'has loot but no container to put it in']);
  }
  const misfit = furniture?.container && rolledFitIssue(registry, furniture, table);
  if (misfit) {
    found.push(['.loot', misfit]);
  }
  return found;
};

const checkPaletteThing = (registry: Registry, template: TemplateDef, char: string, entry: PaletteThing) => {
  const found: [string, string][] = [];
  const furniture = entry.furniture === undefined ? undefined : registry.furniture.get(entry.furniture);
  if (entry.furniture !== undefined && !furniture) {
    found.push(['.furniture', `no furniture "${entry.furniture}"`]);
  }
  const pieces = furniture && findPieces(template, char, pieceSize(furniture.size, entry.facing ?? 'n', entry.tip));
  if (pieces?.problem) {
    found.push(['.furniture', pieces.problem]);
  }
  // A wide wall mount needs its wall behind every cell, not only behind its anchor.
  const cells = furniture ? [...cellsOf(pieceSize(furniture.size, entry.facing ?? 'n', entry.tip))] : [];
  found.push(
    ...mountIssues(
      registry,
      template,
      entry,
      (pieces?.anchors ?? []).flatMap(([x, y, z]) =>
        cells.map(([dx, dy, dz]): [number, number, number] => [x + dx, y + dy, z + dz]),
      ),
    ),
  );
  appendAll(found, paletteLootIssues(registry, furniture, entry.loot));
  appendAll(found, checkPaletteObjectRefs(registry, entry));
  if (entry.vehicle) {
    appendAll(found, paletteVehicleIssues(registry, template, char, entry.vehicle));
  }
  return found;
};

const solidTemplateBlock = (
  registry: Registry,
  template: TemplateDef,
  char: string | undefined,
): string | undefined => {
  const id = char === undefined ? undefined : template.palette[char];
  if (typeof id !== 'string') {
    return undefined;
  }
  const index = registry.blockIds.get(id);
  return index !== undefined && registry.blocks[index]?.solid ? id : undefined;
};

const mountIssues = (
  registry: Registry,
  template: TemplateDef,
  entry: PaletteThing,
  cells: readonly (readonly [number, number, number])[],
): [string, string][] => {
  const mount = entry.furniture === undefined ? undefined : registry.furniture.get(entry.furniture)?.mount;
  if (mount === 'wall') {
    return wallMountIssues(registry, template, entry, cells);
  }
  return mount === 'ceiling' ? ceilingMountIssues(registry, template, cells) : [];
};

const wallMountIssues = (
  registry: Registry,
  template: TemplateDef,
  entry: PaletteThing,
  cells: readonly (readonly [number, number, number])[],
): [string, string][] => {
  const back: Record<NonNullable<PaletteThing['facing']>, readonly [number, number]> = {
    n: [0, 1],
    e: [-1, 0],
    s: [0, -1],
    w: [1, 0],
  };
  const [dx, dz] = back[entry.facing ?? 'n'];
  return cells.flatMap(([x, y, z]): [string, string][] =>
    solidTemplateBlock(registry, template, [...(template.layers[y]?.[z + dz] ?? '')][x + dx])
      ? []
      : [['.furniture', `wall mount at [${x}, ${y}, ${z}] needs a solid block behind its back face`]],
  );
};

const ceilingMountIssues = (
  registry: Registry,
  template: TemplateDef,
  cells: readonly (readonly [number, number, number])[],
): [string, string][] =>
  cells.flatMap(([x, y, z]): [string, string][] =>
    solidTemplateBlock(registry, template, [...(template.layers[y + 1]?.[z] ?? '')][x])
      ? []
      : [['.furniture', `ceiling mount at [${x}, ${y}, ${z}] needs a solid block above it`]],
  );

const boundaryWallAt = (
  registry: Registry,
  template: TemplateDef,
  y: number,
  { x, z }: { x: number; z: number },
): string | null => {
  const [width, , depth] = template.size;
  if (x !== 0 && z !== 0 && x !== width - 1 && z !== depth - 1) {
    return null;
  }
  const row = template.layers[y]?.[z] ?? '';
  if (template.palette[row[x] ?? ''] !== 'air') {
    return null;
  }
  const wall = solidTemplateBlock(registry, template, template.layers[y - 1]?.[z]?.[x]);
  return wall && wall === solidTemplateBlock(registry, template, template.layers[y + 1]?.[z]?.[x]) ? wall : null;
};

const exteriorWallCourses = (registry: Registry, template: TemplateDef, y: number): Set<string> => {
  const [width, , depth] = template.size;
  const walls = new Set<string>();
  for (let z = 0; z < depth; z += 1) {
    for (let x = 0; x < width; x += 1) {
      const wall = boundaryWallAt(registry, template, y, { x, z });
      if (wall) {
        walls.add(wall);
      }
    }
  }
  return walls;
};

const interiorSolidBlocks = (registry: Registry, template: TemplateDef, y: number): Set<string> => {
  const [width, , depth] = template.size;
  const blocks = new Set<string>();
  for (let z = 1; z < depth - 1; z += 1) {
    const row = template.layers[y]?.[z] ?? '';
    for (let x = 1; x < width - 1; x += 1) {
      const block = solidTemplateBlock(registry, template, row[x]);
      if (block) {
        blocks.add(block);
      }
    }
  }
  return blocks;
};

const floorCourseWallGap = (registry: Registry, template: TemplateDef, y: number): string | null => {
  const wallCourses = exteriorWallCourses(registry, template, y);
  if (wallCourses.size === 0) {
    return null;
  }
  const floorBlocks = interiorSolidBlocks(registry, template, y);
  for (const wall of wallCourses) {
    if ([...floorBlocks].some((block) => block !== wall)) {
      return wall;
    }
  }
  return null;
};

const floorCourseWallIssues = (registry: Registry, template: TemplateDef): [string, string][] => {
  const issues: [string, string][] = [];
  for (let y = 1; y < template.layers.length - 1; y += 1) {
    const wall = floorCourseWallGap(registry, template, y);
    if (wall) {
      issues.push([`.layers[${y}]`, `has an open exterior cell between matching "${wall}" wall courses`]);
    }
  }
  return issues;
};

/** What the game needs of a template: it compiles, and its stock resolves. */
const checkTemplateSpace = (registry: Registry, template: TemplateDef, report: Report) => {
  if (!templateResolves(registry, template)) {
    return;
  }
  let compiled: ReturnType<typeof compileTemplate>;
  try {
    compiled = compileTemplate(registry, template);
  } catch (error) {
    report('templates', template.id, '.ownership', error instanceof Error ? error.message : String(error));
    return;
  }
  for (const [path, message] of templateStockIssues(registry, compiled)) {
    report('templates', template.id, path, message);
  }
};

/**
 * Whether a template's walls, doors, ground loot, spawns and declared access fit its geometry. A template that does
 * not resolve or compile is left to `checkTemplateSpace`.
 */
const templateFitIssues = (
  registry: Registry,
  templates: readonly TemplateDef[],
): { section: 'templates'; id: string; path: string; message: string }[] =>
  templates.flatMap((template) => {
    const issues = floorCourseWallIssues(registry, template);
    const compiled = compiledIfSound(registry, template);
    if (compiled) {
      issues.push(
        ...templateDoorIssues(registry, compiled),
        ...templateGroundLootIssues(registry, compiled),
        ...templateSpawnClearanceIssues(registry, compiled),
        ...templateSpillIssues(registry, compiled),
        ...templateSpatialIssues(registry, compiled),
      );
      // A declared way attaches at a front-edge opening, so one with none draws nothing and hides a mistake.
      if (compiled.access?.approach && !templateFrontOpening(registry, compiled)) {
        issues.push([
          '.access.approach',
          'declares a way but the entrance reaches no ground-storey opening on the front edge',
        ]);
      }
    }
    return issues.map(([path, message]) => ({ section: 'templates' as const, id: template.id, path, message }));
  });

const compiledIfSound = (registry: Registry, template: TemplateDef): ReturnType<typeof compileTemplate> | undefined => {
  if (!templateResolves(registry, template)) {
    return undefined;
  }
  try {
    return compileTemplate(registry, template);
  } catch {
    return undefined;
  }
};

const checkTemplates = (registry: Registry, report: Report) => {
  for (const template of registry.templates.values()) {
    checkTemplatePalette(registry, template, report);
    const approach = template.access?.approach;
    if (approach && !registry.blockIds.has(approach.surface)) {
      report('templates', template.id, '.access.approach.surface', `no block "${approach.surface}"`);
    }
    checkTemplateSpace(registry, template, report);
  }
};

const checkTemplatePalette = (registry: Registry, template: TemplateDef, report: Report): void => {
  for (const [char, entry] of Object.entries(template.palette)) {
    const at = `.palette["${char}"]`;
    if (typeof entry !== 'string') {
      for (const [path, message] of checkPaletteThing(registry, template, char, entry)) {
        report('templates', template.id, `${at}${path}`, message);
      }
    } else if (!registry.blockIds.has(entry)) {
      report('templates', template.id, at, `no block "${entry}"`);
    }
  }
};

/** Named window times mean something only against a day cycle, and a window's ends must differ once resolved. */
const checkSpawnWindows = (registry: Registry, report: Report) => {
  const { dayCycle } = registry;
  const check = (spawnWindow: SpawnTimeWindow | undefined, locate: (message: string) => void) => {
    if (spawnWindow === undefined) {
      return;
    }
    const { fromGameTimeOfDay: from, toGameTimeOfDay: to } = spawnWindow;
    if (dayCycle === undefined) {
      if (typeof from === 'string' || typeof to === 'string') {
        locate('a named spawn time needs a day cycle');
      }
    } else if (to !== undefined && resolveSpawnTime(dayCycle, from) === resolveSpawnTime(dayCycle, to)) {
      locate('from and to must differ');
    }
  };
  for (const template of registry.templates.values()) {
    for (const [char, entry] of Object.entries(template.palette)) {
      if (typeof entry !== 'string') {
        check(entry.window, (message) => report('templates', template.id, `.palette["${char}"].window`, message));
      }
    }
  }
  for (const layout of registry.layouts.values()) {
    layout.actors?.forEach((spawn, index) => {
      check(spawn.window, (message) => report('layouts', layout.id, `.actors[${index}].window`, message));
    });
  }
};

const checkSiteGeneration = (registry: Registry, report: Report) => {
  for (const entry of registry.siteGeneration.values()) {
    const { terrain, trees, ...single } = entry.palette;
    const blocks: [string, string][] = [
      ...Object.entries(terrain).map(([key, name]): [string, string] => [`.palette.terrain.${key}`, name]),
      ...Object.entries(trees).map(([key, name]): [string, string] => [`.palette.trees.${key}`, name]),
      ...Object.entries(single).map(([key, name]): [string, string] => [`.palette.${key}`, name]),
    ];
    for (const [path, name] of blocks) {
      if (!registry.blockIds.has(name)) {
        report('siteGeneration', entry.id, path, `no block "${name}"`);
      }
    }
    const water = registry.blockIds.get(terrain.water);
    if (water !== undefined && !registry.blocks[water]?.liquid) {
      report('siteGeneration', entry.id, '.palette.terrain.water', `block "${terrain.water}" is not liquid`);
    }
    checkCoverProfiles(registry, entry, report);
  }
};

type SiteGenerationEntry = Registry['siteGeneration'] extends ReadonlyMap<string, infer Entry> ? Entry : never;

type MixBlock = Pick<BlockDef, 'id' | 'solid' | 'liquid' | 'strut' | 'rampLength' | 'slopesFrom'>;

/**
 * Why a mix block would change the ground's walking, or undefined where it does not. A slope reads solidity, shape and
 * ramp length from each block; ground that takes only its own block's slopes reads the block's identity too, which a
 * different block cannot keep.
 */
const mixWalkingProblem = (block: MixBlock, ground: MixBlock): string | undefined => {
  const shape = ({ solid, liquid, strut }: MixBlock) => JSON.stringify([solid, liquid ?? false, strut ?? null]);
  if (block.solid !== true) {
    return 'must be solid, as walkable ground is';
  }
  if (shape(block) !== shape(ground)) {
    return `must be shaped as the class surface "${ground.id}" is`;
  }
  // An omitted ramp length is a hard block's, the same as a stated zero (`checkRampLength`).
  if ((block.rampLength ?? 0) !== (ground.rampLength ?? 0) || block.slopesFrom !== ground.slopesFrom) {
    return `must ease rises as the class surface "${ground.id}" does`;
  }
  if (ground.slopesFrom === 'own' && block.id !== ground.id) {
    return `cannot stand in for "${ground.id}", whose slopes come only from its own block`;
  }
  return undefined;
};

/** A mix's surfaces exist and keep the class surface's walking, so the mix never changes walkable ground. */
const checkMixSurfaces = (
  registry: Registry,
  entry: SiteGenerationEntry,
  [id, profile]: [string, SiteGenerationEntry['vegetation']['regionProfiles'][string]],
  report: Report,
) => {
  const { mix } = profile;
  const path = `.vegetation.regionProfiles.${id}`;
  const ground = registry.blocks[registry.blockIds.get(profile.surface ?? '') ?? -1];
  if (mix && !ground) {
    report('siteGeneration', entry.id, `${path}.surface`, 'a mix lies on the class surface; name one');
  }
  const surfaces = mix
    ? [
        ...mix.layers.map(({ surface }, index) => [`.layers[${index}].surface`, surface] as const),
        ['.fallback', mix.fallback] as const,
      ]
    : [];
  for (const [field, surface] of surfaces) {
    const block = registry.blocks[registry.blockIds.get(surface) ?? -1];
    if (!block) {
      report('siteGeneration', entry.id, `${path}.mix${field}`, `no block "${surface}"`);
    } else if (ground) {
      const problem = mixWalkingProblem(block, ground);
      if (problem) {
        report('siteGeneration', entry.id, `${path}.mix${field}`, `"${surface}" ${problem}`);
      }
    }
  }
};

const checkCoverProfiles = (registry: Registry, entry: SiteGenerationEntry, report: Report) => {
  const { regionProfiles, knobs } = entry.vegetation;
  for (const [id, profile] of Object.entries(regionProfiles)) {
    const path = `.vegetation.regionProfiles.${id}`;
    checkMixSurfaces(registry, entry, [id, profile], report);
    if (profile.knobs && !profile.mix) {
      report('siteGeneration', entry.id, `${path}.knobs`, 'knobs thin with the depth a mix measures; add a mix');
    }
    for (const shape of profile.knobs?.shapes ?? []) {
      if (!knobs?.shapes[shape]) {
        report('siteGeneration', entry.id, `${path}.knobs.shapes`, `no knob shape "${shape}"`);
      }
    }
  }
};

const checkSeveredItems = (registry: Registry, actor: ActorDef, report: Report) => {
  for (const [bone, parts] of Object.entries(actor.severedItems ?? {})) {
    parts.forEach(({ item }, index) => {
      if (!registry.items.has(item)) {
        report('actors', actor.id, `.severedItems.${bone}[${index}].item`, `no item "${item}"`);
      }
    });
  }
};

const checkActorFigure = (actor: ActorDef, report: Report): void => {
  if (actor.figure !== undefined && FIGURE_VARIANTS[actor.figure].bodyPlan !== actor.model) {
    report('actors', actor.id, '.figure', 'figure variant anatomy must match the body plan');
  }
};

/** The content that admits built figures; a whole registry is one. */
interface ActorFigureContent {
  readonly actors: ReadonlyMap<
    string,
    Pick<
      ActorDef,
      | 'id'
      | 'model'
      | 'figure'
      | 'bodyScale'
      | 'spawnEnvelope'
      | 'figureSeeds'
      | 'shadowCapsules'
      | 'regions'
      | 'deathFall'
      | 'severedItems'
      | 'wearSlots'
      | 'figureOf'
    >
  >;
  readonly figures: ReadonlyMap<string, unknown>;
  readonly actorFigures: ReadonlyMap<string, ActorFigureDef>;
}

interface ActorFigureIssue {
  readonly section: 'actors' | 'actorFigures';
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

/** A fused mass's body keys its regions per member; its type keys them once for every member. */
const FUSED_MEMBER_PREFIX = /^member\.\d+\./;
const typeRegionKey = (bodyRegion: string): string => bodyRegion.replace(FUSED_MEMBER_PREFIX, 'member.');

/** A `baked` death fall needs the death pair its figure plays; other falls never read one. */
const bakesDeathFall = (clips: ActorClips): boolean => {
  const death = clips.standing?.death;
  return death !== undefined && 'forward' in death;
};

/**
 * Every cut point leaves its item, so a cut never takes a part the player cannot pick up, and one for each set of cut
 * points below it already gone, so no mass is carried twice. A fused mass is cut by member rather than at its bones, so
 * its members leave none, and a type that declares no severed items has no parts to leave.
 */
const severedItemIssues = (
  type: Pick<ActorDef, 'id' | 'model' | 'severedItems'>,
  body: ActorBody,
): [string, string][] => {
  const items = type.severedItems;
  if (items === null) {
    return [];
  }
  const issues: [string, string][] = [];
  const bones = bodySkeleton(body);
  const cuts = type.model === 'fused-mass' ? [] : severableParts(bones);
  const listed = Object.keys(items);
  if (cuts.length !== listed.length || cuts.some((bone) => !Object.hasOwn(items, bone))) {
    issues.push(['.body.bones', `cut points must be the severed item keys of actor type "${type.id}"`]);
  }
  const key = (gone: readonly string[]) => [...gone].sort().join(' ');
  for (const bone of cuts.filter((cut) => Object.hasOwn(items, cut))) {
    const wanted = remnantCuts(bones, bone).map(key).sort();
    const given = items[bone]!.map(({ without }) => key(without)).sort();
    if (wanted.length !== given.length || wanted.some((gone, index) => gone !== given[index])) {
      issues.push([
        '.body.bones',
        `cut point "${bone}" needs one severed item of actor type "${type.id}" per set of cut points below it already gone`,
      ]);
    }
  }
  return issues;
};

const figureTypeIssues = (
  type: Pick<
    ActorDef,
    'id' | 'model' | 'figure' | 'bodyScale' | 'spawnEnvelope' | 'regions' | 'severedItems' | 'shadowCapsules'
  >,
  body: ActorBody,
): [string, string][] => {
  const issues: [string, string][] = [];
  for (const capsule of type.shadowCapsules) {
    if (!body.bones.some((bone) => bone.id === capsule.bone)) {
      issues.push(['.shadowCapsules', `unknown capsule bone "${capsule.bone}" for actor type "${type.id}"`]);
    }
  }
  if (body.model !== figureVariantOf(type)) {
    issues.push(['.body.model', `must be the figure variant of actor type "${type.id}"`]);
  }
  const bodyRegions = new Set(Object.keys(body.regions ?? {}).map(typeRegionKey));
  const typeRegions = Object.keys(type.regions);
  if (bodyRegions.size !== typeRegions.length || typeRegions.some((region) => !bodyRegions.has(region))) {
    issues.push(['.body.regions', `region keys must match actor type "${type.id}"`]);
  }
  appendAll(issues, severedItemIssues(type, body));
  if (type.model === 'fused-mass' && body.scale !== type.bodyScale) {
    issues.push(['.body.scale', `must equal the bodyScale of actor type "${type.id}"`]);
  }
  if (type.model === 'fused-mass' && body.bounds && body.originOffset) {
    // At a block size of one metre the envelope is in metres, the content field's unit.
    const built = fusedMassCollisionEnvelope({ bounds: body.bounds, originOffset: body.originOffset }, 1);
    const authored = type.spawnEnvelope;
    if (
      authored?.halfWidthMetres !== built.halfWidth ||
      authored.halfDepthMetres !== built.halfDepth ||
      authored.heightMetres !== built.height
    ) {
      issues.push([
        '.body.bounds',
        `must give the spawnEnvelope of actor type "${type.id}" (${built.halfWidth}, ${built.halfDepth}, ${built.height} m)`,
      ]);
    }
  }
  return issues;
};

/** Why a borrowing type's `figureOf` names no figures: its lender must be an actor type that draws its own. */
const figureLenderIssue = (
  actors: ActorFigureContent['actors'],
  type: Pick<ActorDef, 'figureOf'>,
): string | undefined => {
  if (type.figureOf === undefined) {
    return undefined;
  }
  const lender = actors.get(type.figureOf);
  if (!lender) {
    return `no actor type "${type.figureOf}"`;
  }
  return lender.figureOf === undefined
    ? undefined
    : `actor type "${lender.id}" borrows its own figures; figureOf takes one level`;
};

/**
 * Built figure rows admit when every seed an actor type draws has one, a borrowing type's from its lender, the fused mass's fixed seed included, and each
 * row's key names an actor type, or an authored figure such as the player's. The browser has no figure bytes, so
 * `actorFigureFileIssues` checks them in Node.
 */
export const actorFigureIssues = (content: ActorFigureContent): ActorFigureIssue[] => {
  const issues: ActorFigureIssue[] = [];
  for (const id of content.actorFigures.keys()) {
    const type = actorFigureKeyParts(id)?.type ?? id;
    if (!(content.actors.has(type) || content.figures.has(type))) {
      issues.push({ section: 'actorFigures', id, path: '.id', message: `no actor type or figure "${type}"` });
    }
  }
  for (const type of content.actors.values()) {
    const lender = figureLenderIssue(content.actors, type);
    if (lender) {
      issues.push({ section: 'actors', id: type.id, path: '.figureOf', message: lender });
      continue;
    }
    const seeds = type.model === 'fused-mass' ? [FUSED_MASS_FIGURE_SEED] : (type.figureSeeds ?? []);
    seeds.forEach((seed, i) => {
      const key = actorFigureKey(actorFigureOwner(type), seed);
      if (!content.actorFigures.has(key)) {
        const path = type.model === 'fused-mass' ? '.model' : `.figureSeeds[${i}]`;
        issues.push({ section: 'actors', id: type.id, path, message: `no actor figure "${key}"` });
      }
    });
  }
  return issues;
};

/** One figure row's parsed body and clips, or its schema issues when either file fails its schema. */
const parseFigureFiles = (
  id: string,
  bodyData: unknown,
  clipsData: unknown,
): { readonly issues: ActorFigureIssue[] } | { readonly body: ActorBody; readonly clips: ActorClips } => {
  const body = safeParse(ActorBodySchema, bodyData);
  const clips = safeParse(ActorClipsSchema, clipsData);
  if (body.success && clips.success) {
    return { body: body.output, clips: clips.output };
  }
  return {
    issues: [
      ...(body.success ? [] : schemaIssues('.body', body.issues)),
      ...(clips.success ? [] : schemaIssues('.clips', clips.issues)),
    ].map(({ source, path, message }) => ({
      section: 'actorFigures' as const,
      id,
      path: path ? `${source}.${path}` : source,
      message,
    })),
  };
};

const wearFrameIssues = (
  type: Pick<ActorDef, 'id' | 'wearSlots'>,
  body: ActorBody,
  slots: Registry['wearSlots'] | undefined,
): [string, string][] => {
  const issues: [string, string][] = [];
  if (!slots) {
    return issues;
  }
  for (const slot of type.wearSlots) {
    for (const [frame, fit] of Object.entries(slots.get(slot)?.crowdFit ?? {})) {
      if (!actorWearFrame(body, fit)) {
        issues.push(['.body.bones', `actor type "${type.id}" cannot fit ${slot}/${frame}`]);
      }
    }
  }
  return issues;
};

/** What one actor type that draws a built body disagrees with in that body and its clips. */
const drawingTypeIssues = (
  type: ActorFigureContent['actors'] extends ReadonlyMap<string, infer T> ? T : never,
  body: ActorBody,
  clips: ActorClips,
): [string, string][] => {
  const issues = figureTypeIssues(type, body);
  if (crawlsAfterLegLoss(body) && clips.crawling === undefined) {
    issues.push(['.clips.crawling', `actor type "${type.id}" crawls after losing a leg and needs a crawling set`]);
  }
  if (type.deathFall === 'baked' && !bakesDeathFall(clips)) {
    issues.push([
      '.clips.standing.death',
      `actor type "${type.id}" falls by its baked death fall and needs a death pair`,
    ]);
  }
  return issues;
};

/**
 * What one figure row's body and clips, parsed from the files it names, disagree with: their schemas, the row's key,
 * the body's clips and every actor type that draws it.
 */
export const actorFigureFileIssues = (
  content: Pick<ActorFigureContent, 'actors' | 'figures'> & Partial<Pick<Registry, 'wearSlots'>>,
  id: string,
  bodyData: unknown,
  clipsData: unknown,
): ActorFigureIssue[] => {
  const parsed = parseFigureFiles(id, bodyData, clipsData);
  if ('issues' in parsed) {
    return parsed.issues;
  }
  const { body, clips } = parsed;
  const issues: ActorFigureIssue[] = [];
  const report = (path: string, message: string) => issues.push({ section: 'actorFigures', id, path, message });
  if (id !== actorFigureKey(body.type, body.seed)) {
    report('.id', 'must be the body type and seed as "type.seed"');
  }
  for (const message of actorClipIssues(body, clips)) {
    report('.clips', message);
  }
  if (!(content.actors.has(body.type) || content.figures.has(body.type))) {
    report('.body.type', `no actor type or figure "${body.type}"`);
  }
  // The owner and every type borrowing its figures draw this body, so each must agree with it.
  for (const type of content.actors.values()) {
    if (actorFigureOwner(type) === body.type) {
      for (const [path, message] of wearFrameIssues(type, body, content.wearSlots)) {
        report(path, message);
      }
      for (const [path, message] of drawingTypeIssues(type, body, clips)) {
        report(path, message);
      }
    }
  }
  return issues;
};

const checkActorFigures = (registry: Registry, report: Report) => {
  for (const { section, id, path, message } of actorFigureIssues(registry)) {
    report(section, id, path, message);
  }
};

/** A move, pounce or bash strike names a body strike of its own, never the player's fists claimant. */
const checkActorStrikes = (registry: Registry, actor: ActorDef, report: Report): void => {
  const check = (path: string, id: string): void => {
    const meleeClass = registry.meleeClasses.get(id);
    if (!meleeClass?.body) {
      report('actors', actor.id, path, `no body strike "${id}"`);
    } else if (meleeClass.capability === 'unarmed') {
      report('actors', actor.id, path, `"${id}" is the player's fists; an actor strikes with its own body`);
    }
  };
  actor.attack?.moves.forEach((move, i) => {
    check(`.attack.moves[${i}].strike`, move.strike);
  });
  actor.pounce?.moves.forEach((move, i) => {
    check(`.pounce.moves[${i}].strike`, move.strike);
  });
  if (actor.bashStrike !== undefined) {
    check('.bashStrike', actor.bashStrike);
  }
};

const checkActorCapsules = (registry: Registry, actor: ActorDef, report: Report): void => {
  const capsuleBudget = claimed(registry.senses, 'player')?.light.capsuleShadow.capsulesPerMob;
  if (capsuleBudget !== undefined && actor.shadowCapsules.length > capsuleBudget) {
    report(
      'actors',
      actor.id,
      '.shadowCapsules',
      `actor type "${actor.id}" has ${actor.shadowCapsules.length} shadow capsules, exceeding capsulesPerMob ${capsuleBudget}`,
    );
  }
};

const checkActors = (registry: Registry, report: Report) => {
  const qualities = new Set([...registry.items.values()].flatMap((item) => Object.keys(item.tool?.qualities ?? {})));
  for (const actor of registry.actors.values()) {
    checkSeveredItems(registry, actor, report);
    checkActorFigure(actor, report);
    checkActorCapsules(registry, actor, report);
    if (actor.footstepSound !== undefined && !registry.soundFamilies.has(actor.footstepSound)) {
      report('actors', actor.id, '.footstepSound', `no sound family "${actor.footstepSound}"`);
    }
    if (actor.loot !== undefined && !registry.loot.has(actor.loot)) {
      report('actors', actor.id, '.loot', `no loot table "${actor.loot}"`);
    }
    checkActorStrikes(registry, actor, report);
    const quality = actor.downed?.dismember.quality;
    if (quality !== undefined && !qualities.has(quality)) {
      report('actors', actor.id, '.downed.dismember.quality', `no tool quality "${quality}"`);
    }
    for (const key of ['idle', 'alert', 'attack', 'hurt'] as const) {
      const event = actor.sounds[key];
      if (!registry.sounds.has(event)) {
        report('actors', actor.id, `.sounds.${key}`, `no sound event "${event}"`);
      }
    }
  }
};

const checkRepairDestination = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  const repair = recipe.repair!;
  if (repair.entity !== undefined && !registry.furniture.has(repair.entity)) {
    report('recipes', recipe.id, '.repair.entity', `no furniture "${repair.entity}"`);
  }
  const block = repair.block === undefined ? undefined : registry.blockIds.get(repair.block);
  if (repair.block !== undefined && (block === undefined || !registry.blocks[block]!.solid)) {
    report('recipes', recipe.id, '.repair.block', `no solid block "${repair.block}"`);
  }
  if (repair.entity !== undefined && repair.block !== undefined) {
    report('recipes', recipe.id, '.repair', 'a repair names one world target, not both an entity and a block');
  }
  if (repair.entity === undefined && repair.block === undefined && repair.amount > 1) {
    report('recipes', recipe.id, '.repair.amount', 'item repair must be at most 1');
  }
  if (recipe.activation && (repair.entity !== undefined || repair.block !== undefined)) {
    report('recipes', recipe.id, '.activation', 'held sharpening needs an item target');
  }
};

/**
 * A processor that runs on its own firebox has that pocket beside the chamber. Both are named, for the player to tell
 * them apart, and the container sets no limit over both, so fuel never takes the room or weight the chamber needs.
 */
const checkFedProcessor = (furniture: FurnitureDef, report: Report) => {
  const { processor, heatSource, container } = furniture;
  if (heatSource!.pocket === processor!.pocket) {
    report('furniture', furniture.id, '.heatSource.pocket', 'the firebox and the chamber are different pockets');
  }
  if (container?.pockets.some((pocket) => pocket.name === undefined)) {
    report('furniture', furniture.id, '.container.pockets', 'a fed processor names its chamber and its firebox');
  }
  for (const limit of ['accepts', 'maxCount', 'maxMassGrams', 'maxVolumeCm3'] as const) {
    if (container?.[limit] !== undefined) {
      report('furniture', furniture.id, `.container.${limit}`, 'a fed processor sets no limit over both its pockets');
    }
  }
};

/** A chamber is a grid of its own: nothing else in the piece takes a share of what it can hold. */
const checkFurnitureProcessor = (furniture: FurnitureDef, report: Report) => {
  const { processor, heatSource, container } = furniture;
  if (!processor) {
    return;
  }
  const path = '.processor';
  if (furniture.door || furniture.charger || furniture.coldFoodRate || furniture.power) {
    report('furniture', furniture.id, path, 'a processor has no other role over its contents or power');
  }
  const pocket = container?.pockets[processor.pocket];
  if (
    container?.pockets.length !== (heatSource ? 2 : 1) ||
    !pocket?.grid ||
    pocket.slot !== undefined ||
    pocket.layout === 'pile' ||
    container.stockpile
  ) {
    report(
      'furniture',
      furniture.id,
      `${path}.pocket`,
      'must name an ordinary grid that stockpiles nothing, with no pocket beside it but a firebox',
    );
  }
  if (heatSource) {
    checkFedProcessor(furniture, report);
  }
};

/** A fed processor's recipe asks its firebox for heat it reaches; a self-burning one's asks for none. */
const checkProcessHeat = (furniture: FurnitureDef, recipe: RecipeDef, report: Report): void => {
  const level = furniture.heatSource?.level;
  const asked = recipe.heat?.level;
  if (level === undefined ? asked !== undefined : asked === undefined || asked > level) {
    const why = level === undefined ? 'this processor burns its own charge' : `must ask for heat of at most ${level}`;
    report('recipes', recipe.id, '.heat', why);
  }
};

/** What a process recipe can't have, being fired in a piece and left alone. */
const PROCESS_FORBIDS = [
  'repair',
  'activation',
  'placementReviewOrder',
  'facingBlocks',
  'consumeFitted',
  'workstation',
] as const;

const checkProcessCharge = (registry: Registry, recipe: RecipeDef, report: Report): boolean => {
  const types = new Set<string>();
  let sound = recipe.components.length > 0;
  if (!sound) {
    report('recipes', recipe.id, '.components', 'a process takes a charge');
  }
  recipe.components.forEach((group, g) => {
    const path = `.components[${g}]`;
    const [part] = group;
    if (group.length !== 1 || !part || !('item' in part)) {
      sound = false;
      report('recipes', recipe.id, path, 'a process takes one item and count here, with no alternative or liquid');
      return;
    }
    const def = registry.items.get(part.item);
    if (types.has(part.item) || (def && !inertMaterial(registry, def))) {
      sound = false;
      const why = types.has(part.item) ? 'is named twice' : 'is not inert material';
      report('recipes', recipe.id, `${path}[0].item`, `charge "${part.item}" ${why}`);
    }
    types.add(part.item);
    sound &&= def !== undefined;
  });
  return sound;
};

/** What a process may not ask for or make: it is left alone, and its output waits without changing. */
const checkProcessTerms = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  for (const field of PROCESS_FORBIDS) {
    if (recipe[field] !== undefined && recipe[field] !== null) {
      report('recipes', recipe.id, `.${field}`, 'a process takes no such field');
    }
  }
  if (Object.keys(recipe.qualities).length > 0) {
    report('recipes', recipe.id, '.qualities', 'a process is left alone, so no tool works it');
  }
  const duration = processDurationMs(recipe);
  if (!(duration > 0 && Number.isSafeInteger(duration))) {
    report('recipes', recipe.id, '.timeGameMinutes', 'must be a safe whole number of game milliseconds');
  }
  if (!('item' in recipe.result)) {
    report('recipes', recipe.id, '.result', 'a process makes items');
    return;
  }
  const output = registry.items.get(recipe.result.item);
  if (output && !inertMaterial(registry, output)) {
    report('recipes', recipe.id, '.result.item', 'a process makes only material that stays as it is');
  }
};

const checkProcessRecipe = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  if (recipe.kind !== 'process') {
    if (recipe.processor !== undefined) {
      report('recipes', recipe.id, '.processor', 'only a process names a processor');
    }
    return;
  }
  checkProcessTerms(registry, recipe, report);
  const charged = checkProcessCharge(registry, recipe, report);
  const furniture = recipe.processor === undefined ? undefined : registry.furniture.get(recipe.processor);
  if (!furniture?.processor) {
    report('recipes', recipe.id, '.processor', 'a process names a furniture that is a processor');
    return;
  }
  checkProcessHeat(furniture, recipe, report);
  if (charged && !chamberTakes(registry, furniture, chargeOfRecipe(recipe))) {
    report('recipes', recipe.id, '.components', 'the charge does not fit the empty chamber');
  }
  const made = 'item' in recipe.result ? recipe.result : undefined;
  const output = made && registry.items.get(made.item);
  // Only an inert result is safe to make here: others need a world, or a job inside them.
  if (
    made &&
    output &&
    inertMaterial(registry, output) &&
    !chamberTakes(registry, furniture, [[made.item, made.count]])
  ) {
    report('recipes', recipe.id, '.result', 'the output does not fit the empty chamber');
  }
};

/** A chamber's contents name the recipe to fire, so no two of one processor's recipes take the same charge. */
const checkProcessCharges = (registry: Registry, report: Report): void => {
  const taken = new Map<string, string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind !== 'process') {
      continue;
    }
    const key = JSON.stringify([recipe.processor, [...chargeOfRecipe(recipe)].sort()]);
    const other = taken.get(key);
    if (other === undefined) {
      taken.set(key, recipe.id);
    } else {
      report('recipes', recipe.id, '.components', `the same charge as "${other}" in the same processor`);
    }
  }
};

const checkRecipeRepair = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  if (recipe.activation && (recipe.kind !== 'repair' || recipe.components.length > 0)) {
    report('recipes', recipe.id, '.activation', 'held sharpening needs a repair effect and no components');
  }
  if (recipe.kind === 'repair') {
    if (!recipe.repair) {
      report('recipes', recipe.id, '.repair', 'repair recipes need a repair effect');
      return;
    }
    checkRepairDestination(registry, recipe, report);
    const bands = claimed(registry.inventory, 'player')?.conditionBands;
    if (recipe.repair.ceiling !== undefined && bands && !bands.some((band) => band.word === recipe.repair!.ceiling)) {
      report('recipes', recipe.id, '.repair.ceiling', 'repair ceiling must name a condition band');
    }
    if (!('item' in recipe.result) || recipe.result.count !== 1) {
      report('recipes', recipe.id, '.result.count', 'repair recipes target one item');
    }
  } else if (recipe.repair) {
    report('recipes', recipe.id, '.repair', 'only repair recipes may declare a repair effect');
  }
};

const checkFacingBlocks = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  if (
    'block' in recipe.result &&
    registry.blocks[registry.blockIds.get(recipe.result.block)!]?.loadPath?.kind === 'beam' &&
    !recipe.facingBlocks
  ) {
    report('recipes', recipe.id, '.facingBlocks', 'beam recipes require both run axes');
  }
  for (const [axis, block] of Object.entries(recipe.facingBlocks ?? {})) {
    const facingId = registry.blockIds.get(block);
    if (
      facingId === undefined ||
      registry.blocks[facingId]?.loadPath?.kind !== 'beam' ||
      registry.blocks[facingId]?.loadPath.axis !== axis
    ) {
      report('recipes', recipe.id, `.facingBlocks.${axis}`, `no solid ${axis}-axis beam "${block}"`);
    }
  }
};

const checkRecipeResult = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  const { result } = recipe;
  if ('item' in result) {
    if (!registry.items.has(result.item)) {
      report('recipes', recipe.id, '.result.item', `no item "${result.item}"`);
    }
    return;
  }
  if ('block' in result) {
    const id = registry.blockIds.get(result.block);
    if (id === undefined || !registry.blocks[id]!.solid) {
      report('recipes', recipe.id, '.result.block', `no solid block "${result.block}"`);
    }
    checkFacingBlocks(registry, recipe, report);
  } else if ('boarding' in result) {
    if (!registry.boardings.has(result.boarding)) {
      report('recipes', recipe.id, '.result.boarding', `no boarding "${result.boarding}"`);
    }
  } else if (!registry.furniture.has(result.entity)) {
    report('recipes', recipe.id, '.result.entity', `no furniture "${result.entity}"`);
  } else if ((registry.furniture.get(result.entity)!.power?.fuelLitres ?? 0) > 0) {
    // A piece's fuel is its type's, found or built, so a built one would come with fuel no recipe put in.
    report('recipes', recipe.id, '.result.entity', `builds "${result.entity}", whose type starts with fuel`);
  }
  if (recipe.kind === 'repair' || recipe.activation) {
    report('recipes', recipe.id, '.result', 'world placement cannot repair or activate an item');
  }
};

const checkRecipe = ({
  registry,
  recipe,
  qualities,
  workstations,
  buildable,
  report,
}: {
  registry: Registry;
  recipe: RecipeDef;
  qualities: ReadonlySet<string>;
  workstations: ReadonlySet<string>;
  /** Whether items can be made to check what they take up. */
  buildable: boolean;
  report: Report;
}) => {
  const checkItem = (id: string, path: string) => {
    if (!registry.items.has(id)) {
      report('recipes', recipe.id, path, `no item "${id}"`);
    }
  };
  if (!registry.recipeCategories.has(recipe.category)) {
    report('recipes', recipe.id, '.category', `no recipe category "${recipe.category}"`);
  }
  recipe.tags.forEach((id, index) => {
    if (!registry.recipeTags.has(id)) {
      report('recipes', recipe.id, `.tags[${index}]`, `no recipe tag "${id}"`);
    }
  });
  checkRecipeResult(registry, recipe, report);
  checkRecipeRepair(registry, recipe, report);
  if (buildable) {
    checkProcessRecipe(registry, recipe, report);
  }
  recipe.components.forEach((group, g) => {
    group.forEach((component, c) => {
      if ('item' in component) {
        checkItem(component.item, `.components[${g}][${c}].item`);
        return;
      }
      const path = `.components[${g}][${c}]`;
      if (!registry.liquids.has(component.liquid)) {
        report('recipes', recipe.id, `${path}.liquid`, `no liquid "${component.liquid}"`);
      } else if (
        ![...registry.items.values()].some(({ vessel }) => vessel && vesselAccepts(vessel, component.liquid))
      ) {
        report('recipes', recipe.id, `${path}.liquid`, 'no vessel accepts this liquid');
      }
      if (component.volumeMicrolitres % recipe.result.count !== 0) {
        report('recipes', recipe.id, `${path}.volumeMicrolitres`, 'volume must divide by result count');
      }
    });
  });
  for (const role of Object.keys(recipe.skills)) {
    const provider = claimed(registry.skills, role);
    if (provider && provider.training?.craftingTierOffset === undefined) {
      report('recipes', recipe.id, `.skills.${role}`, `skill role "${role}" provider has no crafting tier offset`);
    }
  }
  for (const id of Object.keys(recipe.qualities)) {
    if (!qualities.has(id)) {
      report('recipes', recipe.id, `.qualities.${id}`, `no tool quality "${id}"`);
    }
  }
  if (typeof recipe.workstation === 'string' && !workstations.has(recipe.workstation)) {
    report('recipes', recipe.id, '.workstation', `no workstation "${recipe.workstation}"`);
  }
};

const addMaterialBalance = (balance: Map<string, bigint>, item: string, count: number | bigint): void => {
  const total = (balance.get(item) ?? 0n) + (typeof count === 'bigint' ? count : BigInt(count));
  if (total === 0n) {
    balance.delete(item);
  } else {
    balance.set(item, total);
  }
};

const addCreatedItem = (
  fittedIndex: FittedItemIndex,
  balance: Map<string, bigint>,
  item: string,
  count: number,
): void => {
  const created = new Map<string, bigint>();
  addIndexedFactoryCreatedItems(fittedIndex, created, item, count);
  for (const [id, qty] of created) {
    addMaterialBalance(balance, id, qty);
  }
};

const MAX_RAW_MATERIAL_OPERATIONS = 65_536;
const MAX_RAW_MATERIAL_ENTRIES = 262_144;
const MAX_RAW_MATERIAL_WORK = 1_048_576;

interface YieldRow {
  readonly item: string;
  readonly count: number;
}

interface MaterialOrigin {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
}

type RawBudgetKind = 'ops' | 'entries' | 'work';

interface CollapsedYield {
  readonly rawRows: number;
  readonly collapseWork: number;
  readonly counts?: ReadonlyMap<string, bigint> | undefined;
  readonly distinctEntries: number;
}

const EMPTY_BIGINT_COUNTS: ReadonlyMap<string, bigint> = new Map();
const EMPTY_COLLAPSED_YIELD: CollapsedYield = {
  rawRows: 0,
  collapseWork: 0,
  counts: EMPTY_BIGINT_COUNTS,
  distinctEntries: 0,
};

interface RawCollapseCache {
  readonly byArray: Map<readonly YieldRow[], CollapsedYield>;
  readonly byDisassembly: Map<RecoveryWork, CollapsedYield>;
  readonly bySingle: Map<string, CollapsedYield>;
  readonly housingSummary: Map<string, SeededHousingPartSummary>;
}

interface WorldTransformContext {
  readonly fittedIndex: FittedItemIndex;
  readonly collapseCache: RawCollapseCache;
  readonly seenWorld: Set<string>;
  readonly toolLevels: ReadonlyMap<string, number>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly bookkeepingStocks: Set<string>;
  readonly contentOrigins: Registry['contentOrigins'];
  readonly operations: MaterialOperation[];
  entriesUsed: number;
  workUsed: number;
  limitKind?: RawBudgetKind;
  fallbackLimitOrigin?: MaterialOrigin;
}

const operationEntryCount = (op: MaterialOperation): number => {
  let count = op.balance.size;
  for (const group of op.groups ?? []) {
    count += group.length;
  }
  return count;
};

const materialOwnerOf = (contentOrigins: Registry['contentOrigins'], origin: MaterialOrigin): string | undefined =>
  contentOrigins.get(`${origin.section}:${origin.id}`)?.source;

const markRawLimit = (context: WorldTransformContext, kind: RawBudgetKind, origin: MaterialOrigin): false => {
  context.limitKind = kind;
  context.fallbackLimitOrigin = { section: origin.section, id: origin.id, path: origin.path };
  return false;
};

const checkRawMaterialBudget = (
  context: WorldTransformContext,
  additionalEntries: number,
  origin: MaterialOrigin,
): boolean => {
  if (context.limitKind) {
    return false;
  }
  if (context.operations.length >= MAX_RAW_MATERIAL_OPERATIONS) {
    return markRawLimit(context, 'ops', origin);
  }
  if (context.entriesUsed + additionalEntries > MAX_RAW_MATERIAL_ENTRIES) {
    return markRawLimit(context, 'entries', origin);
  }
  if (context.workUsed + additionalEntries > MAX_RAW_MATERIAL_WORK) {
    return markRawLimit(context, 'work', origin);
  }
  return true;
};

type OperationProvenance = Pick<
  MaterialOperation,
  'section' | 'id' | 'path' | 'owner' | 'sharedOwners' | 'sharedGroupKey' | 'isWorldRecovery'
>;

const pushMaterialOperation = (
  context: WorldTransformContext,
  op: MaterialOperation,
  recordedIndices?: number[],
): boolean => {
  const entries = operationEntryCount(op);
  if (!checkRawMaterialBudget(context, entries, op)) {
    return false;
  }
  const owner = op.owner ?? materialOwnerOf(context.contentOrigins, op);
  const stored = owner === undefined ? op : { ...op, owner };
  const index = context.operations.length;
  context.operations.push(stored);
  recordedIndices?.push(index);
  context.entriesUsed += entries;
  context.workUsed += entries;
  return true;
};

const collapseRowsUncached = (
  fittedIndex: FittedItemIndex,
  rows: readonly YieldRow[],
  workOffset: number,
  rawRows: number,
): { readonly collapsed?: CollapsedYield | undefined; readonly selfOversized: boolean } => {
  const rawByItem = new Map<string, bigint>();
  for (const row of rows) {
    if (row.count > 0) {
      rawByItem.set(row.item, (rawByItem.get(row.item) ?? 0n) + BigInt(row.count));
    }
  }
  let arrayWork = rawRows;
  const counts = new Map<string, bigint>();
  for (const [itemId, qty] of rawByItem) {
    arrayWork += 1 + indexedFittedDistinctCount(fittedIndex, itemId);
    if (arrayWork > MAX_RAW_MATERIAL_WORK) {
      return { collapsed: { rawRows, collapseWork: arrayWork, distinctEntries: 1 }, selfOversized: true };
    }
    if (workOffset + arrayWork > MAX_RAW_MATERIAL_WORK) {
      return { selfOversized: false };
    }
    addIndexedFactoryCreatedItems(fittedIndex, counts, itemId, qty);
  }
  return {
    collapsed: { rawRows, collapseWork: arrayWork, counts, distinctEntries: counts.size },
    selfOversized: false,
  };
};

const collapseYieldArray = (
  rows: readonly YieldRow[],
  origin: MaterialOrigin,
  context: WorldTransformContext,
): CollapsedYield | undefined => {
  const cached = context.collapseCache.byArray.get(rows);
  if (cached) {
    return cached.counts ? cached : markRawLimit(context, 'work', origin) || undefined;
  }
  if (rows.length === 0) {
    return EMPTY_COLLAPSED_YIELD;
  }
  if (rows.length > MAX_RAW_MATERIAL_WORK) {
    const oversized: CollapsedYield = { rawRows: rows.length, collapseWork: rows.length, distinctEntries: 1 };
    context.collapseCache.byArray.set(rows, oversized);
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  if (context.workUsed + rows.length > MAX_RAW_MATERIAL_WORK) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  const { collapsed, selfOversized } = collapseRowsUncached(context.fittedIndex, rows, context.workUsed, rows.length);
  if (!collapsed) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  context.collapseCache.byArray.set(rows, collapsed);
  if (selfOversized) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  context.workUsed += collapsed.collapseWork;
  return collapsed;
};

const collapseDisassemblyWork = (
  registry: Registry,
  work: RecoveryWork,
  origin: MaterialOrigin,
  context: WorldTransformContext,
): CollapsedYield | undefined => {
  const cached = context.collapseCache.byDisassembly.get(work);
  if (cached) {
    return cached.counts ? cached : markRawLimit(context, 'work', origin) || undefined;
  }
  const rawRows = work.yields.length;
  if (rawRows === 0) {
    return EMPTY_COLLAPSED_YIELD;
  }
  if (rawRows > MAX_RAW_MATERIAL_WORK) {
    const oversized: CollapsedYield = { rawRows, collapseWork: rawRows, distinctEntries: 1 };
    context.collapseCache.byDisassembly.set(work, oversized);
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  if (context.workUsed + rawRows > MAX_RAW_MATERIAL_WORK) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  const yields = maxRecoveryOutputs(registry, work, context.toolLevels);
  const { collapsed, selfOversized } = collapseRowsUncached(context.fittedIndex, yields, context.workUsed, rawRows);
  if (!collapsed) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  context.collapseCache.byDisassembly.set(work, collapsed);
  if (selfOversized) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  context.workUsed += collapsed.collapseWork;
  return collapsed;
};

const collapseSingleItem = (
  row: YieldRow,
  origin: MaterialOrigin,
  context: WorldTransformContext,
): CollapsedYield | undefined => {
  if (row.count <= 0) {
    return EMPTY_COLLAPSED_YIELD;
  }
  const key = `${row.item}:${row.count}`;
  const cached = context.collapseCache.bySingle.get(key);
  if (cached) {
    return cached;
  }
  const collapseWork = 1 + indexedFittedDistinctCount(context.fittedIndex, row.item);
  if (context.workUsed + collapseWork > MAX_RAW_MATERIAL_WORK) {
    markRawLimit(context, 'work', origin);
    return undefined;
  }
  const counts = new Map<string, bigint>();
  addIndexedFactoryCreatedItems(context.fittedIndex, counts, row.item, row.count);
  const built: CollapsedYield = { rawRows: 1, collapseWork, counts, distinctEntries: counts.size };
  context.collapseCache.bySingle.set(key, built);
  context.workUsed += collapseWork;
  return built;
};

const singleChunkBalanceSize = (source: string, chunk: CollapsedYield): number => {
  if (!chunk.counts) {
    return 1 + chunk.distinctEntries;
  }
  const sourceQty = chunk.counts.get(source);
  if (sourceQty === undefined) {
    return chunk.counts.size + 1;
  }
  return sourceQty === 1n ? chunk.counts.size - 1 : chunk.counts.size;
};

const sumDistinctEntries = (chunks: readonly CollapsedYield[]): number => {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.distinctEntries;
  }
  return total;
};

const countExtraKeys = (largest: ReadonlyMap<string, bigint>, rest: readonly CollapsedYield[]): number => {
  const extra = new Set<string>();
  let uncollapsed = 0;
  for (const chunk of rest) {
    if (!chunk.counts) {
      uncollapsed += chunk.distinctEntries;
      continue;
    }
    for (const id of chunk.counts.keys()) {
      if (!largest.has(id)) {
        extra.add(id);
      }
    }
  }
  return extra.size + uncollapsed;
};

/** Exact union key count of 0..3 positive item maps, scanning only smaller maps against the largest. */
const combinedCollapsedSize = (chunks: readonly CollapsedYield[]): number => {
  const nonEmpty = chunks.filter((chunk) => chunk.distinctEntries > 0);
  if (nonEmpty.length <= 1) {
    return nonEmpty[0]?.distinctEntries ?? 0;
  }
  nonEmpty.sort((a, b) => b.distinctEntries - a.distinctEntries);
  const [largest, ...rest] = nonEmpty;
  if (!largest!.counts) {
    return sumDistinctEntries(nonEmpty);
  }
  return largest!.counts.size + countExtraKeys(largest!.counts, rest);
};

const addCollapsedCounts = (balance: Map<string, bigint>, chunks: readonly CollapsedYield[]): void => {
  for (const chunk of chunks) {
    for (const [id, qty] of chunk.counts ?? EMPTY_BIGINT_COUNTS) {
      addMaterialBalance(balance, id, qty);
    }
  }
};

const appendCollapsedYieldOperation = (
  spec: {
    readonly source: string;
    readonly chunks: readonly CollapsedYield[];
    readonly origin: OperationProvenance;
    readonly recordedIndices?: number[] | undefined;
  },
  context: WorldTransformContext,
): boolean => {
  const { source, chunks, origin, recordedIndices } = spec;
  const nonEmpty = chunks.filter((chunk) => chunk.distinctEntries > 0);
  if (nonEmpty.length === 0) {
    return true;
  }
  const exactEntries =
    nonEmpty.length === 1 ? singleChunkBalanceSize(source, nonEmpty[0]!) : 1 + combinedCollapsedSize(nonEmpty);
  if (!checkRawMaterialBudget(context, exactEntries, origin)) {
    return false;
  }
  const balance = new Map([[source, -1n]]);
  addCollapsedCounts(balance, nonEmpty);
  return pushMaterialOperation(context, { balance, ...origin }, recordedIndices);
};

const appendItemMaterialTransformations = (
  registry: Registry,
  item: ItemDef,
  context: WorldTransformContext,
): boolean => {
  if (item.disassembly) {
    const origin = { section: 'items' as const, id: item.id, path: '.disassembly.yields' };
    const collapsed = collapseDisassemblyWork(registry, item.disassembly, origin, context);
    if (!(collapsed && appendCollapsedYieldOperation({ source: item.id, chunks: [collapsed], origin }, context))) {
      return false;
    }
  }
  if (item.salvage?.length) {
    const origin = { section: 'items' as const, id: item.id, path: '.salvage' };
    const collapsed = collapseYieldArray(item.salvage, origin, context);
    if (!(collapsed && appendCollapsedYieldOperation({ source: item.id, chunks: [collapsed], origin }, context))) {
      return false;
    }
  }
  if (item.unpack && !item.unpack.inPlace) {
    const origin = { section: 'items' as const, id: item.id, path: '.unpack' };
    const collapsed = collapseSingleItem(item.unpack, origin, context);
    if (!(collapsed && appendCollapsedYieldOperation({ source: item.id, chunks: [collapsed], origin }, context))) {
      return false;
    }
  }
  if (item.unpack?.inPlace) {
    // In-place opening transforms the held instance rather than minting fresh fitted components.
    const balance = new Map([[item.id, -1n]]);
    addMaterialBalance(balance, item.unpack.item, item.unpack.count);
    return pushMaterialOperation(context, { balance, section: 'items', id: item.id, path: '.unpack' });
  }
  return true;
};

const placedBlockIds = (recipe: RecipeDef): string[] => {
  if (!('block' in recipe.result)) {
    return [];
  }
  return recipe.facingBlocks ? [...new Set([recipe.facingBlocks.x, recipe.facingBlocks.z])] : [recipe.result.block];
};

const materialOutput = (result: RecipeDef['result']): string => {
  if ('item' in result) {
    return result.item;
  }
  if ('boarding' in result) {
    return `@boarding:${result.boarding}`;
  }
  return 'block' in result ? `@block:${result.block}` : `@entity:${result.entity}`;
};

const blockTransitionOp = (
  sourceKey: string,
  targetBlockId: string,
  origin: OperationProvenance,
): MaterialOperation => ({
  balance: new Map([
    [sourceKey, -1n],
    [`@block:${targetBlockId}`, 1n],
  ]),
  ...origin,
});

interface EmittedBlockTracker {
  readonly nextByBlock: Map<string, readonly string[]>;
  readonly opIndicesByBlock: Map<string, number[]>;
  readonly placeholderOrigin: OperationProvenance;
}

const emitSingleBlockTransformations = (
  registry: Registry,
  id: string,
  context: WorldTransformContext,
  tracker: EmittedBlockTracker,
): readonly string[] | undefined => {
  const key = `@block:${id}`;
  const { placeholderOrigin } = tracker;
  const step = blockTransitions(registry, id, context.rubbleIds);
  tracker.nextByBlock.set(id, step.nextBlocks);
  const opIndices: number[] = [];
  for (const { items } of step.yields) {
    const collapsed = collapseYieldArray(items, placeholderOrigin, context);
    if (
      !(
        collapsed &&
        appendCollapsedYieldOperation(
          { source: key, chunks: [collapsed], origin: placeholderOrigin, recordedIndices: opIndices },
          context,
        )
      )
    ) {
      return undefined;
    }
  }
  for (const next of step.nextBlocks) {
    if (!pushMaterialOperation(context, blockTransitionOp(key, next, placeholderOrigin), opIndices)) {
      return undefined;
    }
  }
  if (opIndices.length > 0) {
    tracker.opIndicesByBlock.set(id, opIndices);
  }
  return step.nextBlocks;
};

const appendBlockMaterialTransformations = (
  registry: Registry,
  startId: string,
  context: WorldTransformContext,
  tracker: EmittedBlockTracker,
): void => {
  const queue = [startId];
  while (queue.length > 0 && !context.limitKind) {
    const id = queue.pop()!;
    const key = `@block:${id}`;
    if (context.seenWorld.has(key)) {
      continue;
    }
    context.seenWorld.add(key);
    const nextBlocks = emitSingleBlockTransformations(registry, id, context, tracker);
    if (!nextBlocks) {
      return;
    }
    for (const next of nextBlocks) {
      queue.push(next);
    }
  }
};

const windowShardRow = (furniture: FurnitureDef | undefined): YieldRow | undefined =>
  furniture?.window?.initialPane === 'intact' ? furniture.window.shards : undefined;

const cachedWorldHousingSummary = (blueprint: PartBlueprintDef, cache: RawCollapseCache): SeededHousingPartSummary => {
  const cached = cache.housingSummary.get(blueprint.id);
  if (cached) {
    return cached;
  }
  const summary = seededHousingPartSummary(blueprint);
  cache.housingSummary.set(blueprint.id, summary);
  return summary;
};

interface HousingFailureTransformInput {
  readonly entityId: string;
  readonly summary: SeededHousingPartSummary;
  readonly fixedCollapsed: CollapsedYield;
  readonly shardCollapsed: CollapsedYield;
  readonly routeChunks: readonly CollapsedYield[];
  readonly context: WorldTransformContext;
  readonly origin: OperationProvenance;
}

const appendHousingFailureRouteOps = (input: HousingFailureTransformInput): boolean => {
  const { entityId, summary, fixedCollapsed, shardCollapsed, routeChunks, context, origin } = input;
  const key = `@entity:${entityId}`;
  const failMin = `@hfmin:${entityId}`;
  const failCap = `@hfcap:${entityId}`;
  const baseHeader = 3 + summary.failureGroups.length;
  for (const routeCollapsed of routeChunks) {
    const chunks = [fixedCollapsed, shardCollapsed, routeCollapsed];
    const exactEntries = baseHeader + combinedCollapsedSize(chunks);
    if (!checkRawMaterialBudget(context, exactEntries, origin)) {
      return false;
    }
    const balance = new Map<string, bigint>([
      [key, -1n],
      [failMin, -1n],
      [failCap, 1n],
    ]);
    addCollapsedCounts(balance, chunks);
    summary.failureGroups.forEach((group, index) => {
      const slotToken = `@hslot:${entityId}:${index}`;
      context.bookkeepingStocks.add(slotToken);
      addMaterialBalance(balance, slotToken, group.count);
    });
    if (!pushMaterialOperation(context, { balance, ...origin })) {
      return false;
    }
  }
  return true;
};

const appendHousingGroupOps = (
  input: HousingFailureTransformInput,
  index: number,
  group: SeededHousingPartSummary['failureGroups'][number],
): boolean => {
  const { entityId, context, origin } = input;
  const slotToken = `@hslot:${entityId}:${index}`;
  context.bookkeepingStocks.add(slotToken);
  if (group.initial !== undefined) {
    const collapsed = collapseSingleItem({ item: group.initial, count: 1 }, origin, context);
    if (!(collapsed && checkRawMaterialBudget(context, 1 + collapsed.distinctEntries, origin))) {
      return false;
    }
    const keep = new Map<string, bigint>([[slotToken, -1n]]);
    addCollapsedCounts(keep, [collapsed]);
    if (!pushMaterialOperation(context, { balance: keep, ...origin })) {
      return false;
    }
  }
  const failCollapsed =
    group.failed === undefined ? undefined : collapseSingleItem({ item: group.failed, count: 1 }, origin, context);
  if (group.failed !== undefined && !failCollapsed) {
    return false;
  }
  if (!checkRawMaterialBudget(context, 3 + (failCollapsed?.distinctEntries ?? 0), origin)) {
    return false;
  }
  const fail = new Map<string, bigint>([
    [slotToken, -1n],
    [`@hfmin:${entityId}`, 1n],
    [`@hfcap:${entityId}`, -1n],
  ]);
  if (failCollapsed) {
    addCollapsedCounts(fail, [failCollapsed]);
  }
  return pushMaterialOperation(context, { balance: fail, ...origin });
};

const appendHousingFailureTransformations = (input: HousingFailureTransformInput): void => {
  const { entityId, summary, context } = input;
  context.bookkeepingStocks.add(`@hfmin:${entityId}`);
  context.bookkeepingStocks.add(`@hfcap:${entityId}`);
  if (!appendHousingFailureRouteOps(input)) {
    return;
  }
  for (let index = 0; index < summary.failureGroups.length; index += 1) {
    if (!appendHousingGroupOps(input, index, summary.failureGroups[index]!)) {
      return;
    }
  }
};

const collapseEntityRoutes = (
  registry: Registry,
  furniture: FurnitureDef | undefined,
  origin: OperationProvenance,
  context: WorldTransformContext,
): CollapsedYield[] | undefined => {
  const routeChunks: CollapsedYield[] = [];
  if (furniture?.takeApart?.yield) {
    const collapsed = collapseDisassemblyWork(registry, furniture.takeApart.yield, origin, context);
    if (!collapsed) {
      return undefined;
    }
    routeChunks.push(collapsed);
  }
  if (furniture?.ruin?.debris) {
    const collapsed = collapseYieldArray(furniture.ruin.debris, origin, context);
    if (!collapsed) {
      return undefined;
    }
    routeChunks.push(collapsed);
  }
  return routeChunks.length > 0 ? routeChunks : [EMPTY_COLLAPSED_YIELD];
};

const appendEntityMaterialTransformations = (
  registry: Registry,
  entityId: string,
  context: WorldTransformContext,
  origin: OperationProvenance,
): void => {
  const key = `@entity:${entityId}`;
  const furniture = registry.furniture.get(entityId);
  const blueprint = housingBlueprint(registry, entityId);
  const summary = blueprint
    ? cachedWorldHousingSummary(blueprint, context.collapseCache)
    : { fixed: [], failureGroups: [] };
  const fixedCollapsed = collapseYieldArray(summary.fixed, origin, context);
  const shardRow = windowShardRow(furniture);
  const shardCollapsed =
    fixedCollapsed && shardRow ? collapseSingleItem(shardRow, origin, context) : EMPTY_COLLAPSED_YIELD;
  const routes =
    fixedCollapsed && shardCollapsed ? collapseEntityRoutes(registry, furniture, origin, context) : undefined;
  if (!(fixedCollapsed && shardCollapsed && routes)) {
    return;
  }
  if (summary.failureGroups.length === 0) {
    for (const extra of routes) {
      if (
        !appendCollapsedYieldOperation(
          { source: key, chunks: [fixedCollapsed, shardCollapsed, extra], origin },
          context,
        )
      ) {
        return;
      }
    }
    return;
  }
  appendHousingFailureTransformations({
    entityId,
    summary,
    fixedCollapsed,
    shardCollapsed,
    routeChunks: routes,
    context,
    origin,
  });
};

const appendBoardingMaterialTransformations = (
  registry: Registry,
  boardingId: string,
  context: WorldTransformContext,
  origin: OperationProvenance,
): void => {
  const key = `@boarding:${boardingId}`;
  if (context.seenWorld.has(key)) {
    return;
  }
  context.seenWorld.add(key);
  const takeApart = registry.boardings.get(boardingId)?.takeApart;
  if (!takeApart) {
    return;
  }
  const collapsed = collapseDisassemblyWork(registry, takeApart, origin, context);
  if (collapsed) {
    appendCollapsedYieldOperation({ source: key, chunks: [collapsed], origin }, context);
  }
};

const countSolidInputs = (recipe: RecipeDef): number | undefined => {
  let total = 0;
  for (const group of recipe.components) {
    let groupSolid = 0;
    for (const input of group) {
      if ('item' in input) {
        groupSolid += 1;
      }
    }
    if (groupSolid === 0) {
      return undefined;
    }
    total += groupSolid;
  }
  return total;
};

const appendRecipeMaterialTransformations = (
  registry: Registry,
  recipe: RecipeDef,
  worldContext: WorldTransformContext,
  roots: PlacedWorldRoots,
): void => {
  if (recipe.kind === 'repair' || worldContext.limitKind) {
    return;
  }
  // Recipes requiring a liquid-only component group stay outside the solid stock-dominance rule
  // (`packages/deadvox/DESIGN.md`, "Crafting").
  const solidCount = countSolidInputs(recipe);
  if (solidCount === undefined) {
    return;
  }
  const origin = { section: 'recipes' as const, id: recipe.id, path: '.components' };
  const { result } = recipe;
  if ('item' in result) {
    const exactEntries = solidCount + 1 + indexedFittedDistinctCount(worldContext.fittedIndex, result.item);
    if (!checkRawMaterialBudget(worldContext, exactEntries, origin)) {
      return;
    }
    const solidGroups = recipe.components.map((group) => group.filter((input) => 'item' in input));
    const balance = new Map<string, bigint>();
    addCreatedItem(worldContext.fittedIndex, balance, result.item, result.count);
    pushMaterialOperation(worldContext, { balance, groups: solidGroups, ...origin });
    return;
  }
  if (!checkRawMaterialBudget(worldContext, solidCount + 1, origin)) {
    return;
  }
  const solidGroups = recipe.components.map((group) => group.filter((input) => 'item' in input));
  const outputs = 'block' in result ? placedBlockIds(recipe).map((id) => `@block:${id}`) : [materialOutput(result)];
  for (const output of outputs) {
    const balance = new Map<string, bigint>();
    addMaterialBalance(balance, output, result.count);
    if (!pushMaterialOperation(worldContext, { balance, groups: solidGroups, ...origin })) {
      return;
    }
  }
  recordRecipeWorldRoots(registry, recipe, roots);
};

interface UncertainSourceRef {
  readonly kind: 'chunk' | 'entityTriple';
  readonly chunk?: DiagYieldChunk | undefined;
  readonly entityTriple?: DiagEntityTriple | undefined;
  readonly shareMultiplier: number;
  readonly sortId: number;
}

interface SourceTransformUsage {
  readonly sourceKey: string;
  ops: number;
  entriesLower: number;
  entriesUpper: number;
  workLower: number;
  workUpper: number;
  heaviestWeight: number;
  version: number;
  origin?: MaterialOrigin | undefined;
  originResolve?: (() => MaterialOrigin) | undefined;
  readonly uncertainChunkMults: Map<DiagYieldChunk, number>;
  readonly uncertainTripleMults: Map<DiagEntityTriple, number>;
  hasDagUncertainty: boolean;
  sortedRefs?: UncertainSourceRef[] | undefined;
  refCursor: number;
}

type FittedCompRef =
  | { readonly kind: 'model'; readonly id: number; readonly model: ModelDef; readonly size: number }
  | { readonly kind: 'comesWith'; readonly id: number; readonly comesWith: string; readonly size: number };

interface DiagYieldChunk {
  readonly chunkId: number;
  readonly rawRows: number;
  readonly collapseWork: number;
  distinctEntries: number;
  lowerEntries: number;
  upperEntries: number;
  isExact: boolean;
  readonly singleItem?: { readonly itemId: string; readonly qty: bigint } | undefined;
  /** Retained only for multi-row arrays with >= 2 distinct raw items (bounded by unique input rows, never expanded). */
  readonly rawByItem?: ReadonlyMap<string, bigint> | undefined;
  readonly baseKeys?: ReadonlySet<string> | undefined;
  /** Subset of `baseKeys` present in `fittedIndex.fittedTargets`, cached once per chunk to avoid scanning ordinary items. */
  readonly baseFittedKeys?: readonly string[] | undefined;
  readonly extraQty?: ReadonlyMap<string, bigint> | undefined;
  readonly components?: readonly { readonly ref: FittedCompRef; readonly multiplicity: bigint }[] | undefined;
  /** Lazily cached set of interned `FittedCompRef`s across `components`, computed once per chunk for entity delta checks. */
  compRefSet?: ReadonlySet<FittedCompRef> | undefined;
  /** Lazily cached array of `ref` across `components`, reused without copying across entity triple deltas. */
  compRefs?: readonly FittedCompRef[] | undefined;
  /** Lazily cached sum of `ref.size` across `components`, used to score primary reuse across entity triples. */
  compSizeSum?: number | undefined;
  readonly customMaps?:
    | readonly { readonly map: ReadonlyMap<string, bigint>; readonly multiplicity: bigint }[]
    | undefined;
  readonly compSigKey?: string | undefined;
  /** Compact interned id for this chunk's component set (0 = empty, >0 = interned sig, <0 = custom-map chunk id). */
  compSigId?: number | undefined;
  readonly hasFitted: boolean;
  readonly selfOversized: boolean;
  readonly expandedSum: number;
  readonly refineWork: number;
}

interface SharedCollapseCharge {
  readonly collapseWork: number;
  readonly owners: Map<string, MaterialOrigin>;
}

interface DiagItemRoute {
  readonly itemId: string;
  readonly origin: MaterialOrigin;
  readonly chunk: DiagYieldChunk;
}

interface DiagBoardingRoute {
  readonly placers: ReadonlyMap<string, MaterialOrigin>;
  readonly chunk: DiagYieldChunk;
}

interface DiagEntityTriple {
  readonly tripleId: number;
  readonly chunks: readonly [DiagYieldChunk, DiagYieldChunk, DiagYieldChunk];
  primaryIdx: number;
  primaryBatchKey?: string | undefined;
  lowerEntries: number;
  upperEntries: number;
  isExact: boolean;
  refineWork: number;
}

interface DiagEntityRoute {
  readonly placers: ReadonlyMap<string, MaterialOrigin>;
  readonly failureGroupCount: number;
  readonly failureGroupOps: number;
  readonly failureGroupEntries: number;
  readonly triples: DiagEntityTriple[];
}

interface DiagBlueprintSurvey {
  readonly fixedChunk: DiagYieldChunk;
  readonly failureGroupCount: number;
  readonly failureGroupOps: number;
  readonly failureGroupEntries: number;
}

interface DiagBlockGraph {
  readonly nextByBlock: Map<string, readonly string[]>;
  readonly yieldChunksByBlock: Map<string, readonly DiagYieldChunk[]>;
}

interface SoloBlockUsage {
  ops: number;
  entriesLower: number;
  heaviestWeight: number;
  origin?: MaterialOrigin | undefined;
  originResolve?: (() => MaterialOrigin) | undefined;
}

interface BlockDagUncertainty {
  readonly plan: CompressedBlockDag;
  readonly sourceUsages: (SourceTransformUsage | undefined)[];
  readonly chunkNodes: Map<DiagYieldChunk, { readonly nodeIdx: number; readonly shareMult: number }[]>;
}

interface CachedExtraCompDelta {
  readonly extraCompLayers: readonly DiagYieldChunk[];
  readonly extraCompCount: number;
  readonly extraCompSigKey: string;
  readonly extraCompSize: number;
}

interface RawUsageSurvey {
  readonly registry: Registry;
  readonly fittedIndex: FittedItemIndex;
  readonly fittedTargets: ReadonlySet<string>;
  readonly toolLevels: ReadonlyMap<string, number>;
  readonly rubbleIds: ReadonlySet<string>;
  nextChunkId: number;
  nextTripleId: number;
  nextCompRefId: number;
  partition?: ComponentPartition | undefined;
  readonly modelCompRefs: Map<ModelDef, FittedCompRef>;
  readonly comesWithCompRefs: Map<string, FittedCompRef>;
  readonly compSigIds: Map<string, number>;
  readonly extraCompDeltaCache: Map<string, CachedExtraCompDelta>;
  deltaOverlapChecksRemaining: number;
  readonly housingSummaries: Map<string, SeededHousingPartSummary>;
  readonly blueprintCache: Map<string, DiagBlueprintSurvey>;
  readonly diagArrays: Map<readonly YieldRow[], DiagYieldChunk>;
  readonly diagDisassemblies: Map<RecoveryWork, DiagYieldChunk>;
  readonly diagSingles: Map<string, DiagYieldChunk>;
  readonly arrayOwners: Map<readonly YieldRow[], SharedCollapseCharge>;
  readonly disassemblyOwners: Map<RecoveryWork, SharedCollapseCharge>;
  readonly singleOwners: Map<string, SharedCollapseCharge>;
  readonly itemRoutes: DiagItemRoute[];
  readonly boardingRoutes: DiagBoardingRoute[];
  readonly entityRoutes: DiagEntityRoute[];
  readonly bySource: Map<string, SourceTransformUsage>;
  readonly soloBlockUsage: Map<string, SoloBlockUsage>;
  readonly uncertainChunkConsumers: Map<DiagYieldChunk, Map<SourceTransformUsage, number>>;
  readonly uncertainTripleConsumers: Map<DiagEntityTriple, Map<SourceTransformUsage, number>>;
  readonly chunkToTriples: Map<DiagYieldChunk, DiagEntityTriple[]>;
  readonly blockDagUncertainties: BlockDagUncertainty[];
  totalOps: number;
  totalEntriesLower: number;
  totalEntriesUpper: number;
  totalWorkLower: number;
  totalWorkUpper: number;
}

const EMPTY_DIAG_CHUNK: DiagYieldChunk = {
  chunkId: 0,
  rawRows: 0,
  collapseWork: 0,
  distinctEntries: 0,
  lowerEntries: 0,
  upperEntries: 0,
  isExact: true,
  hasFitted: false,
  selfOversized: false,
  expandedSum: 0,
  refineWork: 0,
};

const oversizedDiagChunk = (
  chunkId: number,
  rawRows: number,
  collapseWork: number,
  hasFitted = false,
): DiagYieldChunk => ({
  chunkId,
  rawRows,
  collapseWork,
  distinctEntries: 1,
  lowerEntries: 1,
  upperEntries: 1,
  isExact: true,
  hasFitted,
  selfOversized: true,
  expandedSum: 1,
  refineWork: 0,
});

const compareOriginsDeterministic = (a: MaterialOrigin, b: MaterialOrigin): number =>
  compareCodeUnits(b.section, a.section) || compareCodeUnits(b.id, a.id) || compareCodeUnits(b.path, a.path);

const sourceKeyOf = (contentOrigins: Registry['contentOrigins'], origin: MaterialOrigin): string =>
  materialOwnerOf(contentOrigins, origin) ?? `${origin.section}:${origin.id}`;

const pickBetterOrigin = (current: MaterialOrigin | undefined, candidate: MaterialOrigin): MaterialOrigin =>
  !current || compareOriginsDeterministic(candidate, current) > 0 ? candidate : current;

const recordPlacedWorldRoot = (
  roots: Map<string, Map<string, MaterialOrigin>>,
  worldId: string,
  sourceKey: string,
  origin: MaterialOrigin,
): void => {
  let placers = roots.get(worldId);
  if (!placers) {
    placers = new Map();
    roots.set(worldId, placers);
  }
  placers.set(sourceKey, pickBetterOrigin(placers.get(sourceKey), origin));
};

const provenanceFromPlacers = (placers: ReadonlyMap<string, MaterialOrigin>): OperationProvenance => {
  const sortedKeys = [...placers.keys()].sort(compareCodeUnits);
  const contributors: MaterialOperationContributor[] = sortedKeys.map((sourceKey) => {
    const origin = placers.get(sourceKey)!;
    return {
      owner: sourceKey,
      section: origin.section === 'items' ? 'items' : 'recipes',
      id: origin.id,
      path: origin.path,
    };
  });
  const first = contributors[0]!;
  return {
    section: first.section,
    id: first.id,
    path: first.path,
    owner: first.owner,
    isWorldRecovery: true,
    ...(contributors.length > 1 ? { sharedOwners: contributors } : {}),
  };
};

interface UsageDelta {
  readonly ops: number;
  readonly entriesLower: number;
  readonly entriesUpper: number;
  readonly workLower: number;
  readonly workUpper: number;
}

const exactUsageDelta = (ops: number, entries: number, work: number): UsageDelta => ({
  ops,
  entriesLower: entries,
  entriesUpper: entries,
  workLower: work,
  workUpper: work,
});

const resolveLazyMaterialOrigin = (holder: {
  origin?: MaterialOrigin | undefined;
  originResolve?: (() => MaterialOrigin) | undefined;
}): MaterialOrigin => {
  if (!holder.origin) {
    holder.origin = holder.originResolve!();
  }
  return holder.origin;
};

interface SourceOriginTarget {
  readonly sourceKey: string;
  readonly origin?: MaterialOrigin | undefined;
  readonly originResolve?: (() => MaterialOrigin) | undefined;
}

const creditSourceUsageTarget = (
  survey: RawUsageSurvey,
  target: SourceOriginTarget,
  cost: UsageDelta,
  addToTotals: boolean,
): SourceTransformUsage | undefined => {
  if (cost.ops <= 0 && cost.entriesUpper <= 0 && cost.workUpper <= 0) {
    return undefined;
  }
  if (addToTotals) {
    survey.totalOps += cost.ops;
    survey.totalEntriesLower += cost.entriesLower;
    survey.totalEntriesUpper += cost.entriesUpper;
    survey.totalWorkLower += cost.workLower;
    survey.totalWorkUpper += cost.workUpper;
  }
  const weight = cost.entriesUpper + cost.workUpper + cost.ops;
  const existing = survey.bySource.get(target.sourceKey);
  if (!existing) {
    const created: SourceTransformUsage = {
      sourceKey: target.sourceKey,
      ops: cost.ops,
      entriesLower: cost.entriesLower,
      entriesUpper: cost.entriesUpper,
      workLower: cost.workLower,
      workUpper: cost.workUpper,
      heaviestWeight: weight,
      version: 0,
      origin: target.origin,
      originResolve: target.originResolve,
      uncertainChunkMults: new Map(),
      uncertainTripleMults: new Map(),
      hasDagUncertainty: false,
      refCursor: 0,
    };
    survey.bySource.set(target.sourceKey, created);
    return created;
  }
  existing.ops += cost.ops;
  existing.entriesLower += cost.entriesLower;
  existing.entriesUpper += cost.entriesUpper;
  existing.workLower += cost.workLower;
  existing.workUpper += cost.workUpper;
  if (weight > existing.heaviestWeight) {
    existing.heaviestWeight = weight;
    existing.origin = target.origin;
    existing.originResolve = target.originResolve;
  } else if (weight === existing.heaviestWeight) {
    const candidateOrigin = target.origin ?? target.originResolve!();
    if (compareOriginsDeterministic(candidateOrigin, resolveLazyMaterialOrigin(existing)) > 0) {
      existing.origin = candidateOrigin;
      existing.originResolve = undefined;
    }
  }
  return existing;
};

const creditSourceUsage = (
  survey: RawUsageSurvey,
  origin: MaterialOrigin,
  cost: UsageDelta,
  addToTotals: boolean,
): SourceTransformUsage | undefined =>
  creditSourceUsageTarget(
    survey,
    { sourceKey: sourceKeyOf(survey.registry.contentOrigins, origin), origin },
    cost,
    addToTotals,
  );

const registerUncertainChunkConsumer = (
  survey: RawUsageSurvey,
  usage: SourceTransformUsage | undefined,
  chunk: DiagYieldChunk,
  mult: number,
): void => {
  if (!usage || chunk.isExact || mult <= 0) {
    return;
  }
  usage.uncertainChunkMults.set(chunk, (usage.uncertainChunkMults.get(chunk) ?? 0) + mult);
  let consumers = survey.uncertainChunkConsumers.get(chunk);
  if (!consumers) {
    consumers = new Map();
    survey.uncertainChunkConsumers.set(chunk, consumers);
  }
  consumers.set(usage, (consumers.get(usage) ?? 0) + mult);
};

const registerUncertainTripleConsumer = (
  survey: RawUsageSurvey,
  usage: SourceTransformUsage | undefined,
  triple: DiagEntityTriple,
  mult: number,
): void => {
  if (!usage || triple.isExact || mult <= 0) {
    return;
  }
  usage.uncertainTripleMults.set(triple, (usage.uncertainTripleMults.get(triple) ?? 0) + mult);
  let consumers = survey.uncertainTripleConsumers.get(triple);
  if (!consumers) {
    consumers = new Map();
    survey.uncertainTripleConsumers.set(triple, consumers);
  }
  consumers.set(usage, (consumers.get(usage) ?? 0) + mult);
};

const creditSplitUsage = (
  survey: RawUsageSurvey,
  placers: ReadonlyMap<string, MaterialOrigin>,
  cost: UsageDelta,
  uncertain?: { readonly chunk?: DiagYieldChunk | undefined; readonly triple?: DiagEntityTriple | undefined },
): void => {
  if (placers.size === 0 || (cost.ops <= 0 && cost.entriesUpper <= 0 && cost.workUpper <= 0)) {
    return;
  }
  const sortedKeys = [...placers.keys()].sort(compareCodeUnits);
  const divisor = sortedKeys.length;
  const share: UsageDelta = {
    ops: cost.ops / divisor,
    entriesLower: cost.entriesLower / divisor,
    entriesUpper: cost.entriesUpper / divisor,
    workLower: cost.workLower / divisor,
    workUpper: cost.workUpper / divisor,
  };
  const mult = 1 / divisor;
  for (const key of sortedKeys) {
    const usage = creditSourceUsage(survey, placers.get(key)!, share, false);
    if (uncertain?.chunk) {
      registerUncertainChunkConsumer(survey, usage, uncertain.chunk, mult);
    }
    if (uncertain?.triple) {
      registerUncertainTripleConsumer(survey, usage, uncertain.triple, mult);
    }
  }
};

const resolveContentOrigin = (
  registry: Registry,
  candidate: MaterialOrigin,
  fallback: MaterialOrigin,
): MaterialOrigin => (registry.contentOrigins.has(`${candidate.section}:${candidate.id}`) ? candidate : fallback);

const aggregateRawRows = (rows: readonly YieldRow[]): Map<string, bigint> => {
  const rawByItem = new Map<string, bigint>();
  for (const row of rows) {
    if (row.count > 0) {
      rawByItem.set(row.item, (rawByItem.get(row.item) ?? 0n) + BigInt(row.count));
    }
  }
  return rawByItem;
};

const itemInstancesForQty = (registry: Registry, itemId: string, qty: bigint): bigint => {
  const def = registry.items.get(itemId);
  if (!def || qty <= 0n) {
    return 0n;
  }
  const limit = BigInt(itemStackLimit(def));
  return (qty + limit - 1n) / limit;
};

const componentMapFor = (fittedIndex: FittedItemIndex, ref: FittedCompRef): ReadonlyMap<string, bigint> =>
  ref.kind === 'model'
    ? indexedModelComponentFitted(fittedIndex, ref.model)
    : indexedComesWithComponentFitted(fittedIndex, ref.comesWith);

const countSetOverlap = (left: ReadonlySet<string>, right: ReadonlySet<string>): number => {
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  let overlap = 0;
  for (const key of smaller) {
    if (larger.has(key)) {
      overlap += 1;
    }
  }
  return overlap;
};

const canonicalComponentKey = (components: readonly { readonly ref: FittedCompRef }[]): string =>
  components
    .map(({ ref }) => ref.id)
    .sort((a, b) => a - b)
    .join(',');

interface DecomposedChunkCollector {
  readonly baseKeys: Set<string>;
  readonly extraQty: Map<string, bigint>;
  readonly modelMults: Map<ModelDef, bigint>;
  readonly cwMults: Map<string, bigint>;
  readonly customMaps: { readonly map: ReadonlyMap<string, bigint>; readonly multiplicity: bigint }[];
}

const collectItemSignatureIntoChunk = (
  fittedIndex: FittedItemIndex,
  itemId: string,
  qty: bigint,
  collector: DecomposedChunkCollector,
): number => {
  const sig = indexedItemFittedSignature(fittedIndex, itemId);
  collector.baseKeys.add(itemId);
  if (sig.distinctCount === 0) {
    return 1;
  }
  const instances = itemInstancesForQty(fittedIndex.registry, itemId, qty);
  if (sig.customCounts) {
    collector.customMaps.push({ map: sig.customCounts, multiplicity: instances });
    return 1 + sig.distinctCount;
  }
  for (const extra of sig.extraItems) {
    collector.baseKeys.add(extra);
    collector.extraQty.set(extra, (collector.extraQty.get(extra) ?? 0n) + instances);
  }
  for (const model of sig.models) {
    collector.modelMults.set(model, (collector.modelMults.get(model) ?? 0n) + instances);
  }
  if (sig.sharedComesWith !== undefined) {
    collector.cwMults.set(sig.sharedComesWith, (collector.cwMults.get(sig.sharedComesWith) ?? 0n) + instances);
  }
  return 1 + sig.distinctCount;
};

const internModelCompRef = (survey: RawUsageSurvey, model: ModelDef): FittedCompRef => {
  const existing = survey.modelCompRefs.get(model);
  if (existing) {
    return existing;
  }
  survey.nextCompRefId += 1;
  const size =
    survey.fittedIndex.modelDistinctCount.get(model) ?? indexedModelComponentFitted(survey.fittedIndex, model).size;
  const created: FittedCompRef = { kind: 'model', id: survey.nextCompRefId, model, size };
  survey.modelCompRefs.set(model, created);
  return created;
};

const internComesWithCompRef = (survey: RawUsageSurvey, comesWith: string): FittedCompRef => {
  const existing = survey.comesWithCompRefs.get(comesWith);
  if (existing) {
    return existing;
  }
  survey.nextCompRefId += 1;
  const size =
    survey.fittedIndex.comesWithDistinctCount.get(comesWith) ??
    indexedComesWithComponentFitted(survey.fittedIndex, comesWith).size;
  const created: FittedCompRef = { kind: 'comesWith', id: survey.nextCompRefId, comesWith, size };
  survey.comesWithCompRefs.set(comesWith, created);
  return created;
};

const buildChunkComponents = (
  survey: RawUsageSurvey,
  collector: DecomposedChunkCollector,
): { readonly ref: FittedCompRef; readonly multiplicity: bigint }[] => {
  const components: { readonly ref: FittedCompRef; readonly multiplicity: bigint }[] = [];
  for (const [model, multiplicity] of collector.modelMults) {
    components.push({ ref: internModelCompRef(survey, model), multiplicity });
  }
  for (const [comesWith, multiplicity] of collector.cwMults) {
    components.push({ ref: internComesWithCompRef(survey, comesWith), multiplicity });
  }
  return components;
};

const extractBaseFittedKeys = (
  baseKeys: ReadonlySet<string>,
  fittedTargets: ReadonlySet<string>,
): readonly string[] | undefined => {
  const fitted: string[] = [];
  for (const key of baseKeys) {
    if (fittedTargets.has(key)) {
      fitted.push(key);
    }
  }
  return fitted.length > 0 ? fitted : undefined;
};

const getChunkCompRefSet = (chunk: DiagYieldChunk): ReadonlySet<FittedCompRef> | undefined => {
  if (!chunk.components?.length) {
    return undefined;
  }
  if (!chunk.compRefSet) {
    chunk.compRefSet = new Set(chunk.components.map(({ ref }) => ref));
  }
  return chunk.compRefSet;
};

const isComponentMapCached = (fittedIndex: FittedItemIndex, ref: FittedCompRef): boolean =>
  ref.kind === 'model' ? fittedIndex.modelFitted.has(ref.model) : fittedIndex.comesWithFitted.has(ref.comesWith);

const tryExactSingleComponentChunk = (
  fittedIndex: FittedItemIndex,
  baseKeys: ReadonlySet<string>,
  baseFittedKeys: readonly string[] | undefined,
  ref: FittedCompRef,
): number | undefined => {
  if (!baseFittedKeys) {
    return baseKeys.size + ref.size;
  }
  if (isComponentMapCached(fittedIndex, ref)) {
    const compMap = componentMapFor(fittedIndex, ref);
    let overlap = 0;
    for (const key of baseFittedKeys) {
      if (compMap.has(key)) {
        overlap += 1;
      }
    }
    return baseKeys.size + compMap.size - overlap;
  }
  return undefined;
};

const finalizeMultiItemDiagChunk = (
  survey: RawUsageSurvey,
  meta: {
    readonly chunkId: number;
    readonly rawRows: number;
    readonly collapseWork: number;
    readonly expandedSum: number;
    readonly hasFitted: boolean;
    readonly rawByItem: ReadonlyMap<string, bigint>;
  },
  collector: DecomposedChunkCollector,
): DiagYieldChunk => {
  const { fittedIndex } = survey;
  const components = buildChunkComponents(survey, collector);
  const baseFittedKeys = extractBaseFittedKeys(collector.baseKeys, fittedIndex.fittedTargets);
  const extraQty = collector.extraQty.size > 0 ? collector.extraQty : undefined;
  const customMaps = collector.customMaps.length > 0 ? collector.customMaps : undefined;
  if (components.length === 0 && !customMaps) {
    const exact = collector.baseKeys.size;
    return {
      ...meta,
      distinctEntries: exact,
      lowerEntries: exact,
      upperEntries: exact,
      isExact: true,
      baseKeys: collector.baseKeys,
      baseFittedKeys,
      extraQty,
      selfOversized: false,
      refineWork: 0,
    };
  }
  if (components.length === 1 && !customMaps) {
    const exact = tryExactSingleComponentChunk(fittedIndex, collector.baseKeys, baseFittedKeys, components[0]!.ref);
    if (exact !== undefined) {
      return {
        ...meta,
        distinctEntries: exact,
        lowerEntries: exact,
        upperEntries: exact,
        isExact: true,
        baseKeys: collector.baseKeys,
        baseFittedKeys,
        extraQty,
        components,
        selfOversized: false,
        refineWork: 0,
      };
    }
  }
  let maxComp = 0;
  let sumComp = 0;
  for (const { ref } of components) {
    maxComp = Math.max(maxComp, ref.size);
    sumComp += ref.size;
  }
  for (const { map } of collector.customMaps) {
    maxComp = Math.max(maxComp, map.size);
    sumComp += map.size;
  }
  const lowerEntries = Math.max(collector.baseKeys.size, maxComp);
  const upperEntries = collector.baseKeys.size + sumComp;
  const compSigKey = !customMaps && components.length > 0 ? canonicalComponentKey(components) : undefined;
  return {
    ...meta,
    distinctEntries: upperEntries,
    lowerEntries,
    upperEntries,
    isExact: false,
    baseKeys: collector.baseKeys,
    baseFittedKeys,
    extraQty,
    components: components.length > 0 ? components : undefined,
    customMaps,
    compSigKey,
    selfOversized: false,
    refineWork: collector.baseKeys.size + sumComp,
  };
};

const finalizeSingleItemDiagChunk = (
  survey: RawUsageSurvey,
  meta: {
    readonly chunkId: number;
    readonly rawRows: number;
    readonly collapseWork: number;
    readonly expandedSum: number;
    readonly hasFitted: boolean;
  },
  singleItem: { readonly itemId: string; readonly qty: bigint },
  collector: DecomposedChunkCollector,
): DiagYieldChunk => {
  const components = buildChunkComponents(survey, collector);
  const baseFittedKeys = extractBaseFittedKeys(collector.baseKeys, survey.fittedIndex.fittedTargets);
  const customMaps = collector.customMaps.length > 0 ? collector.customMaps : undefined;
  const compSigKey = !customMaps && components.length > 0 ? canonicalComponentKey(components) : undefined;
  return {
    ...meta,
    distinctEntries: meta.expandedSum,
    lowerEntries: meta.expandedSum,
    upperEntries: meta.expandedSum,
    isExact: true,
    singleItem,
    baseKeys: collector.baseKeys,
    baseFittedKeys,
    extraQty: collector.extraQty.size > 0 ? collector.extraQty : undefined,
    components: components.length > 0 ? components : undefined,
    customMaps,
    compSigKey,
    selfOversized: false,
    refineWork: 0,
  };
};

const buildDiagChunk = (survey: RawUsageSurvey, rows: readonly YieldRow[], rawRows: number): DiagYieldChunk => {
  const { fittedIndex } = survey;
  if (rawRows === 0) {
    return EMPTY_DIAG_CHUNK;
  }
  survey.nextChunkId += 1;
  const chunkId = survey.nextChunkId;
  if (rawRows > MAX_RAW_MATERIAL_WORK) {
    return oversizedDiagChunk(chunkId, rawRows, rawRows);
  }
  const rawByItem = aggregateRawRows(rows);
  if (rawByItem.size === 0) {
    return {
      chunkId,
      rawRows,
      collapseWork: rawRows,
      distinctEntries: 0,
      lowerEntries: 0,
      upperEntries: 0,
      isExact: true,
      hasFitted: false,
      selfOversized: false,
      expandedSum: 0,
      refineWork: 0,
    };
  }
  const collector: DecomposedChunkCollector = {
    baseKeys: new Set(),
    extraQty: new Map(),
    modelMults: new Map(),
    cwMults: new Map(),
    customMaps: [],
  };
  let arrayWork = rawRows;
  let expandedSum = 0;
  let hasFitted = false;
  for (const [itemId, qty] of rawByItem) {
    const itemWork = collectItemSignatureIntoChunk(fittedIndex, itemId, qty, collector);
    if (itemWork > 1) {
      hasFitted = true;
    }
    expandedSum += itemWork;
    arrayWork += itemWork;
    if (arrayWork > MAX_RAW_MATERIAL_WORK) {
      return oversizedDiagChunk(chunkId, rawRows, arrayWork, hasFitted);
    }
  }
  if (rawByItem.size === 1) {
    const [itemId, qty] = [...rawByItem.entries()][0]!;
    return finalizeSingleItemDiagChunk(
      survey,
      { chunkId, rawRows, collapseWork: arrayWork, expandedSum, hasFitted },
      { itemId, qty },
      collector,
    );
  }
  return finalizeMultiItemDiagChunk(
    survey,
    { chunkId, rawRows, collapseWork: arrayWork, expandedSum, hasFitted, rawByItem },
    collector,
  );
};

const recordCollapseOwner = <K>(
  survey: RawUsageSurvey,
  ownersMap: Map<K, SharedCollapseCharge>,
  key: K,
  entry: { readonly collapseWork: number; readonly ownerOrigin: MaterialOrigin },
): void => {
  if (entry.collapseWork <= 0) {
    return;
  }
  let charge = ownersMap.get(key);
  if (!charge) {
    charge = { collapseWork: entry.collapseWork, owners: new Map() };
    ownersMap.set(key, charge);
  }
  const sourceKey = sourceKeyOf(survey.registry.contentOrigins, entry.ownerOrigin);
  charge.owners.set(sourceKey, pickBetterOrigin(charge.owners.get(sourceKey), entry.ownerOrigin));
};

const diagCollapseArray = (
  survey: RawUsageSurvey,
  rows: readonly YieldRow[],
  ownerOrigin: MaterialOrigin,
): DiagYieldChunk => {
  if (rows.length === 0) {
    return EMPTY_DIAG_CHUNK;
  }
  let chunk = survey.diagArrays.get(rows);
  if (!chunk) {
    chunk = buildDiagChunk(survey, rows, rows.length);
    survey.diagArrays.set(rows, chunk);
  }
  recordCollapseOwner(survey, survey.arrayOwners, rows, { collapseWork: chunk.collapseWork, ownerOrigin });
  return chunk;
};

const diagCollapseDisassembly = (
  survey: RawUsageSurvey,
  work: RecoveryWork,
  ownerOrigin: MaterialOrigin,
): DiagYieldChunk => {
  const rawRows = work.yields.length;
  if (rawRows === 0) {
    return EMPTY_DIAG_CHUNK;
  }
  let chunk = survey.diagDisassemblies.get(work);
  if (!chunk) {
    if (rawRows > MAX_RAW_MATERIAL_WORK) {
      survey.nextChunkId += 1;
      chunk = oversizedDiagChunk(survey.nextChunkId, rawRows, rawRows);
    } else {
      chunk = buildDiagChunk(survey, maxRecoveryOutputs(survey.registry, work, survey.toolLevels), rawRows);
    }
    survey.diagDisassemblies.set(work, chunk);
  }
  recordCollapseOwner(survey, survey.disassemblyOwners, work, { collapseWork: chunk.collapseWork, ownerOrigin });
  return chunk;
};

const diagCollapseSingleItem = (survey: RawUsageSurvey, row: YieldRow, ownerOrigin: MaterialOrigin): DiagYieldChunk => {
  if (row.count <= 0) {
    return EMPTY_DIAG_CHUNK;
  }
  const key = `${row.item}:${row.count}`;
  let chunk = survey.diagSingles.get(key);
  if (!chunk) {
    survey.nextChunkId += 1;
    const collector: DecomposedChunkCollector = {
      baseKeys: new Set(),
      extraQty: new Map(),
      modelMults: new Map(),
      cwMults: new Map(),
      customMaps: [],
    };
    const expandedSum = collectItemSignatureIntoChunk(survey.fittedIndex, row.item, BigInt(row.count), collector);
    const components = buildChunkComponents(survey, collector);
    const baseFittedKeys = extractBaseFittedKeys(collector.baseKeys, survey.fittedTargets);
    const customMaps = collector.customMaps.length > 0 ? collector.customMaps : undefined;
    const compSigKey = !customMaps && components.length > 0 ? canonicalComponentKey(components) : undefined;
    chunk = {
      chunkId: survey.nextChunkId,
      rawRows: 1,
      collapseWork: expandedSum,
      distinctEntries: expandedSum,
      lowerEntries: expandedSum,
      upperEntries: expandedSum,
      isExact: true,
      singleItem: { itemId: row.item, qty: BigInt(row.count) },
      baseKeys: collector.baseKeys,
      baseFittedKeys,
      extraQty: collector.extraQty.size > 0 ? collector.extraQty : undefined,
      components: components.length > 0 ? components : undefined,
      customMaps,
      compSigKey,
      hasFitted: expandedSum > 1,
      selfOversized: false,
      expandedSum,
      refineWork: 0,
    };
    survey.diagSingles.set(key, chunk);
  }
  recordCollapseOwner(survey, survey.singleOwners, key, { collapseWork: chunk.collapseWork, ownerOrigin });
  return chunk;
};

const diagHousingSummary = (survey: RawUsageSurvey, blueprint: PartBlueprintDef): SeededHousingPartSummary => {
  const cached = survey.housingSummaries.get(blueprint.id);
  if (cached) {
    return cached;
  }
  const summary = seededHousingPartSummary(blueprint);
  survey.housingSummaries.set(blueprint.id, summary);
  return summary;
};

const surveyBlueprint = (
  survey: RawUsageSurvey,
  blueprint: PartBlueprintDef,
  fallbackOrigin: MaterialOrigin,
): DiagBlueprintSurvey => {
  const cached = survey.blueprintCache.get(blueprint.id);
  if (cached) {
    return cached;
  }
  const summary = diagHousingSummary(survey, blueprint);
  const bpOrigin = resolveContentOrigin(
    survey.registry,
    { section: 'partBlueprints', id: blueprint.id, path: '.slots' },
    fallbackOrigin,
  );
  const fixedChunk = diagCollapseArray(survey, summary.fixed, bpOrigin);
  let failureGroupOps = 0;
  let failureGroupEntries = 0;
  for (const group of summary.failureGroups) {
    if (group.initial !== undefined) {
      const initChunk = diagCollapseSingleItem(survey, { item: group.initial, count: 1 }, bpOrigin);
      failureGroupOps += 1;
      failureGroupEntries += 1 + initChunk.distinctEntries;
    }
    let failEntries = 3;
    if (group.failed !== undefined) {
      const failChunk = diagCollapseSingleItem(survey, { item: group.failed, count: 1 }, bpOrigin);
      failEntries += failChunk.distinctEntries;
    }
    failureGroupOps += 1;
    failureGroupEntries += failEntries;
  }
  const built: DiagBlueprintSurvey = {
    fixedChunk,
    failureGroupCount: summary.failureGroups.length,
    failureGroupOps,
    failureGroupEntries,
  };
  survey.blueprintCache.set(blueprint.id, built);
  return built;
};

interface PlacedWorldRoots {
  readonly blocks: Map<string, Map<string, MaterialOrigin>>;
  readonly entities: Map<string, Map<string, MaterialOrigin>>;
  readonly boardings: Map<string, Map<string, MaterialOrigin>>;
}

const recordRecipeWorldRoots = (registry: Registry, recipe: RecipeDef, roots: PlacedWorldRoots): void => {
  const { result } = recipe;
  if ('item' in result) {
    return;
  }
  const resultOrigin: MaterialOrigin = { section: 'recipes', id: recipe.id, path: '.result' };
  const sourceKey = sourceKeyOf(registry.contentOrigins, resultOrigin);
  if ('block' in result) {
    for (const id of placedBlockIds(recipe)) {
      recordPlacedWorldRoot(roots.blocks, id, sourceKey, resultOrigin);
    }
  } else if ('boarding' in result) {
    recordPlacedWorldRoot(roots.boardings, result.boarding, sourceKey, resultOrigin);
  } else {
    recordPlacedWorldRoot(roots.entities, result.entity, sourceKey, resultOrigin);
  }
};

const collectPlacedWorldRoots = (registry: Registry): PlacedWorldRoots => {
  const roots: PlacedWorldRoots = { blocks: new Map(), entities: new Map(), boardings: new Map() };
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' || countSolidInputs(recipe) === undefined) {
      continue;
    }
    recordRecipeWorldRoots(registry, recipe, roots);
  }
  return roots;
};

const discoverItemRoutes = (survey: RawUsageSurvey): void => {
  for (const itemId of [...survey.registry.items.keys()].sort(compareCodeUnits)) {
    const item = survey.registry.items.get(itemId)!;
    if (item.disassembly) {
      const origin: MaterialOrigin = { section: 'items', id: item.id, path: '.disassembly.yields' };
      survey.itemRoutes.push({
        itemId: item.id,
        origin,
        chunk: diagCollapseDisassembly(survey, item.disassembly, origin),
      });
    }
    if (item.salvage?.length) {
      const origin: MaterialOrigin = { section: 'items', id: item.id, path: '.salvage' };
      survey.itemRoutes.push({ itemId: item.id, origin, chunk: diagCollapseArray(survey, item.salvage, origin) });
    }
    if (item.unpack && !item.unpack.inPlace) {
      const origin: MaterialOrigin = { section: 'items', id: item.id, path: '.unpack' };
      survey.itemRoutes.push({ itemId: item.id, origin, chunk: diagCollapseSingleItem(survey, item.unpack, origin) });
    }
  }
};

const discoverBoardingRoutes = (
  survey: RawUsageSurvey,
  placedBoardings: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>,
): void => {
  for (const boardingId of [...placedBoardings.keys()].sort(compareCodeUnits)) {
    const placers = placedBoardings.get(boardingId)!;
    const takeApart = survey.registry.boardings.get(boardingId)?.takeApart;
    if (!takeApart) {
      continue;
    }
    const fallback = placers.get([...placers.keys()].sort(compareCodeUnits)[0]!)!;
    const ownerOrigin = resolveContentOrigin(
      survey.registry,
      { section: 'boardings', id: boardingId, path: '.takeApart' },
      fallback,
    );
    survey.boardingRoutes.push({ placers, chunk: diagCollapseDisassembly(survey, takeApart, ownerOrigin) });
  }
};

const discoverEntityRouteChunks = (
  survey: RawUsageSurvey,
  entityId: string,
  furniture: FurnitureDef | undefined,
  fallback: MaterialOrigin,
): DiagYieldChunk[] => {
  const routeChunks: DiagYieldChunk[] = [];
  if (furniture?.takeApart?.yield) {
    const taOrigin = resolveContentOrigin(
      survey.registry,
      { section: 'furniture', id: entityId, path: '.takeApart.yield' },
      fallback,
    );
    routeChunks.push(diagCollapseDisassembly(survey, furniture.takeApart.yield, taOrigin));
  }
  if (furniture?.ruin?.debris) {
    const debrisOrigin = resolveContentOrigin(
      survey.registry,
      { section: 'furniture', id: entityId, path: '.ruin.debris' },
      fallback,
    );
    routeChunks.push(diagCollapseArray(survey, furniture.ruin.debris, debrisOrigin));
  }
  return routeChunks.length > 0 ? routeChunks : [EMPTY_DIAG_CHUNK];
};

const discoverEntityRoutes = (
  survey: RawUsageSurvey,
  placedEntities: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>,
): void => {
  for (const entityId of [...placedEntities.keys()].sort(compareCodeUnits)) {
    const placers = placedEntities.get(entityId)!;
    const fallback = placers.get([...placers.keys()].sort(compareCodeUnits)[0]!)!;
    const furniture = survey.registry.furniture.get(entityId);
    const blueprint = housingBlueprint(survey.registry, entityId);
    const bp = blueprint
      ? surveyBlueprint(survey, blueprint, fallback)
      : { fixedChunk: EMPTY_DIAG_CHUNK, failureGroupCount: 0, failureGroupOps: 0, failureGroupEntries: 0 };
    const shardRow = windowShardRow(furniture);
    const shardOrigin = resolveContentOrigin(
      survey.registry,
      { section: 'furniture', id: entityId, path: '.window.shards' },
      fallback,
    );
    const shardChunk = shardRow ? diagCollapseSingleItem(survey, shardRow, shardOrigin) : EMPTY_DIAG_CHUNK;
    const routes = discoverEntityRouteChunks(survey, entityId, furniture, fallback);
    survey.entityRoutes.push({
      placers,
      failureGroupCount: bp.failureGroupCount,
      failureGroupOps: bp.failureGroupOps,
      failureGroupEntries: bp.failureGroupEntries,
      triples: routes.map((extra) => {
        survey.nextTripleId += 1;
        return {
          tripleId: survey.nextTripleId,
          chunks: [bp.fixedChunk, shardChunk, extra] as const,
          primaryIdx: 0,
          lowerEntries: 0,
          upperEntries: 0,
          isExact: true,
          refineWork: 0,
        };
      }),
    });
  }
};

const blockYieldOwnerOrigin = (
  registry: Registry,
  id: string,
  items: readonly YieldRow[],
  fallback: MaterialOrigin,
): MaterialOrigin => {
  const block = registry.blocks[registry.blockIds.get(id) ?? -1];
  if (!block) {
    return fallback;
  }
  if (block.fallsTo && 'yields' in block.fallsTo && block.fallsTo.yields === items) {
    return resolveContentOrigin(registry, { section: 'blocks', id, path: '.fallsTo.yields' }, fallback);
  }
  const material = registry.blockMaterials.get(block.material);
  if (material) {
    const path = material.rubble === items ? '.rubble' : '.fallsTo.yields';
    return resolveContentOrigin(registry, { section: 'blockMaterials', id: material.id, path }, fallback);
  }
  return fallback;
};

const collectReachableBlockSteps = (
  survey: RawUsageSurvey,
  sortedSeeds: readonly string[],
): {
  readonly nextByBlock: Map<string, readonly string[]>;
  readonly discovered: { readonly id: string; readonly yields: readonly { readonly items: readonly YieldRow[] }[] }[];
  readonly yieldedItems: Set<string>;
} => {
  const nextByBlock = new Map<string, readonly string[]>();
  const discovered: { readonly id: string; readonly yields: readonly { readonly items: readonly YieldRow[] }[] }[] = [];
  const yieldedItems = new Set<string>();
  const collectItems = survey.fittedIndex.comesWithRefCount.size > 0;
  const seenYieldArrays = collectItems ? new Set<readonly YieldRow[]>() : undefined;
  const queue = [...sortedSeeds];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (nextByBlock.has(id)) {
      continue;
    }
    const step = blockTransitions(survey.registry, id, survey.rubbleIds);
    nextByBlock.set(id, step.nextBlocks);
    discovered.push({ id, yields: step.yields });
    if (seenYieldArrays) {
      for (const { items } of step.yields) {
        addYieldRowsToSet(yieldedItems, items, seenYieldArrays);
      }
    }
    for (const next of step.nextBlocks) {
      if (!nextByBlock.has(next)) {
        queue.push(next);
      }
    }
  }
  return { nextByBlock, discovered, yieldedItems };
};

const discoverBlockGraph = (
  survey: RawUsageSurvey,
  placedBlocks: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>,
): DiagBlockGraph => {
  const sortedSeeds = [...placedBlocks.keys()].sort(compareCodeUnits);
  if (sortedSeeds.length === 0) {
    return { nextByBlock: new Map(), yieldChunksByBlock: new Map() };
  }
  const firstPlacers = placedBlocks.get(sortedSeeds[0]!)!;
  const fallbackOrigin = firstPlacers.get([...firstPlacers.keys()].sort(compareCodeUnits)[0]!)!;
  const { nextByBlock, discovered, yieldedItems } = collectReachableBlockSteps(survey, sortedSeeds);
  prewarmFittedItemSignatures(survey.fittedIndex, yieldedItems);
  const yieldChunksByBlock = new Map<string, readonly DiagYieldChunk[]>();
  for (const { id, yields } of discovered) {
    const blockPlacers = placedBlocks.get(id);
    const blockFallback = blockPlacers
      ? blockPlacers.get([...blockPlacers.keys()].sort(compareCodeUnits)[0]!)!
      : fallbackOrigin;
    const chunks: DiagYieldChunk[] = [];
    for (const { items } of yields) {
      chunks.push(diagCollapseArray(survey, items, blockYieldOwnerOrigin(survey.registry, id, items, blockFallback)));
    }
    yieldChunksByBlock.set(id, chunks);
  }
  return { nextByBlock, yieldChunksByBlock };
};

const sourceBalanceForQty = (distinctEntries: number, sourceQty: bigint | undefined): number => {
  if (sourceQty === undefined || sourceQty <= 0n) {
    return distinctEntries + 1;
  }
  return sourceQty === 1n ? distinctEntries - 1 : distinctEntries;
};

const buildComponentUnionSet = (fittedIndex: FittedItemIndex, refs: readonly FittedCompRef[]): Set<string> => {
  const union = new Set<string>();
  for (const ref of refs) {
    for (const key of componentMapFor(fittedIndex, ref).keys()) {
      union.add(key);
    }
  }
  return union;
};

const computeCustomUnionSize = (
  fittedIndex: FittedItemIndex,
  baseKeys: ReadonlySet<string>,
  components: readonly FittedCompRef[] | undefined,
  customMaps: readonly ReadonlyMap<string, bigint>[] | undefined,
): number => {
  const union = new Set<string>(baseKeys);
  for (const ref of components ?? []) {
    for (const key of componentMapFor(fittedIndex, ref).keys()) {
      union.add(key);
    }
  }
  for (const map of customMaps ?? []) {
    for (const key of map.keys()) {
      union.add(key);
    }
  }
  return union.size;
};

const addToCompSigGroup = (
  byCompSig: Map<string, CompSigGroup>,
  sigKey: string,
  refs: readonly FittedCompRef[],
  item: DiagYieldChunk,
): number => {
  let addedWork = 0;
  let group = byCompSig.get(sigKey);
  if (!group) {
    group = { sigKey, refs, items: [] };
    byCompSig.set(sigKey, group);
    for (const ref of refs) {
      addedWork += ref.size;
    }
  }
  group.items.push(item);
  return addedWork;
};

const collectUncertainDiagChunks = (
  survey: RawUsageSurvey,
): {
  readonly byCompSig: Map<string, CompSigGroup>;
  readonly customChunks: DiagYieldChunk[];
  readonly totalWork: number;
} => {
  const byCompSig = new Map<string, CompSigGroup>();
  const customChunks: DiagYieldChunk[] = [];
  const seen = new Set<DiagYieldChunk>();
  let totalWork = 0;
  for (const chunk of [...survey.diagArrays.values(), ...survey.diagDisassemblies.values()]) {
    if (chunk.isExact || chunk.selfOversized || seen.has(chunk)) {
      continue;
    }
    seen.add(chunk);
    if (chunk.compSigKey !== undefined && chunk.components) {
      totalWork += addToCompSigGroup(
        byCompSig,
        chunk.compSigKey,
        chunk.components.map(({ ref }) => ref),
        chunk,
      );
      totalWork += chunk.baseKeys?.size ?? 0;
    } else {
      customChunks.push(chunk);
      totalWork += chunk.refineWork;
    }
  }
  return { byCompSig, customChunks, totalWork };
};

interface ComponentPartition {
  readonly compIndex: Map<FittedCompRef, number>;
  readonly keyToClass: Map<string, number>;
  readonly classWeight: number[];
  readonly compToClasses: number[][];
  readonly layerAllPresent: Map<DiagYieldChunk, boolean>;
  readonly layerClassWork: Map<DiagYieldChunk, number>;
  readonly primaryLayerWork: Map<string, number>;
  overlapChecksRemaining: number;
}

interface PartitionBuildState {
  readonly keyToClass: Map<string, number>;
  readonly classWeight: number[];
  readonly classParent: number[];
  readonly classComp: number[];
}

const allocPartitionClass = (state: PartitionBuildState, parent: number, compIdx: number): number => {
  const cls = state.classWeight.length;
  state.classWeight.push(0);
  state.classParent.push(parent);
  state.classComp.push(compIdx);
  return cls;
};

const refinePartitionWithComponent = (state: PartitionBuildState, compIdx: number, keys: Iterable<string>): void => {
  const splitMap = new Map<number, number>();
  let freshClass = -1;
  for (const key of keys) {
    const prev = state.keyToClass.get(key);
    if (prev === undefined) {
      if (freshClass < 0) {
        freshClass = allocPartitionClass(state, -1, compIdx);
      }
      state.keyToClass.set(key, freshClass);
      state.classWeight[freshClass]! += 1;
      continue;
    }
    let next = splitMap.get(prev);
    if (next === undefined) {
      next = allocPartitionClass(state, prev, compIdx);
      splitMap.set(prev, next);
    }
    state.keyToClass.set(key, next);
    state.classWeight[prev]! -= 1;
    state.classWeight[next]! += 1;
  }
};

const buildPartitionCompToClasses = (compCount: number, state: PartitionBuildState): number[][] => {
  const compToClasses: number[][] = Array.from({ length: compCount }, () => []);
  for (let cls = 0; cls < state.classWeight.length; cls += 1) {
    if (state.classWeight[cls]! <= 0) {
      continue;
    }
    let cur = cls;
    while (cur >= 0) {
      compToClasses[state.classComp[cur]!]!.push(cls);
      cur = state.classParent[cur]!;
    }
  }
  return compToClasses;
};

const buildComponentPartition = (
  fittedIndex: FittedItemIndex,
  compList: readonly FittedCompRef[],
  compIndex: Map<FittedCompRef, number>,
): ComponentPartition => {
  const state: PartitionBuildState = {
    keyToClass: new Map(),
    classWeight: [],
    classParent: [],
    classComp: [],
  };
  for (let c = 0; c < compList.length; c += 1) {
    refinePartitionWithComponent(state, c, componentMapFor(fittedIndex, compList[c]!).keys());
  }
  return {
    compIndex,
    keyToClass: state.keyToClass,
    classWeight: state.classWeight,
    compToClasses: buildPartitionCompToClasses(compList.length, state),
    layerAllPresent: new Map(),
    layerClassWork: new Map(),
    primaryLayerWork: new Map(),
    overlapChecksRemaining: MAX_RAW_MATERIAL_WORK,
  };
};

interface CompSigGroup {
  readonly sigKey: string;
  readonly refs: readonly FittedCompRef[];
  readonly items: DiagYieldChunk[];
}

interface ExtraCompTripleGroup {
  readonly extraSigKey: string;
  readonly extraCompLayers: readonly DiagYieldChunk[];
  readonly extraCompCount: number;
  readonly triples: DiagEntityTriple[];
}

interface PrimaryTripleBatch {
  readonly primaryKey: string;
  readonly primaryCompSigKey?: string | undefined;
  readonly primaryCompSigId: number;
  readonly repPrimary: DiagYieldChunk;
  readonly extraGroups: Map<string, ExtraCompTripleGroup>;
}

const internCompSig = (survey: RawUsageSurvey, key: string): number => {
  if (key === '') {
    return 0;
  }
  const existing = survey.compSigIds.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const next = survey.compSigIds.size + 1;
  survey.compSigIds.set(key, next);
  return next;
};

const chunkCompSigId = (survey: RawUsageSurvey, chunk: DiagYieldChunk): number => {
  if (chunk.compSigId !== undefined) {
    return chunk.compSigId;
  }
  if (!chunk.components?.length) {
    chunk.compSigId = 0;
    return 0;
  }
  if (chunk.customMaps) {
    chunk.compSigId = -chunk.chunkId;
    return chunk.compSigId;
  }
  if (chunk.compSigKey !== undefined) {
    chunk.compSigId = internCompSig(survey, chunk.compSigKey);
    return chunk.compSigId;
  }
  if (chunk.components.length === 1) {
    chunk.compSigId = internCompSig(survey, String(chunk.components[0]!.ref.id));
    return chunk.compSigId;
  }
  chunk.compSigId = -chunk.chunkId;
  return chunk.compSigId;
};

const chunkPrimaryBatchKey = (survey: RawUsageSurvey, chunk: DiagYieldChunk): string => {
  const sigId = chunkCompSigId(survey, chunk);
  return sigId > 0 ? `s:${sigId}` : `c:${chunk.chunkId}`;
};

const chunkCompRefs = (chunk: DiagYieldChunk): readonly FittedCompRef[] => {
  if (!chunk.components?.length) {
    return [];
  }
  if (!chunk.compRefs) {
    chunk.compRefs = chunk.components.map(({ ref }) => ref);
  }
  return chunk.compRefs;
};

const chunkCompSizeSum = (chunk: DiagYieldChunk): number => {
  if (chunk.compSizeSum !== undefined) {
    return chunk.compSizeSum;
  }
  let sum = 0;
  for (const { ref } of chunk.components ?? []) {
    sum += ref.size;
  }
  chunk.compSizeSum = sum;
  return sum;
};

const addBatchComponentsToPartition = (
  batch: PrimaryTripleBatch,
  addRef: (ref: FittedCompRef) => void,
  seenLayers: Set<DiagYieldChunk>,
): void => {
  for (const { ref } of batch.repPrimary.components ?? []) {
    addRef(ref);
  }
  for (const extraGroup of batch.extraGroups.values()) {
    for (const layer of extraGroup.extraCompLayers) {
      if (seenLayers.has(layer)) {
        continue;
      }
      seenLayers.add(layer);
      for (const { ref } of layer.components ?? []) {
        addRef(ref);
      }
    }
  }
};

const collectPartitionComponents = (
  byCompSig: ReadonlyMap<string, CompSigGroup>,
  primaryBatches: readonly PrimaryTripleBatch[],
): {
  readonly compIndex: Map<FittedCompRef, number>;
  readonly compList: FittedCompRef[];
  readonly totalCompSize: number;
} => {
  const compIndex = new Map<FittedCompRef, number>();
  const compList: FittedCompRef[] = [];
  let totalCompSize = 0;
  const addRef = (ref: FittedCompRef): void => {
    if (!compIndex.has(ref)) {
      compIndex.set(ref, compList.length);
      compList.push(ref);
      totalCompSize += ref.size;
    }
  };
  for (const { refs } of byCompSig.values()) {
    for (const ref of refs) {
      addRef(ref);
    }
  }
  const seenLayers = new Set<DiagYieldChunk>();
  for (const batch of primaryBatches) {
    addBatchComponentsToPartition(batch, addRef, seenLayers);
  }
  return { compIndex, compList, totalCompSize };
};

const estimateCompSigPartitionWork = (partition: ComponentPartition, group: CompSigGroup): number => {
  let work = 0;
  for (const ref of group.refs) {
    work += partition.compToClasses[partition.compIndex.get(ref)!]!.length;
  }
  for (const chunk of group.items) {
    work += chunk.baseFittedKeys?.length ?? 0;
  }
  return Math.max(1, work);
};

const applyPartitionToCompSigGroup = (
  partition: ComponentPartition,
  stamp: Int32Array,
  curStamp: number,
  group: CompSigGroup,
): void => {
  let compUnionSize = 0;
  for (const ref of group.refs) {
    for (const cls of partition.compToClasses[partition.compIndex.get(ref)!]!) {
      if (stamp[cls] !== curStamp) {
        stamp[cls] = curStamp;
        compUnionSize += partition.classWeight[cls]!;
      }
    }
  }
  for (const chunk of group.items) {
    const baseKeys = chunk.baseKeys!;
    let overlap = 0;
    for (const key of chunk.baseFittedKeys ?? []) {
      const cls = partition.keyToClass.get(key);
      if (cls !== undefined && stamp[cls] === curStamp) {
        overlap += 1;
      }
    }
    const exact = baseKeys.size + compUnionSize - overlap;
    chunk.distinctEntries = exact;
    chunk.lowerEntries = exact;
    chunk.upperEntries = exact;
    chunk.isExact = true;
  }
};

const partitionHasLayerRefs = (partition: ComponentPartition, layer: DiagYieldChunk): boolean => {
  const cached = partition.layerAllPresent.get(layer);
  if (cached !== undefined) {
    return cached;
  }
  const present = (layer.components ?? []).every(({ ref }) => partition.compIndex.has(ref));
  partition.layerAllPresent.set(layer, present);
  return present;
};

const partitionHasAllLayers = (partition: ComponentPartition, layers: readonly DiagYieldChunk[]): boolean =>
  layers.every((layer) => partitionHasLayerRefs(partition, layer));

const partitionHasAllRefs = (partition: ComponentPartition, refs: readonly FittedCompRef[]): boolean =>
  refs.every((ref) => partition.compIndex.has(ref));

const resolveChunkExactWithPartition = (
  partition: ComponentPartition,
  chunk: DiagYieldChunk,
  stamp: Int32Array,
  curStamp: number,
): number | undefined => {
  if (!chunk.components || chunk.customMaps) {
    return undefined;
  }
  const refs = chunkCompRefs(chunk);
  if (!partitionHasAllRefs(partition, refs)) {
    return undefined;
  }
  let compUnionSize = 0;
  for (const ref of refs) {
    for (const cls of partition.compToClasses[partition.compIndex.get(ref)!]!) {
      if (stamp[cls] !== curStamp) {
        stamp[cls] = curStamp;
        compUnionSize += partition.classWeight[cls]!;
      }
    }
  }
  let overlap = 0;
  for (const key of chunk.baseFittedKeys ?? []) {
    const cls = partition.keyToClass.get(key);
    if (cls !== undefined && stamp[cls] === curStamp) {
      overlap += 1;
    }
  }
  return chunk.baseKeys!.size + compUnionSize - overlap;
};

const MAX_PRIMARY_BITSET_WORDS = 65_536;
const MAX_PRIMARY_BASE_ONLY_ENTRIES = 16_384;

const MAX_CUMULATIVE_PRIMARY_BITSET_WORDS = 131_072;

interface PartitionStampCursor {
  readonly stamp: Int32Array;
  curStamp: number;
  readonly primaryStamp: Int32Array;
  primaryMark: number;
  readonly seenPrimaryCompSigs: Set<number>;
  readonly primaryBitsets: Map<number, Uint32Array>;
  bitsetWords: number;
  totalBitsetWordsAllocated: number;
  readonly primaryBaseOnly: Map<DiagYieldChunk, Map<number, number> | undefined>;
  baseOnlyEntries: number;
  activePrimaryBitset?: Uint32Array | undefined;
  activePrimaryCompSigId?: number | undefined;
  activePrimaryChunk?: DiagYieldChunk | undefined;
  activePrimaryBaseOnlyInClass?: Map<number, number> | undefined;
}

const createPartitionStampCursor = (partition: ComponentPartition): PartitionStampCursor => ({
  stamp: new Int32Array(partition.classWeight.length),
  curStamp: 0,
  primaryStamp: new Int32Array(partition.classWeight.length),
  primaryMark: 0,
  seenPrimaryCompSigs: new Set(),
  primaryBitsets: new Map(),
  bitsetWords: 0,
  totalBitsetWordsAllocated: 0,
  primaryBaseOnly: new Map(),
  baseOnlyEntries: 0,
});

const nextPartitionStamp = (cursor: PartitionStampCursor, count: number): number => {
  if (cursor.curStamp + count >= 0x7f_ff_ff_f0) {
    cursor.stamp.fill(0);
    cursor.curStamp = 0;
  }
  const start = cursor.curStamp + 1;
  cursor.curStamp += count;
  return start;
};

const nextPrimaryMark = (cursor: PartitionStampCursor): number => {
  if (cursor.primaryMark + 1 >= 0x7f_ff_ff_f0) {
    cursor.primaryStamp.fill(0);
    cursor.primaryMark = 0;
  }
  cursor.primaryMark += 1;
  return cursor.primaryMark;
};

const isPrimaryClassStamped = (cursor: PartitionStampCursor, cls: number): boolean =>
  cursor.activePrimaryBitset === undefined
    ? cursor.primaryStamp[cls] === cursor.primaryMark
    : ((cursor.activePrimaryBitset[cls >>> 5]! >>> (cls & 31)) & 1) !== 0;

const touchPrimaryBitset = (cursor: PartitionStampCursor, compSigId: number): Uint32Array | undefined => {
  const cached = cursor.primaryBitsets.get(compSigId);
  if (cached) {
    cursor.primaryBitsets.delete(compSigId);
    cursor.primaryBitsets.set(compSigId, cached);
  }
  return cached;
};

const cachePrimaryBitset = (cursor: PartitionStampCursor, compSigId: number, bitset: Uint32Array): void => {
  while (cursor.bitsetWords + bitset.length > MAX_PRIMARY_BITSET_WORDS) {
    const oldest = cursor.primaryBitsets.entries().next();
    if (oldest.done) {
      break;
    }
    cursor.primaryBitsets.delete(oldest.value[0]);
    cursor.bitsetWords -= oldest.value[1].length;
  }
  cursor.primaryBitsets.set(compSigId, bitset);
  cursor.bitsetWords += bitset.length;
};

const buildPrimaryBitset = (partition: ComponentPartition, primary: DiagYieldChunk, words: number): Uint32Array => {
  const bitset = new Uint32Array(words);
  for (const { ref } of primary.components ?? []) {
    for (const cls of partition.compToClasses[partition.compIndex.get(ref)!]!) {
      bitset[cls >>> 5] = bitset[cls >>> 5]! | (1 << (cls & 31));
    }
  }
  return bitset;
};

const countPrimaryClassTouches = (partition: ComponentPartition, primary: DiagYieldChunk): number => {
  let touches = 0;
  for (const { ref } of primary.components ?? []) {
    touches += partition.compToClasses[partition.compIndex.get(ref)!]!.length;
  }
  return touches;
};

const shouldPromotePrimaryBitset = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  primary: DiagYieldChunk,
  words: number,
): boolean => {
  const compSigId = primary.compSigId ?? 0;
  if (
    compSigId <= 0 ||
    !cursor.seenPrimaryCompSigs.has(compSigId) ||
    words > MAX_PRIMARY_BITSET_WORDS ||
    cursor.totalBitsetWordsAllocated + words > MAX_CUMULATIVE_PRIMARY_BITSET_WORDS
  ) {
    return false;
  }
  return countPrimaryClassTouches(partition, primary) >= Math.max(16, words);
};

const stampPrimaryComponentsInPartition = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  primary: DiagYieldChunk,
): void => {
  const compSigId = primary.compSigId ?? 0;
  if (compSigId > 0) {
    const cached = touchPrimaryBitset(cursor, compSigId);
    if (cached) {
      cursor.activePrimaryBitset = cached;
      cursor.activePrimaryCompSigId = compSigId;
      return;
    }
  }
  const words = Math.ceil(partition.classWeight.length / 32);
  if (shouldPromotePrimaryBitset(partition, cursor, primary, words)) {
    const bitset = buildPrimaryBitset(partition, primary, words);
    cursor.totalBitsetWordsAllocated += words;
    cachePrimaryBitset(cursor, compSigId, bitset);
    cursor.activePrimaryBitset = bitset;
    cursor.activePrimaryCompSigId = compSigId;
    return;
  }
  cursor.activePrimaryBitset = undefined;
  const mark = nextPrimaryMark(cursor);
  for (const { ref } of primary.components ?? []) {
    for (const cls of partition.compToClasses[partition.compIndex.get(ref)!]!) {
      cursor.primaryStamp[cls] = mark;
    }
  }
  if (compSigId > 0) {
    cursor.seenPrimaryCompSigs.add(compSigId);
  }
  cursor.activePrimaryCompSigId = compSigId > 0 ? compSigId : undefined;
};

const collectActivePrimaryBaseOnlyInClass = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  primary: DiagYieldChunk,
): Map<number, number> | undefined => {
  let baseOnlyInClass: Map<number, number> | undefined;
  for (const key of primary.baseFittedKeys ?? []) {
    const cls = partition.keyToClass.get(key);
    if (cls !== undefined && !isPrimaryClassStamped(cursor, cls)) {
      if (!baseOnlyInClass) {
        baseOnlyInClass = new Map();
      }
      baseOnlyInClass.set(cls, (baseOnlyInClass.get(cls) ?? 0) + 1);
    }
  }
  return baseOnlyInClass;
};

const cachePrimaryBaseOnly = (
  cursor: PartitionStampCursor,
  primary: DiagYieldChunk,
  entry: Map<number, number> | undefined,
): void => {
  const weight = (entry?.size ?? 0) + 1;
  if (weight > MAX_PRIMARY_BASE_ONLY_ENTRIES) {
    return;
  }
  while (cursor.baseOnlyEntries + weight > MAX_PRIMARY_BASE_ONLY_ENTRIES) {
    const oldest = cursor.primaryBaseOnly.entries().next();
    if (oldest.done) {
      break;
    }
    cursor.primaryBaseOnly.delete(oldest.value[0]);
    cursor.baseOnlyEntries -= (oldest.value[1]?.size ?? 0) + 1;
  }
  cursor.primaryBaseOnly.set(primary, entry);
  cursor.baseOnlyEntries += weight;
};

const activatePrimaryInPartition = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  primary: DiagYieldChunk,
): void => {
  if (cursor.activePrimaryChunk === primary) {
    return;
  }
  const compSigId = primary.compSigId ?? 0;
  if (compSigId <= 0 || cursor.activePrimaryCompSigId !== compSigId) {
    stampPrimaryComponentsInPartition(partition, cursor, primary);
  }
  cursor.activePrimaryChunk = primary;
  if (cursor.primaryBaseOnly.has(primary)) {
    const cached = cursor.primaryBaseOnly.get(primary);
    cursor.primaryBaseOnly.delete(primary);
    cursor.primaryBaseOnly.set(primary, cached);
    cursor.activePrimaryBaseOnlyInClass = cached;
    return;
  }
  const baseOnly = collectActivePrimaryBaseOnlyInClass(partition, cursor, primary);
  cachePrimaryBaseOnly(cursor, primary, baseOnly);
  cursor.activePrimaryBaseOnlyInClass = baseOnly;
};

const countStampedBaseOverlap = (
  partition: ComponentPartition,
  stamp: Int32Array,
  targetMark: number,
  keys: readonly string[] | undefined,
): number => {
  let overlap = 0;
  for (const key of keys ?? []) {
    const cls = partition.keyToClass.get(key);
    if (cls !== undefined && stamp[cls] === targetMark) {
      overlap += 1;
    }
  }
  return overlap;
};

const stampExtraRefOverActivePrimary = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  extraMark: number,
  ref: FittedCompRef,
): { readonly extraCompOnlySize: number; readonly repBaseOverlap: number } => {
  const { stamp, activePrimaryBaseOnlyInClass } = cursor;
  let extraCompOnlySize = 0;
  let repBaseOverlap = 0;
  for (const cls of partition.compToClasses[partition.compIndex.get(ref)!]!) {
    if (!isPrimaryClassStamped(cursor, cls) && stamp[cls] !== extraMark) {
      stamp[cls] = extraMark;
      extraCompOnlySize += partition.classWeight[cls]!;
      repBaseOverlap += activePrimaryBaseOnlyInClass?.get(cls) ?? 0;
    }
  }
  return { extraCompOnlySize, repBaseOverlap };
};

const stampExtraLayerOverActivePrimary = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  opts: {
    readonly extraMark: number;
    readonly layer: DiagYieldChunk;
    readonly primaryRefs?: ReadonlySet<FittedCompRef> | undefined;
    readonly prevRefs?: ReadonlySet<FittedCompRef> | undefined;
  },
): { readonly extraCompOnlySize: number; readonly repBaseOverlap: number } => {
  let extraCompOnlySize = 0;
  let repBaseOverlap = 0;
  for (const { ref } of opts.layer.components ?? []) {
    if (opts.primaryRefs?.has(ref) || opts.prevRefs?.has(ref)) {
      continue;
    }
    const stats = stampExtraRefOverActivePrimary(partition, cursor, opts.extraMark, ref);
    extraCompOnlySize += stats.extraCompOnlySize;
    repBaseOverlap += stats.repBaseOverlap;
  }
  return { extraCompOnlySize, repBaseOverlap };
};

const stampExtraOverActivePrimary = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  extraMark: number,
  extraCompLayers: readonly DiagYieldChunk[],
): { readonly extraCompOnlySize: number; readonly repBaseOverlap: number } => {
  const primaryRefs = cursor.activePrimaryChunk ? getChunkCompRefSet(cursor.activePrimaryChunk) : undefined;
  const firstRefs = extraCompLayers.length > 1 ? getChunkCompRefSet(extraCompLayers[0]!) : undefined;
  let extraCompOnlySize = 0;
  let repBaseOverlap = 0;
  for (let i = 0; i < extraCompLayers.length; i += 1) {
    const stats = stampExtraLayerOverActivePrimary(partition, cursor, {
      extraMark,
      layer: extraCompLayers[i]!,
      primaryRefs,
      prevRefs: i > 0 ? firstRefs : undefined,
    });
    extraCompOnlySize += stats.extraCompOnlySize;
    repBaseOverlap += stats.repBaseOverlap;
  }
  return { extraCompOnlySize, repBaseOverlap };
};

const collectNonEmptyTripleDeltas = (triple: DiagEntityTriple): DiagYieldChunk[] => {
  const nonEmptyDeltas: DiagYieldChunk[] = [];
  for (let i = 0; i < triple.chunks.length; i += 1) {
    if (i !== triple.primaryIdx && triple.chunks[i]!.upperEntries > 0) {
      nonEmptyDeltas.push(triple.chunks[i]!);
    }
  }
  return nonEmptyDeltas;
};

const isKeyCoveredByPrimaryOrExtraStamp = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  extraMark: number,
  key: string,
): boolean => {
  const cls = partition.keyToClass.get(key);
  if (cls === undefined) {
    return false;
  }
  return isPrimaryClassStamped(cursor, cls) || (extraMark !== 0 && cursor.stamp[cls] === extraMark);
};

const countUnseenDeltaBaseKeys = (
  delta: DiagYieldChunk,
  seen: Set<string> | undefined,
  isCovered: (key: string) => boolean,
): number => {
  let added = 0;
  for (const key of delta.baseKeys ?? []) {
    if (seen) {
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
    }
    if (!isCovered(key)) {
      added += 1;
    }
  }
  return added;
};

const countPartitionDeltaBaseKeysWithActivePrimary = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  extraMark: number,
  triple: DiagEntityTriple,
): number => {
  const primary = triple.chunks[triple.primaryIdx]!;
  const nonEmptyDeltas = collectNonEmptyTripleDeltas(triple);
  const seen = nonEmptyDeltas.length > 1 ? new Set<string>() : undefined;
  const isCovered = (key: string): boolean =>
    Boolean(primary.baseKeys?.has(key) || isKeyCoveredByPrimaryOrExtraStamp(partition, cursor, extraMark, key));
  let added = 0;
  for (const delta of nonEmptyDeltas) {
    added += countUnseenDeltaBaseKeys(delta, seen, isCovered);
  }
  return added;
};

const estimatePrimaryActivationWork = (partition: ComponentPartition, primary: DiagYieldChunk): number => {
  let work = primary.baseFittedKeys?.length ?? 0;
  for (const { ref } of primary.components ?? []) {
    work += partition.compToClasses[partition.compIndex.get(ref)!]!.length;
  }
  return Math.max(1, work);
};

const layerClassPartitionWork = (partition: ComponentPartition, layer: DiagYieldChunk): number => {
  const cached = partition.layerClassWork.get(layer);
  if (cached !== undefined) {
    return cached;
  }
  let work = 0;
  for (const { ref } of layer.components ?? []) {
    work += partition.compToClasses[partition.compIndex.get(ref)!]!.length;
  }
  partition.layerClassWork.set(layer, work);
  return work;
};

const cachePrimaryLayerWork = (partition: ComponentPartition, key: string, work: number): void => {
  while (partition.primaryLayerWork.size >= MAX_TRIPLE_DELTA_CACHE_ENTRIES) {
    const oldest = partition.primaryLayerWork.keys().next();
    if (oldest.done) {
      break;
    }
    partition.primaryLayerWork.delete(oldest.value);
  }
  partition.primaryLayerWork.set(key, work);
};

const primaryLayerWorkCacheKey = (primary: DiagYieldChunk, layer: DiagYieldChunk): string => {
  const primaryId = primary.compSigId ?? 0;
  const layerId = layer.compSigId ?? 0;
  return primaryId > 0 && layerId > 0 ? `${primaryId}:${layerId}` : `c:${primary.chunkId}:${layer.chunkId}`;
};

const secondLayerWorkCacheKey = (primary: DiagYieldChunk, first: DiagYieldChunk, second: DiagYieldChunk): string => {
  const primaryId = primary.compSigId ?? 0;
  const firstId = first.compSigId ?? 0;
  const secondId = second.compSigId ?? 0;
  if ((primaryId > 0 || !primary.components?.length) && firstId > 0 && secondId > 0) {
    return `${primaryId}:${firstId}:${secondId}`;
  }
  return `c2:${primary.chunkId}:${first.chunkId}:${second.chunkId}`;
};

const measurePrimaryLayerOverlapWork = (
  partition: ComponentPartition,
  primary: DiagYieldChunk,
  layer: DiagYieldChunk,
): { readonly overlapCount: number; readonly overlapClassWork: number } | undefined => {
  const primaryComps = primary.components;
  const layerComps = layer.components;
  if (!(primaryComps?.length && layerComps?.length)) {
    return { overlapCount: 0, overlapClassWork: 0 };
  }
  const [smaller, larger] = primaryComps.length <= layerComps.length ? [primary, layer] : [layer, primary];
  const cost = smaller.components!.length;
  if (cost > partition.overlapChecksRemaining) {
    return undefined;
  }
  partition.overlapChecksRemaining -= cost;
  const largerRefs = getChunkCompRefSet(larger)!;
  let overlapCount = 0;
  let overlapClassWork = 0;
  for (const { ref } of smaller.components!) {
    if (largerRefs.has(ref)) {
      overlapCount += 1;
      const compIdx = partition.compIndex.get(ref);
      if (compIdx !== undefined) {
        overlapClassWork += partition.compToClasses[compIdx]!.length;
      }
    }
  }
  return { overlapCount, overlapClassWork };
};

const measureSecondLayerOverlapWork = (
  partition: ComponentPartition,
  primary: DiagYieldChunk,
  first: DiagYieldChunk,
  second: DiagYieldChunk,
): { readonly overlapCount: number; readonly overlapClassWork: number } | undefined => {
  const secondComps = second.components;
  if (!secondComps?.length) {
    return { overlapCount: 0, overlapClassWork: 0 };
  }
  if (secondComps.length > partition.overlapChecksRemaining) {
    return undefined;
  }
  partition.overlapChecksRemaining -= secondComps.length;
  const primaryRefs = getChunkCompRefSet(primary);
  const firstRefs = getChunkCompRefSet(first);
  let overlapCount = 0;
  let overlapClassWork = 0;
  for (const { ref } of secondComps) {
    if (primaryRefs?.has(ref) || firstRefs?.has(ref)) {
      overlapCount += 1;
      const compIdx = partition.compIndex.get(ref);
      if (compIdx !== undefined) {
        overlapClassWork += partition.compToClasses[compIdx]!.length;
      }
    }
  }
  return { overlapCount, overlapClassWork };
};

const layerWorkOverPrimary = (
  partition: ComponentPartition,
  primary: DiagYieldChunk,
  layer: DiagYieldChunk,
): number => {
  const total = layerClassPartitionWork(partition, layer);
  if (!primary.components?.length) {
    return total;
  }
  const layerId = layer.compSigId ?? 0;
  if (primary === layer || (layerId > 0 && layerId === (primary.compSigId ?? 0))) {
    return layer.components?.length ?? 0;
  }
  const key = primaryLayerWorkCacheKey(primary, layer);
  const cached = partition.primaryLayerWork.get(key);
  if (cached !== undefined) {
    partition.primaryLayerWork.delete(key);
    partition.primaryLayerWork.set(key, cached);
    return cached;
  }
  const overlap = measurePrimaryLayerOverlapWork(partition, primary, layer);
  const work = overlap ? overlap.overlapCount + (total - overlap.overlapClassWork) : total;
  cachePrimaryLayerWork(partition, key, work);
  return work;
};

const secondLayerWorkOverPrimaryAndFirst = (
  partition: ComponentPartition,
  primary: DiagYieldChunk,
  first: DiagYieldChunk,
  second: DiagYieldChunk,
): number => {
  const secondComps = second.components;
  if (!secondComps?.length) {
    return 0;
  }
  const secondId = second.compSigId ?? 0;
  if (
    second === primary ||
    second === first ||
    (secondId > 0 && (secondId === (primary.compSigId ?? 0) || secondId === (first.compSigId ?? 0)))
  ) {
    return secondComps.length;
  }
  const key = secondLayerWorkCacheKey(primary, first, second);
  const cached = partition.primaryLayerWork.get(key);
  if (cached !== undefined) {
    partition.primaryLayerWork.delete(key);
    partition.primaryLayerWork.set(key, cached);
    return cached;
  }
  const overlap = measureSecondLayerOverlapWork(partition, primary, first, second);
  const work = overlap
    ? overlap.overlapCount + (layerClassPartitionWork(partition, second) - overlap.overlapClassWork)
    : layerWorkOverPrimary(partition, primary, second);
  cachePrimaryLayerWork(partition, key, work);
  return work;
};

const estimateExtraLayerStampWork = (
  partition: ComponentPartition,
  primary: DiagYieldChunk,
  extraCompLayers: readonly DiagYieldChunk[],
): number => {
  let work = 0;
  for (let i = 0; i < extraCompLayers.length; i += 1) {
    work +=
      i === 0
        ? layerWorkOverPrimary(partition, primary, extraCompLayers[0]!)
        : secondLayerWorkOverPrimaryAndFirst(partition, primary, extraCompLayers[0]!, extraCompLayers[i]!);
  }
  return work;
};

const estimateExtraRefsAndDeltaWork = (
  partition: ComponentPartition,
  primary: DiagYieldChunk,
  extraCompLayers: readonly DiagYieldChunk[],
  deltaBaseCount: number,
): number => Math.max(1, estimateExtraLayerStampWork(partition, primary, extraCompLayers) + deltaBaseCount);

const tripleExtraDeltaBaseWork = (triple: DiagEntityTriple): number => {
  let count = 0;
  for (let i = 0; i < triple.chunks.length; i += 1) {
    if (i !== triple.primaryIdx) {
      count += triple.chunks[i]!.baseKeys?.size ?? 0;
    }
  }
  return Math.max(0, count - 1);
};

const estimateExtraGroupPartitionWork = (
  partition: ComponentPartition,
  repPrimary: DiagYieldChunk,
  group: ExtraCompTripleGroup,
): {
  readonly baseGroupWork: number;
  readonly minResolveWork: number;
  readonly unconditionalWork: number;
  readonly conditionalWork: number;
} => {
  let totalExtraDeltaBase = 0;
  let minExtraDeltaBase = Number.POSITIVE_INFINITY;
  let conditionalWork = 0;
  const seenNonRepPrimaries = group.extraCompCount > 0 ? new Set<DiagYieldChunk>() : undefined;
  for (const triple of group.triples) {
    const primary = triple.chunks[triple.primaryIdx]!;
    if (seenNonRepPrimaries && primary !== repPrimary && !seenNonRepPrimaries.has(primary)) {
      seenNonRepPrimaries.add(primary);
      conditionalWork += primary.baseFittedKeys?.length ?? 0;
    }
    const tripleExtraDelta = tripleExtraDeltaBaseWork(triple);
    totalExtraDeltaBase += tripleExtraDelta;
    if (tripleExtraDelta < minExtraDeltaBase) {
      minExtraDeltaBase = tripleExtraDelta;
    }
  }
  const stampWork =
    group.extraCompCount === 0 ? 0 : estimateExtraLayerStampWork(partition, repPrimary, group.extraCompLayers);
  const baseGroupWork = Math.max(1, stampWork + group.triples.length);
  const minResolveWork = baseGroupWork + (Number.isFinite(minExtraDeltaBase) ? minExtraDeltaBase : 0);
  const unconditionalWork = baseGroupWork + totalExtraDeltaBase;
  return { baseGroupWork, minResolveWork, unconditionalWork, conditionalWork };
};

interface ExtraTriplePartitionTask {
  readonly group: ExtraCompTripleGroup;
  readonly baseGroupWork: number;
  readonly minResolveWork: number;
  readonly unconditionalWork: number;
  readonly conditionalWork: number;
}

type PartitionResolutionTask =
  | { readonly kind: 'compSig'; readonly work: number; readonly orderKey: string; readonly group: CompSigGroup }
  | {
      readonly kind: 'primaryBatch';
      readonly work: number;
      readonly orderKey: string;
      readonly batch: PrimaryTripleBatch;
      readonly primaryGroup?: CompSigGroup | undefined;
      readonly primaryActivateWork: number;
      readonly minExtraResolveWork: number;
      readonly extraTasks: readonly ExtraTriplePartitionTask[];
    };

const resolveExtraTripleDeltaAndOverlap = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  state: {
    readonly extraMark: number;
    readonly extraStats?: { readonly extraCompOnlySize: number; readonly repBaseOverlap: number } | undefined;
    readonly triple: DiagEntityTriple;
    readonly primary: DiagYieldChunk;
    readonly baseOverlapByPrimary?: Map<DiagYieldChunk, number> | undefined;
  },
  budget: { remaining: number },
): number | undefined => {
  const { extraStats, primary, baseOverlapByPrimary } = state;
  const needPrimaryBase = Boolean(extraStats && extraStats.extraCompOnlySize > 0);
  let cachedOverlap: number | undefined = 0;
  if (needPrimaryBase) {
    cachedOverlap =
      primary === cursor.activePrimaryChunk ? extraStats!.repBaseOverlap : baseOverlapByPrimary!.get(primary);
  }
  const baseWork = cachedOverlap === undefined ? (primary.baseFittedKeys?.length ?? 0) : 0;
  const extraDeltaWork = tripleExtraDeltaBaseWork(state.triple);
  if (baseWork + extraDeltaWork > budget.remaining) {
    return undefined;
  }
  budget.remaining -= baseWork + extraDeltaWork;
  let extraAdded = 0;
  if (needPrimaryBase) {
    let baseOverlap = cachedOverlap;
    if (baseOverlap === undefined) {
      baseOverlap = countStampedBaseOverlap(partition, cursor.stamp, state.extraMark, primary.baseFittedKeys);
      baseOverlapByPrimary!.set(primary, baseOverlap);
    }
    extraAdded = extraStats!.extraCompOnlySize - baseOverlap;
  }
  const deltaAdded = countPartitionDeltaBaseKeysWithActivePrimary(partition, cursor, state.extraMark, state.triple);
  return primary.distinctEntries + extraAdded + deltaAdded;
};

const applyPartitionToExtraGroup = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  task: ExtraTriplePartitionTask,
  budget: { remaining: number },
): void => {
  if (task.minResolveWork > budget.remaining) {
    return;
  }
  budget.remaining -= task.baseGroupWork;
  const { group } = task;
  const extraMark = group.extraCompCount > 0 ? nextPartitionStamp(cursor, 1) : 0;
  const extraStats =
    extraMark === 0 ? undefined : stampExtraOverActivePrimary(partition, cursor, extraMark, group.extraCompLayers);
  const baseOverlapByPrimary =
    extraStats && extraStats.extraCompOnlySize > 0 ? new Map<DiagYieldChunk, number>() : undefined;
  for (const triple of group.triples) {
    const primary = triple.chunks[triple.primaryIdx]!;
    if (!primary.isExact) {
      continue;
    }
    const exact = resolveExtraTripleDeltaAndOverlap(
      partition,
      cursor,
      { extraMark, extraStats, triple, primary, baseOverlapByPrimary },
      budget,
    );
    if (exact !== undefined) {
      assignExactTriple(triple, exact);
    }
  }
};

const buildPrimaryBatchTask = (
  partition: ComponentPartition,
  batch: PrimaryTripleBatch,
  idx: number,
  ctx: {
    readonly byCompSig: ReadonlyMap<string, CompSigGroup>;
    readonly compSigWork: ReadonlyMap<string, number>;
  },
): Extract<PartitionResolutionTask, { readonly kind: 'primaryBatch' }> => {
  const primaryGroup = batch.primaryCompSigKey === undefined ? undefined : ctx.byCompSig.get(batch.primaryCompSigKey);
  const primaryResolveWork = primaryGroup ? (ctx.compSigWork.get(primaryGroup.sigKey) ?? 0) : 0;
  const primaryActivateWork = estimatePrimaryActivationWork(partition, batch.repPrimary);
  const extraTasks: ExtraTriplePartitionTask[] = [];
  let totalExtraWork = 0;
  let minExtraResolveWork = Number.POSITIVE_INFINITY;
  for (const group of batch.extraGroups.values()) {
    const estimate = estimateExtraGroupPartitionWork(partition, batch.repPrimary, group);
    extraTasks.push({ group, ...estimate });
    totalExtraWork += estimate.unconditionalWork;
    if (estimate.minResolveWork < minExtraResolveWork) {
      minExtraResolveWork = estimate.minResolveWork;
    }
  }
  extraTasks.sort(
    (a, b) =>
      a.unconditionalWork - b.unconditionalWork ||
      a.conditionalWork - b.conditionalWork ||
      compareCodeUnits(a.group.extraSigKey, b.group.extraSigKey),
  );
  return {
    kind: 'primaryBatch',
    work: primaryResolveWork + primaryActivateWork + totalExtraWork,
    orderKey: `1\0${idx}`,
    batch,
    primaryGroup,
    primaryActivateWork,
    minExtraResolveWork,
    extraTasks,
  };
};

const buildOrderedPartitionTasks = (
  partition: ComponentPartition,
  byCompSig: ReadonlyMap<string, CompSigGroup>,
  primaryBatches: readonly PrimaryTripleBatch[],
): { readonly tasks: PartitionResolutionTask[]; readonly compSigWork: Map<string, number> } => {
  const compSigWork = new Map<string, number>();
  const tasks: PartitionResolutionTask[] = [];
  for (const group of byCompSig.values()) {
    const work = estimateCompSigPartitionWork(partition, group);
    compSigWork.set(group.sigKey, work);
    tasks.push({ kind: 'compSig', work, orderKey: `0\0${group.sigKey}`, group });
  }
  for (let idx = 0; idx < primaryBatches.length; idx += 1) {
    tasks.push(buildPrimaryBatchTask(partition, primaryBatches[idx]!, idx, { byCompSig, compSigWork }));
  }
  tasks.sort((a, b) => a.work - b.work || compareCodeUnits(a.orderKey, b.orderKey));
  return { tasks, compSigWork };
};

const primaryActivationCostForCursor = (
  cursor: PartitionStampCursor,
  batch: PrimaryTripleBatch,
  fullActivateWork: number,
): number => {
  if (cursor.activePrimaryChunk === batch.repPrimary) {
    return 0;
  }
  if (
    batch.primaryCompSigId > 0 &&
    (cursor.activePrimaryCompSigId === batch.primaryCompSigId || cursor.primaryBitsets.has(batch.primaryCompSigId))
  ) {
    return cursor.primaryBaseOnly.has(batch.repPrimary) ? 0 : Math.max(1, batch.repPrimary.baseFittedKeys?.length ?? 0);
  }
  return fullActivateWork;
};

const runPartitionPrimaryBatchTask = (
  partition: ComponentPartition,
  cursor: PartitionStampCursor,
  task: Extract<PartitionResolutionTask, { readonly kind: 'primaryBatch' }>,
  state: { readonly compSigWork: ReadonlyMap<string, number>; readonly budget: { remaining: number } },
): void => {
  if (task.extraTasks.length === 0) {
    return;
  }
  const needPrimary = Boolean(task.primaryGroup && !task.primaryGroup.items.every((chunk) => chunk.isExact));
  const primaryCost = needPrimary ? (state.compSigWork.get(task.primaryGroup!.sigKey) ?? 0) : 0;
  const activateCost = primaryActivationCostForCursor(cursor, task.batch, task.primaryActivateWork);
  if (primaryCost + activateCost + task.minExtraResolveWork > state.budget.remaining) {
    return;
  }
  if (needPrimary && task.primaryGroup) {
    state.budget.remaining -= primaryCost;
    applyPartitionToCompSigGroup(partition, cursor.stamp, nextPartitionStamp(cursor, 1), task.primaryGroup);
  }
  if (!task.batch.repPrimary.isExact) {
    return;
  }
  if (activateCost > 0) {
    state.budget.remaining -= activateCost;
    activatePrimaryInPartition(partition, cursor, task.batch.repPrimary);
  }
  for (const extraTask of task.extraTasks) {
    if (state.budget.remaining < task.minExtraResolveWork) {
      break;
    }
    applyPartitionToExtraGroup(partition, cursor, extraTask, state.budget);
  }
};

const resolveCompSigsAndTriplesGreedilyByPartition = (
  partition: ComponentPartition,
  groups: {
    readonly byCompSig: ReadonlyMap<string, CompSigGroup>;
    readonly primaryBatches: readonly PrimaryTripleBatch[];
  },
  cursor: PartitionStampCursor,
  budget: { remaining: number },
): void => {
  const { tasks, compSigWork } = buildOrderedPartitionTasks(partition, groups.byCompSig, groups.primaryBatches);
  for (const task of tasks) {
    if (task.kind === 'compSig') {
      if (!task.group.items.every((chunk) => chunk.isExact) && task.work <= budget.remaining) {
        budget.remaining -= task.work;
        applyPartitionToCompSigGroup(partition, cursor.stamp, nextPartitionStamp(cursor, 1), task.group);
      }
      continue;
    }
    runPartitionPrimaryBatchTask(partition, cursor, task, { compSigWork, budget });
  }
};

const resolveCompSigsDirectWithinBudget = (
  fittedIndex: FittedItemIndex,
  byCompSig: ReadonlyMap<string, CompSigGroup>,
  maxWork: number,
): void => {
  const ordered = [...byCompSig.values()]
    .map((group) => ({
      group,
      work:
        group.refs.reduce((sum, ref) => sum + ref.size, 0) +
        group.items.reduce((sum, chunk) => sum + (chunk.baseKeys?.size ?? 0), 0),
    }))
    .sort((a, b) => a.work - b.work || compareCodeUnits(a.group.sigKey, b.group.sigKey));
  let remaining = maxWork;
  for (const { group, work } of ordered) {
    if (work > remaining) {
      continue;
    }
    remaining -= work;
    const compUnion = buildComponentUnionSet(fittedIndex, group.refs);
    for (const chunk of group.items) {
      const baseKeys = chunk.baseKeys!;
      const exact = baseKeys.size + compUnion.size - countSetOverlap(baseKeys, compUnion);
      chunk.distinctEntries = exact;
      chunk.lowerEntries = exact;
      chunk.upperEntries = exact;
      chunk.isExact = true;
    }
  }
};

const assignExactTriple = (triple: DiagEntityTriple, exact: number): void => {
  triple.lowerEntries = exact;
  triple.upperEntries = exact;
  triple.isExact = true;
};

const chunkComponentsContainKey = (
  fittedIndex: FittedItemIndex,
  chunk: DiagYieldChunk,
  key: string,
  chunkCompUnion?: ReadonlySet<string>,
): boolean => {
  if (chunkCompUnion) {
    return chunkCompUnion.has(key);
  }
  for (const { ref } of chunk.components ?? []) {
    if (componentMapFor(fittedIndex, ref).has(key)) {
      return true;
    }
  }
  return false;
};

const chunkContainsKey = (
  fittedIndex: FittedItemIndex,
  chunk: DiagYieldChunk,
  key: string,
  chunkCompUnion?: ReadonlySet<string>,
): boolean => {
  if (chunk.baseKeys?.has(key)) {
    return true;
  }
  if (!fittedIndex.fittedTargets.has(key)) {
    return false;
  }
  if (chunkComponentsContainKey(fittedIndex, chunk, key, chunkCompUnion)) {
    return true;
  }
  return (chunk.customMaps ?? []).some(({ map }) => map.has(key));
};

const MAX_TRIPLE_DELTA_CACHE_ENTRIES = 65_536;
const EMPTY_EXTRA_COMP_DELTA: CachedExtraCompDelta = {
  extraCompLayers: [],
  extraCompCount: 0,
  extraCompSigKey: '',
  extraCompSize: 0,
};

const measureChunkOverlap = (
  survey: RawUsageSurvey,
  left: DiagYieldChunk,
  right: DiagYieldChunk,
): { readonly overlapCount: number; readonly overlapSize: number } | undefined => {
  const leftComps = left.components;
  const rightComps = right.components;
  if (!(leftComps?.length && rightComps?.length)) {
    return { overlapCount: 0, overlapSize: 0 };
  }
  const [smaller, larger] = leftComps.length <= rightComps.length ? [left, right] : [right, left];
  const cost = smaller.components!.length;
  if (cost > survey.deltaOverlapChecksRemaining) {
    return undefined;
  }
  survey.deltaOverlapChecksRemaining -= cost;
  const largerRefs = getChunkCompRefSet(larger)!;
  let overlapCount = 0;
  let overlapSize = 0;
  for (const { ref } of smaller.components!) {
    if (largerRefs.has(ref)) {
      overlapCount += 1;
      overlapSize += ref.size;
    }
  }
  return { overlapCount, overlapSize };
};

const measureSmallDeltaOverlap = (
  survey: RawUsageSurvey,
  primary: DiagYieldChunk,
  big: DiagYieldChunk,
  small: DiagYieldChunk,
): { readonly overlapCount: number; readonly overlapSize: number } | undefined => {
  const smallComps = small.components;
  if (!smallComps?.length) {
    return { overlapCount: 0, overlapSize: 0 };
  }
  if (smallComps.length > survey.deltaOverlapChecksRemaining) {
    return undefined;
  }
  survey.deltaOverlapChecksRemaining -= smallComps.length;
  const primaryRefs = getChunkCompRefSet(primary);
  const bigRefs = getChunkCompRefSet(big);
  let overlapCount = 0;
  let overlapSize = 0;
  for (const { ref } of smallComps) {
    if (primaryRefs?.has(ref) || bigRefs?.has(ref)) {
      overlapCount += 1;
      overlapSize += ref.size;
    }
  }
  return { overlapCount, overlapSize };
};

const chunkDeltaSigKey = (survey: RawUsageSurvey, chunk: DiagYieldChunk): string => {
  const sigId = chunkCompSigId(survey, chunk);
  return sigId > 0 ? String(sigId) : `c:${chunk.chunkId}`;
};

const touchCachedExtraCompDelta = (survey: RawUsageSurvey, key: string): CachedExtraCompDelta | undefined => {
  const cached = survey.extraCompDeltaCache.get(key);
  if (cached) {
    survey.extraCompDeltaCache.delete(key);
    survey.extraCompDeltaCache.set(key, cached);
  }
  return cached;
};

const cacheExtraCompDelta = (survey: RawUsageSurvey, key: string, value: CachedExtraCompDelta): void => {
  while (survey.extraCompDeltaCache.size >= MAX_TRIPLE_DELTA_CACHE_ENTRIES) {
    const oldest = survey.extraCompDeltaCache.keys().next();
    if (oldest.done) {
      break;
    }
    survey.extraCompDeltaCache.delete(oldest.value);
  }
  survey.extraCompDeltaCache.set(key, value);
};

const resolveSingleCompDelta = (
  survey: RawUsageSurvey,
  primary: DiagYieldChunk,
  delta: DiagYieldChunk,
): CachedExtraCompDelta => {
  const primarySig = chunkCompSigId(survey, primary);
  const deltaSig = chunkCompSigId(survey, delta);
  if (delta === primary || (deltaSig > 0 && deltaSig === primarySig)) {
    return EMPTY_EXTRA_COMP_DELTA;
  }
  const cacheKey = `${primarySig}:${deltaSig}`;
  const cached = touchCachedExtraCompDelta(survey, cacheKey);
  if (cached) {
    return cached;
  }
  const deltaLen = delta.components!.length;
  const overlap = measureChunkOverlap(survey, primary, delta);
  if (overlap && overlap.overlapCount === deltaLen) {
    cacheExtraCompDelta(survey, cacheKey, EMPTY_EXTRA_COMP_DELTA);
    return EMPTY_EXTRA_COMP_DELTA;
  }
  const computed: CachedExtraCompDelta = {
    extraCompLayers: [delta],
    extraCompCount: deltaLen - (overlap?.overlapCount ?? 0),
    extraCompSigKey: chunkDeltaSigKey(survey, delta),
    extraCompSize: chunkCompSizeSum(delta) - (overlap?.overlapSize ?? 0),
  };
  cacheExtraCompDelta(survey, cacheKey, computed);
  return computed;
};

const combineExtraCompDeltas = (
  survey: RawUsageSurvey,
  baseDelta: CachedExtraCompDelta,
  small: DiagYieldChunk,
  overlap: { readonly overlapCount: number; readonly overlapSize: number } | undefined,
): CachedExtraCompDelta => {
  const smallLen = small.components!.length;
  if (overlap && overlap.overlapCount === smallLen) {
    return baseDelta;
  }
  const smallSigKey = chunkDeltaSigKey(survey, small);
  return {
    extraCompLayers: baseDelta.extraCompLayers.length === 0 ? [small] : [...baseDelta.extraCompLayers, small],
    extraCompCount: baseDelta.extraCompCount + (smallLen - (overlap?.overlapCount ?? 0)),
    extraCompSigKey: baseDelta.extraCompSigKey === '' ? smallSigKey : `${baseDelta.extraCompSigKey}+${smallSigKey}`,
    extraCompSize: baseDelta.extraCompSize + (chunkCompSizeSum(small) - (overlap?.overlapSize ?? 0)),
  };
};

const resolveTwoCompDeltas = (
  survey: RawUsageSurvey,
  primary: DiagYieldChunk,
  first: DiagYieldChunk,
  second: DiagYieldChunk,
): CachedExtraCompDelta => {
  const [big, small] = first.components!.length >= second.components!.length ? [first, second] : [second, first];
  const primarySig = chunkCompSigId(survey, primary);
  const bigSig = chunkCompSigId(survey, big);
  const smallSig = chunkCompSigId(survey, small);
  if (small === primary || small === big || (smallSig > 0 && (smallSig === primarySig || smallSig === bigSig))) {
    return resolveSingleCompDelta(survey, primary, big);
  }
  const twoKey = small.components!.length > 1 ? `${primarySig}:${bigSig}:${smallSig}` : undefined;
  const cached = twoKey === undefined ? undefined : touchCachedExtraCompDelta(survey, twoKey);
  if (cached) {
    return cached;
  }
  const baseDelta = resolveSingleCompDelta(survey, primary, big);
  const overlap = measureSmallDeltaOverlap(survey, primary, big, small);
  const resolved = combineExtraCompDeltas(survey, baseDelta, small, overlap);
  if (twoKey !== undefined) {
    cacheExtraCompDelta(survey, twoKey, resolved);
  }
  return resolved;
};

const resolveExtraCompDelta = (
  survey: RawUsageSurvey,
  primary: DiagYieldChunk,
  compDeltas: readonly DiagYieldChunk[],
): CachedExtraCompDelta => {
  if (compDeltas.length === 0) {
    return EMPTY_EXTRA_COMP_DELTA;
  }
  if (compDeltas.length === 1) {
    return resolveSingleCompDelta(survey, primary, compDeltas[0]!);
  }
  return resolveTwoCompDeltas(survey, primary, compDeltas[0]!, compDeltas[1]!);
};

interface TripleDeltaInfo {
  readonly primary: DiagYieldChunk;
  readonly deltas: DiagYieldChunk[];
  readonly extraCompLayers: readonly DiagYieldChunk[];
  readonly extraCompCount: number;
  readonly extraCompSigKey: string;
  readonly extraCompSize: number;
  readonly extraCustomMaps: ReadonlyMap<string, bigint>[];
  readonly deltaBaseCount: number;
  readonly deltaFittedBaseCount: number;
}

const collectTripleDeltas = (survey: RawUsageSurvey, triple: DiagEntityTriple): TripleDeltaInfo => {
  const primary = triple.chunks[triple.primaryIdx]!;
  const deltas: DiagYieldChunk[] = [];
  const compDeltas: DiagYieldChunk[] = [];
  const extraCustomMaps: ReadonlyMap<string, bigint>[] = [];
  let deltaBaseCount = 0;
  let deltaFittedBaseCount = 0;
  for (let i = 0; i < triple.chunks.length; i += 1) {
    if (i === triple.primaryIdx) {
      continue;
    }
    const chunk = triple.chunks[i]!;
    if (chunk.upperEntries <= 0) {
      continue;
    }
    deltas.push(chunk);
    deltaBaseCount += chunk.baseKeys?.size ?? 0;
    deltaFittedBaseCount += chunk.baseFittedKeys?.length ?? 0;
    if (chunk.components?.length) {
      compDeltas.push(chunk);
    }
    for (const { map } of chunk.customMaps ?? []) {
      extraCustomMaps.push(map);
    }
  }
  const { extraCompLayers, extraCompCount, extraCompSigKey, extraCompSize } = resolveExtraCompDelta(
    survey,
    primary,
    compDeltas,
  );
  return {
    primary,
    deltas,
    extraCompLayers,
    extraCompCount,
    extraCompSigKey,
    extraCompSize,
    extraCustomMaps,
    deltaBaseCount,
    deltaFittedBaseCount,
  };
};

const countDeltaKeysAddedOverPrimary = (
  fittedIndex: FittedItemIndex,
  primary: DiagYieldChunk,
  deltas: readonly DiagYieldChunk[],
  primaryCompUnion?: ReadonlySet<string>,
): number => {
  const seen = new Set<string>();
  for (const delta of deltas) {
    for (const key of delta.baseKeys ?? []) {
      if (!(seen.has(key) || chunkContainsKey(fittedIndex, primary, key, primaryCompUnion))) {
        seen.add(key);
      }
    }
  }
  return seen.size;
};

const estimateTripleRefineWork = (primary: DiagYieldChunk, deltaInfo: TripleDeltaInfo): number => {
  const primaryCost = primary.isExact ? 0 : primary.refineWork;
  let { extraCompSize } = deltaInfo;
  for (const map of deltaInfo.extraCustomMaps) {
    extraCompSize += map.size;
  }
  return Math.max(1, primaryCost + deltaInfo.deltaBaseCount + extraCompSize);
};

const primaryChunkScore = (
  survey: RawUsageSurvey,
  chunk: DiagYieldChunk,
  reuseByKey: ReadonlyMap<string, number>,
): readonly [number, number, number, number] => {
  const compSize = chunkCompSizeSum(chunk);
  const freq = reuseByKey.get(chunkPrimaryBatchKey(survey, chunk)) ?? 1;
  const sharedCompSavings = freq > 1 && compSize > 0 ? (freq - 1) * compSize : 0;
  return [sharedCompSavings, compSize, chunk.baseKeys?.size ?? 0, chunk.upperEntries];
};

const scoreTupleExceeds = (
  cand: readonly [number, number, number, number],
  best: readonly [number, number, number, number],
): boolean => {
  for (let i = 0; i < cand.length; i += 1) {
    if (cand[i]! !== best[i]!) {
      return cand[i]! > best[i]!;
    }
  }
  return false;
};

const selectPrimaryTripleChunkIndex = (
  survey: RawUsageSurvey,
  triple: DiagEntityTriple,
  nonEmptyIndices: readonly number[],
  reuseByKey: ReadonlyMap<string, number>,
): number => {
  let primaryIdx = nonEmptyIndices[0]!;
  let bestScore = primaryChunkScore(survey, triple.chunks[primaryIdx]!, reuseByKey);
  for (let i = 1; i < nonEmptyIndices.length; i += 1) {
    const idx = nonEmptyIndices[i]!;
    const candScore = primaryChunkScore(survey, triple.chunks[idx]!, reuseByKey);
    if (scoreTupleExceeds(candScore, bestScore)) {
      primaryIdx = idx;
      bestScore = candScore;
    }
  }
  return primaryIdx;
};

const canFastExactTriple = (fittedIndex: FittedItemIndex, primary: DiagYieldChunk, info: TripleDeltaInfo): boolean => {
  if (!(primary.isExact && info.extraCompCount === 0 && info.extraCustomMaps.length === 0)) {
    return false;
  }
  if (info.deltaFittedBaseCount === 0) {
    return info.deltaBaseCount <= 128;
  }
  const primaryCompCount = (primary.components?.length ?? 0) + (primary.customMaps?.length ?? 0);
  if (primaryCompCount > 4 || info.deltaBaseCount * (1 + primaryCompCount) > 128) {
    return false;
  }
  return (primary.components ?? []).every(({ ref }) => isComponentMapCached(fittedIndex, ref));
};

const initEntityTripleSummary = (
  survey: RawUsageSurvey,
  triple: DiagEntityTriple,
  reuseByKey: ReadonlyMap<string, number>,
): TripleDeltaInfo | undefined => {
  const { fittedIndex } = survey;
  const nonEmptyIndices: number[] = [];
  for (let i = 0; i < triple.chunks.length; i += 1) {
    if (triple.chunks[i]!.upperEntries > 0) {
      nonEmptyIndices.push(i);
    }
  }
  if (nonEmptyIndices.length === 0) {
    assignExactTriple(triple, 0);
    return undefined;
  }
  if (nonEmptyIndices.length === 1) {
    const onlyIdx = nonEmptyIndices[0]!;
    const only = triple.chunks[onlyIdx]!;
    triple.primaryIdx = onlyIdx;
    triple.lowerEntries = only.lowerEntries;
    triple.upperEntries = only.upperEntries;
    triple.isExact = only.isExact;
    triple.refineWork = only.refineWork;
    return undefined;
  }
  if (nonEmptyIndices.some((idx) => triple.chunks[idx]!.selfOversized)) {
    assignExactTriple(
      triple,
      nonEmptyIndices.reduce((sum, idx) => sum + triple.chunks[idx]!.upperEntries, 0),
    );
    return undefined;
  }
  triple.primaryIdx = selectPrimaryTripleChunkIndex(survey, triple, nonEmptyIndices, reuseByKey);
  triple.primaryBatchKey = chunkPrimaryBatchKey(survey, triple.chunks[triple.primaryIdx]!);
  const info = collectTripleDeltas(survey, triple);
  if (canFastExactTriple(fittedIndex, info.primary, info)) {
    assignExactTriple(
      triple,
      info.primary.distinctEntries + countDeltaKeysAddedOverPrimary(fittedIndex, info.primary, info.deltas),
    );
    return undefined;
  }
  triple.lowerEntries = Math.max(...nonEmptyIndices.map((idx) => triple.chunks[idx]!.lowerEntries));
  triple.upperEntries = nonEmptyIndices.reduce((sum, idx) => sum + triple.chunks[idx]!.upperEntries, 0);
  triple.isExact = false;
  triple.refineWork = estimateTripleRefineWork(info.primary, info);
  return info;
};

const MAX_DIAG_UNION_CACHE_ENTRIES = 65_536;

interface BoundedCompUnionCache {
  readonly maps: Map<string, Set<string>>;
  readonly extraCompAdded: Map<string, number>;
  retainedEntries: number;
}

const createBoundedCompUnionCache = (): BoundedCompUnionCache => ({
  maps: new Map(),
  extraCompAdded: new Map(),
  retainedEntries: 0,
});

const layerUnionBuildCost = (layers: readonly DiagYieldChunk[]): number => {
  const firstRefs = layers.length > 1 ? getChunkCompRefSet(layers[0]!) : undefined;
  let buildCost = 0;
  for (let i = 0; i < layers.length; i += 1) {
    const prevRefs = i > 0 ? firstRefs : undefined;
    for (const { ref } of layers[i]!.components ?? []) {
      buildCost += prevRefs?.has(ref) ? 1 : ref.size;
    }
  }
  return buildCost;
};

const buildComponentUnionSetFromLayers = (
  fittedIndex: FittedItemIndex,
  layers: readonly DiagYieldChunk[],
): Set<string> => {
  const union = new Set<string>();
  visitExtraLayerKeys(fittedIndex, layers, undefined, (key) => {
    union.add(key);
  });
  return union;
};

const getOrBuildBoundedCompUnion = (
  fittedIndex: FittedItemIndex,
  spec: { readonly key: string; readonly layers: readonly DiagYieldChunk[] },
  cache: BoundedCompUnionCache,
  budget: { remaining: number },
): Set<string> | undefined => {
  const cached = cache.maps.get(spec.key);
  if (cached) {
    cache.maps.delete(spec.key);
    cache.maps.set(spec.key, cached);
    return cached;
  }
  const buildCost = layerUnionBuildCost(spec.layers);
  if (buildCost > budget.remaining) {
    return undefined;
  }
  budget.remaining -= buildCost;
  const union = buildComponentUnionSetFromLayers(fittedIndex, spec.layers);
  if (union.size <= MAX_DIAG_UNION_CACHE_ENTRIES) {
    while (cache.retainedEntries + union.size > MAX_DIAG_UNION_CACHE_ENTRIES) {
      const oldest = cache.maps.entries().next();
      if (oldest.done) {
        break;
      }
      cache.maps.delete(oldest.value[0]);
      cache.retainedEntries -= oldest.value[1].size;
    }
    cache.maps.set(spec.key, union);
    cache.retainedEntries += union.size;
  }
  return union;
};

interface TripleRefineContext {
  readonly cache: BoundedCompUnionCache;
  readonly budget: { remaining: number };
  readonly stampCursor?: PartitionStampCursor | undefined;
  readonly onUsageChanged?: ((usage: SourceTransformUsage) => void) | undefined;
}

const ensurePrimaryChunkExact = (
  survey: RawUsageSurvey,
  primary: DiagYieldChunk,
  ctx: TripleRefineContext,
): boolean => {
  if (primary.isExact) {
    return true;
  }
  let exact: number | undefined;
  if (survey.partition && ctx.stampCursor && primary.components && !primary.customMaps) {
    const refs = chunkCompRefs(primary);
    if (partitionHasAllRefs(survey.partition, refs)) {
      const work = Math.max(
        1,
        refs.reduce(
          (sum, ref) => sum + survey.partition!.compToClasses[survey.partition!.compIndex.get(ref)!]!.length,
          0,
        ) + (primary.baseFittedKeys?.length ?? 0),
      );
      if (work > ctx.budget.remaining) {
        return false;
      }
      ctx.budget.remaining -= work;
      exact = resolveChunkExactWithPartition(
        survey.partition,
        primary,
        ctx.stampCursor.stamp,
        nextPartitionStamp(ctx.stampCursor, 1),
      );
    }
  }
  if (exact === undefined) {
    if (primary.refineWork > ctx.budget.remaining) {
      return false;
    }
    ctx.budget.remaining -= primary.refineWork;
    exact = computeCustomUnionSize(
      survey.fittedIndex,
      primary.baseKeys!,
      primary.components?.map(({ ref }) => ref),
      primary.customMaps?.map(({ map }) => map),
    );
  }
  if (ctx.onUsageChanged) {
    applyExactChunkResolution(survey, primary, exact, { onUsageChanged: ctx.onUsageChanged, budget: ctx.budget });
  } else {
    primary.distinctEntries = exact;
    primary.lowerEntries = exact;
    primary.upperEntries = exact;
    primary.isExact = true;
  }
  return true;
};

const estimateTriplePrimaryPartitionWork = (
  partition: ComponentPartition,
  stampCursor: PartitionStampCursor,
  primary: DiagYieldChunk,
): number | undefined => {
  if (stampCursor.activePrimaryChunk === primary) {
    return 0;
  }
  const compSigId = primary.compSigId ?? 0;
  const hasCachedComp =
    compSigId > 0 && (stampCursor.activePrimaryCompSigId === compSigId || stampCursor.primaryBitsets.has(compSigId));
  if (hasCachedComp) {
    return stampCursor.primaryBaseOnly.has(primary) ? 0 : (primary.baseFittedKeys?.length ?? 0);
  }
  const primaryRefs = chunkCompRefs(primary);
  if (!partitionHasAllRefs(partition, primaryRefs)) {
    return undefined;
  }
  return estimatePrimaryActivationWork(partition, primary);
};

const tryComputeTripleWithPartition = (
  survey: RawUsageSurvey,
  triple: DiagEntityTriple,
  info: TripleDeltaInfo,
  ctx: TripleRefineContext,
): number | undefined => {
  const { partition } = survey;
  const { stampCursor, budget } = ctx;
  if (!(partition && stampCursor) || info.primary.customMaps || info.extraCustomMaps.length > 0) {
    return undefined;
  }
  if (!partitionHasAllLayers(partition, info.extraCompLayers)) {
    return undefined;
  }
  const primaryWork = estimateTriplePrimaryPartitionWork(partition, stampCursor, info.primary);
  if (primaryWork === undefined) {
    return undefined;
  }
  const work =
    primaryWork + estimateExtraRefsAndDeltaWork(partition, info.primary, info.extraCompLayers, info.deltaBaseCount);
  if (work > budget.remaining) {
    return undefined;
  }
  budget.remaining -= work;
  if (stampCursor.activePrimaryChunk !== info.primary) {
    activatePrimaryInPartition(partition, stampCursor, info.primary);
  }
  const extraMark = info.extraCompCount > 0 ? nextPartitionStamp(stampCursor, 1) : 0;
  const extraStats =
    extraMark === 0 ? undefined : stampExtraOverActivePrimary(partition, stampCursor, extraMark, info.extraCompLayers);
  const extraAdded = extraStats ? extraStats.extraCompOnlySize - extraStats.repBaseOverlap : 0;
  const deltaAdded = countPartitionDeltaBaseKeysWithActivePrimary(partition, stampCursor, extraMark, triple);
  return info.primary.distinctEntries + extraAdded + deltaAdded;
};

const totalLayerRefCount = (layers: readonly DiagYieldChunk[]): number => {
  let count = 0;
  for (const layer of layers) {
    count += layer.components?.length ?? 0;
  }
  return count;
};

const visitExtraLayerKeys = (
  fittedIndex: FittedItemIndex,
  layers: readonly DiagYieldChunk[],
  primaryRefs: ReadonlySet<FittedCompRef> | undefined,
  onKey: (key: string) => void,
): void => {
  const firstRefs = layers.length > 1 ? getChunkCompRefSet(layers[0]!) : undefined;
  for (let i = 0; i < layers.length; i += 1) {
    const prevRefs = i > 0 ? firstRefs : undefined;
    for (const { ref } of layers[i]!.components ?? []) {
      if (primaryRefs?.has(ref) || prevRefs?.has(ref)) {
        continue;
      }
      for (const key of componentMapFor(fittedIndex, ref).keys()) {
        onKey(key);
      }
    }
  }
};

const computeDisjointExtraCompAdded = (
  survey: RawUsageSurvey,
  spec: {
    readonly primary: DiagYieldChunk;
    readonly extraCompLayers: readonly DiagYieldChunk[];
    readonly extraCompSize: number;
    readonly extraCompKey: string;
    readonly primaryCompUnion?: ReadonlySet<string> | undefined;
  },
  cache: BoundedCompUnionCache,
  budget: { remaining: number },
): number | undefined => {
  const cached = cache.extraCompAdded.get(spec.extraCompKey);
  if (cached !== undefined) {
    return cached;
  }
  const cost = Math.max(1, spec.extraCompSize + totalLayerRefCount(spec.extraCompLayers));
  if (cost > budget.remaining) {
    return undefined;
  }
  budget.remaining -= cost;
  const added = new Set<string>();
  visitExtraLayerKeys(survey.fittedIndex, spec.extraCompLayers, getChunkCompRefSet(spec.primary), (key) => {
    if (!(added.has(key) || chunkContainsKey(survey.fittedIndex, spec.primary, key, spec.primaryCompUnion))) {
      added.add(key);
    }
  });
  cache.extraCompAdded.set(spec.extraCompKey, added.size);
  return added.size;
};

const resolvePrimaryCompUnion = (
  survey: RawUsageSurvey,
  primary: DiagYieldChunk,
  cache: BoundedCompUnionCache,
  budget: { remaining: number },
): { readonly ok: boolean; readonly union?: ReadonlySet<string> | undefined } => {
  if (!primary.components?.length || primary.components.length <= 4) {
    return { ok: true };
  }
  const compKey = String(chunkCompSigId(survey, primary));
  const union = getOrBuildBoundedCompUnion(survey.fittedIndex, { key: compKey, layers: [primary] }, cache, budget);
  return union ? { ok: true, union } : { ok: false };
};

const countDeltaKeysAddedOverPrimaryAndExtra = (
  fittedIndex: FittedItemIndex,
  primary: DiagYieldChunk,
  deltas: readonly DiagYieldChunk[],
  sets: {
    readonly primaryCompUnion?: ReadonlySet<string> | undefined;
    readonly extraCompUnion?: ReadonlySet<string> | undefined;
  },
): number => {
  const seen = new Set<string>();
  for (const delta of deltas) {
    for (const key of delta.baseKeys ?? []) {
      if (
        seen.has(key) ||
        sets.extraCompUnion?.has(key) ||
        chunkContainsKey(fittedIndex, primary, key, sets.primaryCompUnion)
      ) {
        continue;
      }
      seen.add(key);
    }
  }
  return seen.size;
};

const computeTripleViaCachedExtraComp = (
  survey: RawUsageSurvey,
  info: TripleDeltaInfo,
  opts: {
    readonly primaryCompUnion?: ReadonlySet<string> | undefined;
    readonly cache: BoundedCompUnionCache;
    readonly budget: { remaining: number };
  },
): number | undefined => {
  const { primary, deltas, extraCompLayers, extraCompCount, extraCompSize, extraCompSigKey } = info;
  const extraCompAdded =
    extraCompCount === 0
      ? 0
      : computeDisjointExtraCompAdded(
          survey,
          {
            primary,
            extraCompLayers,
            extraCompSize,
            extraCompKey: `${primary.chunkId}\0${extraCompSigKey}`,
            primaryCompUnion: opts.primaryCompUnion,
          },
          opts.cache,
          opts.budget,
        );
  if (extraCompAdded === undefined) {
    return undefined;
  }
  let extraCompUnion: ReadonlySet<string> | undefined;
  if (info.deltaFittedBaseCount > 0 && extraCompCount > 0) {
    extraCompUnion = getOrBuildBoundedCompUnion(
      survey.fittedIndex,
      { key: extraCompSigKey, layers: extraCompLayers },
      opts.cache,
      opts.budget,
    );
    if (!extraCompUnion) {
      return undefined;
    }
  }
  const baseCost = Math.max(1, info.deltaBaseCount);
  if (baseCost > opts.budget.remaining) {
    return undefined;
  }
  opts.budget.remaining -= baseCost;
  const baseAdded = countDeltaKeysAddedOverPrimaryAndExtra(survey.fittedIndex, primary, deltas, {
    primaryCompUnion: opts.primaryCompUnion,
    extraCompUnion,
  });
  return primary.distinctEntries + extraCompAdded + baseAdded;
};

const computeTripleViaMergedDelta = (
  fittedIndex: FittedItemIndex,
  info: TripleDeltaInfo,
  primaryCompUnion: ReadonlySet<string> | undefined,
  budget: { remaining: number },
): number | undefined => {
  const { primary, deltas, extraCompLayers, extraCompSize, extraCustomMaps } = info;
  const extraCost = Math.max(
    1,
    info.deltaBaseCount +
      extraCompSize +
      totalLayerRefCount(extraCompLayers) +
      extraCustomMaps.reduce((sum, map) => sum + map.size, 0),
  );
  if (extraCost > budget.remaining) {
    return undefined;
  }
  budget.remaining -= extraCost;
  const added = new Set<string>();
  const recordIfNew = (key: string): void => {
    if (!(added.has(key) || chunkContainsKey(fittedIndex, primary, key, primaryCompUnion))) {
      added.add(key);
    }
  };
  for (const delta of deltas) {
    for (const key of delta.baseKeys ?? []) {
      recordIfNew(key);
    }
  }
  visitExtraLayerKeys(fittedIndex, extraCompLayers, getChunkCompRefSet(primary), recordIfNew);
  for (const map of extraCustomMaps) {
    for (const key of map.keys()) {
      recordIfNew(key);
    }
  }
  return primary.distinctEntries + added.size;
};

const computeTripleExactSizeBudgeted = (
  survey: RawUsageSurvey,
  triple: DiagEntityTriple,
  ctx: TripleRefineContext,
): number | undefined => {
  const info = collectTripleDeltas(survey, triple);
  if (!ensurePrimaryChunkExact(survey, info.primary, ctx)) {
    return undefined;
  }
  if (info.deltas.length === 0) {
    return info.primary.distinctEntries;
  }
  const partitioned = tryComputeTripleWithPartition(survey, triple, info, ctx);
  if (partitioned !== undefined) {
    return partitioned;
  }
  const primaryUnion = resolvePrimaryCompUnion(survey, info.primary, ctx.cache, ctx.budget);
  if (!primaryUnion.ok) {
    return undefined;
  }
  if (info.extraCustomMaps.length === 0 && !info.primary.customMaps) {
    return computeTripleViaCachedExtraComp(survey, info, {
      primaryCompUnion: primaryUnion.union,
      cache: ctx.cache,
      budget: ctx.budget,
    });
  }
  return computeTripleViaMergedDelta(survey.fittedIndex, info, primaryUnion.union, ctx.budget);
};

const recordTriplePrimaryKeyReuse = (
  survey: RawUsageSurvey,
  reuseByKey: Map<string, number>,
  triple: DiagEntityTriple,
): void => {
  const nonEmpty: DiagYieldChunk[] = [];
  for (const chunk of triple.chunks) {
    if (chunk.upperEntries > 0) {
      nonEmpty.push(chunk);
    }
  }
  if (nonEmpty.length < 2) {
    return;
  }
  const seen = new Set<string>();
  for (const chunk of nonEmpty) {
    const key = chunkPrimaryBatchKey(survey, chunk);
    if (!seen.has(key)) {
      seen.add(key);
      reuseByKey.set(key, (reuseByKey.get(key) ?? 0) + 1);
    }
  }
};

const countTriplePrimaryKeyReuse = (survey: RawUsageSurvey): Map<string, number> => {
  const reuseByKey = new Map<string, number>();
  for (const entity of survey.entityRoutes) {
    for (const triple of entity.triples) {
      recordTriplePrimaryKeyReuse(survey, reuseByKey, triple);
    }
  }
  return reuseByKey;
};

const addTripleToPrimaryBatch = (
  survey: RawUsageSurvey,
  byPrimaryKey: Map<string, PrimaryTripleBatch>,
  triple: DiagEntityTriple,
  info: TripleDeltaInfo,
): void => {
  const { primary, extraCompSigKey } = info;
  const primaryKey = chunkPrimaryBatchKey(survey, primary);
  let batch = byPrimaryKey.get(primaryKey);
  if (!batch) {
    batch = {
      primaryKey,
      primaryCompSigKey: primary.compSigKey,
      primaryCompSigId: chunkCompSigId(survey, primary),
      repPrimary: primary,
      extraGroups: new Map(),
    };
    byPrimaryKey.set(primaryKey, batch);
  }
  let group = batch.extraGroups.get(extraCompSigKey);
  if (!group) {
    group = {
      extraSigKey: extraCompSigKey,
      extraCompLayers: info.extraCompLayers,
      extraCompCount: info.extraCompCount,
      triples: [],
    };
    batch.extraGroups.set(extraCompSigKey, group);
  }
  group.triples.push(triple);
};

const collectUncertainTripleBatches = (
  survey: RawUsageSurvey,
): {
  readonly primaryBatches: PrimaryTripleBatch[];
  readonly singleChunkTriples: DiagEntityTriple[];
  readonly customTriples: DiagEntityTriple[];
} => {
  const reuseByKey = countTriplePrimaryKeyReuse(survey);
  const byPrimaryKey = new Map<string, PrimaryTripleBatch>();
  const singleChunkTriples: DiagEntityTriple[] = [];
  const customTriples: DiagEntityTriple[] = [];
  for (const entity of survey.entityRoutes) {
    for (const triple of entity.triples) {
      const info = initEntityTripleSummary(survey, triple, reuseByKey);
      if (triple.isExact) {
        continue;
      }
      if (!info) {
        singleChunkTriples.push(triple);
        continue;
      }
      if (info.primary.customMaps || info.extraCustomMaps.length > 0) {
        customTriples.push(triple);
        continue;
      }
      addTripleToPrimaryBatch(survey, byPrimaryKey, triple, info);
    }
  }
  return { primaryBatches: [...byPrimaryKey.values()], singleChunkTriples, customTriples };
};

const resolveFastExactBatchTriples = (survey: RawUsageSurvey, batch: PrimaryTripleBatch): void => {
  const { fittedIndex } = survey;
  for (const group of batch.extraGroups.values()) {
    for (const triple of group.triples) {
      if (triple.isExact || !triple.chunks[triple.primaryIdx]!.isExact) {
        continue;
      }
      const info = collectTripleDeltas(survey, triple);
      if (canFastExactTriple(fittedIndex, info.primary, info)) {
        assignExactTriple(
          triple,
          info.primary.distinctEntries + countDeltaKeysAddedOverPrimary(fittedIndex, info.primary, info.deltas),
        );
      }
    }
  }
};

const resolveFastExactTriples = (
  survey: RawUsageSurvey,
  singleChunkTriples: readonly DiagEntityTriple[],
  primaryBatches: readonly PrimaryTripleBatch[],
): void => {
  for (const triple of singleChunkTriples) {
    const only = triple.chunks[triple.primaryIdx]!;
    if (only.isExact) {
      assignExactTriple(triple, only.distinctEntries);
    }
  }
  for (const batch of primaryBatches) {
    resolveFastExactBatchTriples(survey, batch);
  }
};

const recomputeTripleBounds = (triple: DiagEntityTriple): { readonly lower: number; readonly upper: number } => {
  let lower = 0;
  let upper = 0;
  for (const chunk of triple.chunks) {
    if (chunk.upperEntries <= 0) {
      continue;
    }
    if (chunk.lowerEntries > lower) {
      lower = chunk.lowerEntries;
    }
    upper += chunk.upperEntries;
  }
  return {
    lower: Math.max(triple.lowerEntries, lower),
    upper: Math.min(triple.upperEntries, upper),
  };
};

const indexTripleUncertainChunks = (survey: RawUsageSurvey, triple: DiagEntityTriple): void => {
  const seen = new Set<DiagYieldChunk>();
  for (const chunk of triple.chunks) {
    if (chunk.isExact || chunk.upperEntries <= 0 || seen.has(chunk)) {
      continue;
    }
    seen.add(chunk);
    let list = survey.chunkToTriples.get(chunk);
    if (!list) {
      list = [];
      survey.chunkToTriples.set(chunk, list);
    }
    list.push(triple);
  }
};

const tightenAndIndexUnresolvedTriples = (survey: RawUsageSurvey): void => {
  for (const entity of survey.entityRoutes) {
    for (const triple of entity.triples) {
      if (triple.isExact) {
        continue;
      }
      const { lower, upper } = recomputeTripleBounds(triple);
      triple.lowerEntries = lower;
      triple.upperEntries = upper;
      if (lower >= upper) {
        triple.isExact = true;
        continue;
      }
      indexTripleUncertainChunks(survey, triple);
    }
  }
};

const resolveCustomChunksAndTriples = (
  survey: RawUsageSurvey,
  customChunks: readonly DiagYieldChunk[],
  customTriples: readonly DiagEntityTriple[],
): void => {
  const customWork = customChunks.reduce((sum, chunk) => sum + chunk.refineWork, 0);
  if (customWork > 0 && customWork <= MAX_RAW_MATERIAL_WORK) {
    for (const chunk of customChunks) {
      const exact = computeCustomUnionSize(
        survey.fittedIndex,
        chunk.baseKeys!,
        chunk.components?.map(({ ref }) => ref),
        chunk.customMaps?.map(({ map }) => map),
      );
      chunk.distinctEntries = exact;
      chunk.lowerEntries = exact;
      chunk.upperEntries = exact;
      chunk.isExact = true;
    }
  }
  if (customTriples.length > 0) {
    const refineCtx: TripleRefineContext = {
      cache: createBoundedCompUnionCache(),
      budget: { remaining: Math.floor(MAX_RAW_MATERIAL_WORK / 4) },
      stampCursor: survey.partition ? createPartitionStampCursor(survey.partition) : undefined,
    };
    for (const triple of customTriples) {
      const exact = computeTripleExactSizeBudgeted(survey, triple, refineCtx);
      if (exact !== undefined) {
        assignExactTriple(triple, exact);
      }
    }
  }
};

const resolveUncertainChunksAndTriples = (survey: RawUsageSurvey): void => {
  const { byCompSig, customChunks } = collectUncertainDiagChunks(survey);
  const { primaryBatches, singleChunkTriples, customTriples } = collectUncertainTripleBatches(survey);
  const { compIndex, compList, totalCompSize } = collectPartitionComponents(byCompSig, primaryBatches);
  if (totalCompSize > 0 && totalCompSize <= MAX_RAW_MATERIAL_WORK) {
    const partition = buildComponentPartition(survey.fittedIndex, compList, compIndex);
    survey.partition = partition;
    resolveCompSigsAndTriplesGreedilyByPartition(
      partition,
      { byCompSig, primaryBatches },
      createPartitionStampCursor(partition),
      { remaining: MAX_RAW_MATERIAL_WORK },
    );
  } else if (byCompSig.size > 0) {
    resolveCompSigsDirectWithinBudget(survey.fittedIndex, byCompSig, Math.floor(MAX_RAW_MATERIAL_WORK / 4));
  }
  resolveFastExactTriples(survey, singleChunkTriples, primaryBatches);
  resolveCustomChunksAndTriples(survey, customChunks, customTriples);
  tightenAndIndexUnresolvedTriples(survey);
};

interface CompSourceQtyBucket {
  readonly ref: FittedCompRef;
  readonly queries: { readonly idx: number; readonly itemId: string; readonly mult: bigint }[];
}

const initialItemRouteBaseQty = (chunk: DiagYieldChunk, itemId: string): bigint => {
  let qty = 0n;
  if (chunk.rawByItem) {
    qty += chunk.rawByItem.get(itemId) ?? 0n;
  } else if (chunk.singleItem?.itemId === itemId) {
    qty += chunk.singleItem.qty;
  }
  if (chunk.extraQty) {
    qty += chunk.extraQty.get(itemId) ?? 0n;
  }
  return qty;
};

const collectRouteFittedSourceQueries = (
  chunk: DiagYieldChunk,
  idx: number,
  itemId: string,
  queriesByComp: Map<FittedCompRef, CompSourceQtyBucket>,
): bigint => {
  let customQty = 0n;
  for (const { map, multiplicity } of chunk.customMaps ?? []) {
    customQty += (map.get(itemId) ?? 0n) * multiplicity;
  }
  for (const { ref, multiplicity } of chunk.components ?? []) {
    let bucket = queriesByComp.get(ref);
    if (!bucket) {
      bucket = { ref, queries: [] };
      queriesByComp.set(ref, bucket);
    }
    bucket.queries.push({ idx, itemId, mult: multiplicity });
  }
  return customQty;
};

const computeItemRouteSourceQtys = (survey: RawUsageSurvey): bigint[] => {
  const qtys = new Array<bigint>(survey.itemRoutes.length).fill(0n);
  const queriesByComp = new Map<FittedCompRef, CompSourceQtyBucket>();
  for (let i = 0; i < survey.itemRoutes.length; i += 1) {
    const { chunk, itemId } = survey.itemRoutes[i]!;
    if (chunk.upperEntries <= 0 || chunk.selfOversized) {
      continue;
    }
    let qty = initialItemRouteBaseQty(chunk, itemId);
    if (survey.fittedTargets.has(itemId)) {
      qty += collectRouteFittedSourceQueries(chunk, i, itemId, queriesByComp);
    }
    qtys[i] = qty;
  }
  for (const { ref, queries } of queriesByComp.values()) {
    const map = componentMapFor(survey.fittedIndex, ref);
    for (const { idx, itemId, mult } of queries) {
      const count = map.get(itemId);
      if (count !== undefined) {
        qtys[idx]! += count * mult;
      }
    }
  }
  return qtys;
};

const diagItemRouteBalanceRange = (
  chunk: DiagYieldChunk,
  sourceQty: bigint,
): { readonly lower: number; readonly upper: number } => {
  if (chunk.selfOversized) {
    const size = 1 + chunk.distinctEntries;
    return { lower: size, upper: size };
  }
  const effectiveQty = sourceQty > 0n ? sourceQty : undefined;
  return {
    lower: sourceBalanceForQty(chunk.lowerEntries, effectiveQty),
    upper: sourceBalanceForQty(chunk.upperEntries, effectiveQty),
  };
};

const creditItemRoutes = (survey: RawUsageSurvey): void => {
  const sourceQtys = computeItemRouteSourceQtys(survey);
  for (let i = 0; i < survey.itemRoutes.length; i += 1) {
    const route = survey.itemRoutes[i]!;
    if (route.chunk.upperEntries > 0) {
      const { lower, upper } = diagItemRouteBalanceRange(route.chunk, sourceQtys[i]!);
      const usage = creditSourceUsage(
        survey,
        route.origin,
        { ops: 1, entriesLower: lower, entriesUpper: upper, workLower: lower, workUpper: upper },
        true,
      );
      registerUncertainChunkConsumer(survey, usage, route.chunk, 1);
    }
  }
  for (const itemId of [...survey.registry.items.keys()].sort(compareCodeUnits)) {
    const item = survey.registry.items.get(itemId)!;
    if (!item.unpack?.inPlace) {
      continue;
    }
    let entries = 2;
    if (item.unpack.item === item.id) {
      entries = item.unpack.count === 1 ? 0 : 1;
    }
    creditSourceUsage(
      survey,
      { section: 'items', id: item.id, path: '.unpack' },
      exactUsageDelta(1, entries, entries),
      true,
    );
  }
};

const creditRecipeComponents = (survey: RawUsageSurvey): void => {
  for (const recipeId of [...survey.registry.recipes.keys()].sort(compareCodeUnits)) {
    const recipe = survey.registry.recipes.get(recipeId)!;
    if (recipe.kind === 'repair') {
      continue;
    }
    const solidCount = countSolidInputs(recipe);
    if (solidCount === undefined) {
      continue;
    }
    const compOrigin: MaterialOrigin = { section: 'recipes', id: recipe.id, path: '.components' };
    const { result } = recipe;
    if ('item' in result) {
      const entries = solidCount + 1 + indexedFittedDistinctCount(survey.fittedIndex, result.item);
      creditSourceUsage(survey, compOrigin, exactUsageDelta(1, entries, entries), true);
      continue;
    }
    const ops = 'block' in result ? placedBlockIds(recipe).length : 1;
    const entries = ops * (solidCount + 1);
    creditSourceUsage(survey, compOrigin, exactUsageDelta(ops, entries, entries), true);
  }
};

const creditBoardingRoutes = (survey: RawUsageSurvey): void => {
  for (const { placers, chunk } of survey.boardingRoutes) {
    if (chunk.upperEntries === 0) {
      continue;
    }
    const lower = 1 + chunk.lowerEntries;
    const upper = 1 + chunk.upperEntries;
    survey.totalOps += 1;
    survey.totalEntriesLower += lower;
    survey.totalEntriesUpper += upper;
    survey.totalWorkLower += lower;
    survey.totalWorkUpper += upper;
    creditSplitUsage(
      survey,
      placers,
      { ops: 1, entriesLower: lower, entriesUpper: upper, workLower: lower, workUpper: upper },
      { chunk },
    );
  }
};

const creditEntityRoutes = (survey: RawUsageSurvey): void => {
  for (const entity of survey.entityRoutes) {
    const baseHeader = entity.failureGroupCount > 0 ? 3 + entity.failureGroupCount : 1;
    if (entity.failureGroupOps > 0 || entity.failureGroupEntries > 0) {
      survey.totalOps += entity.failureGroupOps;
      survey.totalEntriesLower += entity.failureGroupEntries;
      survey.totalEntriesUpper += entity.failureGroupEntries;
      survey.totalWorkLower += entity.failureGroupEntries;
      survey.totalWorkUpper += entity.failureGroupEntries;
      creditSplitUsage(
        survey,
        entity.placers,
        exactUsageDelta(entity.failureGroupOps, entity.failureGroupEntries, entity.failureGroupEntries),
      );
    }
    for (const triple of entity.triples) {
      if (entity.failureGroupCount === 0 && triple.upperEntries === 0) {
        continue;
      }
      const lower = baseHeader + triple.lowerEntries;
      const upper = baseHeader + triple.upperEntries;
      survey.totalOps += 1;
      survey.totalEntriesLower += lower;
      survey.totalEntriesUpper += upper;
      survey.totalWorkLower += lower;
      survey.totalWorkUpper += upper;
      creditSplitUsage(
        survey,
        entity.placers,
        { ops: 1, entriesLower: lower, entriesUpper: upper, workLower: lower, workUpper: upper },
        { triple },
      );
    }
  }
};

interface TarjanState {
  readonly indexOf: Map<string, number>;
  readonly lowLink: Map<string, number>;
  readonly onStack: Set<string>;
  readonly tarjanStack: string[];
  readonly sccOf: Map<string, number>;
  readonly sccs: string[][];
  nextIndex: number;
}

const popTarjanScc = (state: TarjanState, root: string): void => {
  const id = state.sccs.length;
  const members: string[] = [];
  while (state.tarjanStack.length > 0) {
    const node = state.tarjanStack.pop()!;
    state.onStack.delete(node);
    state.sccOf.set(node, id);
    members.push(node);
    if (node === root) {
      break;
    }
  }
  state.sccs.push(members);
};

const pushTarjanNode = (
  state: TarjanState,
  frames: { readonly node: string; readonly neighbors: readonly string[]; cursor: number }[],
  nextByBlock: ReadonlyMap<string, readonly string[]>,
  node: string,
): void => {
  state.indexOf.set(node, state.nextIndex);
  state.lowLink.set(node, state.nextIndex);
  state.nextIndex += 1;
  state.tarjanStack.push(node);
  state.onStack.add(node);
  frames.push({ node, neighbors: nextByBlock.get(node) ?? [], cursor: 0 });
};

const runTarjanFrom = (
  start: string,
  nextByBlock: ReadonlyMap<string, readonly string[]>,
  state: TarjanState,
): void => {
  const frames: { readonly node: string; readonly neighbors: readonly string[]; cursor: number }[] = [];
  pushTarjanNode(state, frames, nextByBlock, start);
  while (frames.length > 0) {
    const frame = frames.at(-1)!;
    if (frame.cursor < frame.neighbors.length) {
      const next = frame.neighbors[frame.cursor]!;
      frame.cursor += 1;
      if (!state.indexOf.has(next)) {
        pushTarjanNode(state, frames, nextByBlock, next);
      } else if (state.onStack.has(next)) {
        state.lowLink.set(frame.node, Math.min(state.lowLink.get(frame.node)!, state.indexOf.get(next)!));
      }
      continue;
    }
    frames.pop();
    const parent = frames.at(-1);
    if (parent) {
      state.lowLink.set(parent.node, Math.min(state.lowLink.get(parent.node)!, state.lowLink.get(frame.node)!));
    }
    if (state.lowLink.get(frame.node) === state.indexOf.get(frame.node)) {
      popTarjanScc(state, frame.node);
    }
  }
};

/** Iterative Tarjan SCC decomposition returning SCCs in reverse topological order (sinks first, sources last). */
const tarjanBlockSccs = (
  nextByBlock: ReadonlyMap<string, readonly string[]>,
): { readonly sccOf: Map<string, number>; readonly sccs: string[][] } => {
  const state: TarjanState = {
    indexOf: new Map(),
    lowLink: new Map(),
    onStack: new Set(),
    tarjanStack: [],
    sccOf: new Map(),
    sccs: [],
    nextIndex: 0,
  };
  for (const start of [...nextByBlock.keys()].sort(compareCodeUnits)) {
    if (!state.indexOf.has(start)) {
      runTarjanFrom(start, nextByBlock, state);
    }
  }
  return { sccOf: state.sccOf, sccs: state.sccs };
};

const addChunkMult = (target: Map<DiagYieldChunk, number>, chunk: DiagYieldChunk, mult: number): void => {
  if (mult > 0) {
    target.set(chunk, (target.get(chunk) ?? 0) + mult);
  }
};

const mergeChunkMults = (
  target: Map<DiagYieldChunk, number>,
  source: ReadonlyMap<DiagYieldChunk, number>,
  scale = 1,
): void => {
  for (const [chunk, mult] of source) {
    addChunkMult(target, chunk, mult * scale);
  }
};

interface BlockSccCost {
  readonly ops: number;
  readonly entriesLower: number;
  readonly entriesUpper: number;
  readonly uncertainChunks?: ReadonlyMap<DiagYieldChunk, number> | undefined;
}

interface BlockSccDag {
  readonly count: number;
  readonly sccs: readonly (readonly string[])[];
  readonly sccOf: ReadonlyMap<string, number>;
  readonly minBlockId: readonly string[];
  readonly ops: readonly number[];
  readonly entriesLower: readonly number[];
  readonly entriesUpper: readonly number[];
  readonly uncertainChunks: readonly ReadonlyMap<DiagYieldChunk, number>[];
  readonly directPlacers: readonly Map<string, MaterialOrigin>[];
  readonly prevSccs: readonly (readonly number[])[];
}

const recordBlockSccEdges = (
  id: string,
  sccIdx: number,
  nextByBlock: ReadonlyMap<string, readonly string[]>,
  state: { readonly sccOf: ReadonlyMap<string, number>; readonly prevSets: readonly Set<number>[] },
): void => {
  for (const next of nextByBlock.get(id) ?? []) {
    const nextScc = state.sccOf.get(next);
    if (nextScc !== undefined && nextScc !== sccIdx) {
      state.prevSets[nextScc]!.add(sccIdx);
    }
  }
};

const summarizeBlockSccMembers = (
  sccIdx: number,
  members: readonly string[],
  context: {
    readonly nextByBlock: ReadonlyMap<string, readonly string[]>;
    readonly sccOf: ReadonlyMap<string, number>;
    readonly costByBlock: ReadonlyMap<string, BlockSccCost>;
    readonly placedBlocks: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>;
    readonly prevSets: readonly Set<number>[];
  },
): {
  readonly bestId: string;
  readonly ops: number;
  readonly entriesLower: number;
  readonly entriesUpper: number;
  readonly uncertain: Map<DiagYieldChunk, number>;
  readonly placers: Map<string, MaterialOrigin>;
} => {
  let bestId = members[0]!;
  let ops = 0;
  let entriesLower = 0;
  let entriesUpper = 0;
  const uncertain = new Map<DiagYieldChunk, number>();
  const placers = new Map<string, MaterialOrigin>();
  for (const id of members) {
    if (compareCodeUnits(id, bestId) < 0) {
      bestId = id;
    }
    const cost = context.costByBlock.get(id);
    if (cost) {
      ops += cost.ops;
      entriesLower += cost.entriesLower;
      entriesUpper += cost.entriesUpper;
      if (cost.uncertainChunks) {
        mergeChunkMults(uncertain, cost.uncertainChunks);
      }
    }
    for (const [sourceKey, origin] of context.placedBlocks.get(id) ?? []) {
      placers.set(sourceKey, pickBetterOrigin(placers.get(sourceKey), origin));
    }
    recordBlockSccEdges(id, sccIdx, context.nextByBlock, context);
  }
  return { bestId, ops, entriesLower, entriesUpper, uncertain, placers };
};

const buildBlockSccDag = (
  nextByBlock: ReadonlyMap<string, readonly string[]>,
  costByBlock: ReadonlyMap<string, BlockSccCost>,
  placedBlocks: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>,
): BlockSccDag => {
  const { sccOf, sccs } = tarjanBlockSccs(nextByBlock);
  const count = sccs.length;
  const minBlockId: string[] = [];
  const ops: number[] = [];
  const entriesLower: number[] = [];
  const entriesUpper: number[] = [];
  const uncertainChunks: Map<DiagYieldChunk, number>[] = [];
  const directPlacers: Map<string, MaterialOrigin>[] = [];
  const prevSets = Array.from({ length: count }, () => new Set<number>());
  const summaryContext = { nextByBlock, sccOf, costByBlock, placedBlocks, prevSets };
  for (let s = 0; s < count; s += 1) {
    const summary = summarizeBlockSccMembers(s, sccs[s]!, summaryContext);
    minBlockId.push(summary.bestId);
    ops.push(summary.ops);
    entriesLower.push(summary.entriesLower);
    entriesUpper.push(summary.entriesUpper);
    uncertainChunks.push(summary.uncertain);
    directPlacers.push(summary.placers);
  }
  return {
    count,
    sccs,
    sccOf,
    minBlockId,
    ops,
    entriesLower,
    entriesUpper,
    uncertainChunks,
    directPlacers,
    prevSccs: prevSets.map((set) => [...set]),
  };
};

interface SccPlacerReach {
  state: string | 'shared' | undefined;
  origin: MaterialOrigin | undefined;
}

const mergeSccPlacerReach = (current: SccPlacerReach, incoming: SccPlacerReach): void => {
  if (incoming.state === undefined) {
    return;
  }
  if (current.state === undefined) {
    current.state = incoming.state;
    current.origin = incoming.origin;
    return;
  }
  if (current.state === incoming.state && current.state !== 'shared') {
    current.origin = pickBetterOrigin(current.origin, incoming.origin!);
    return;
  }
  current.state = 'shared';
  current.origin = undefined;
};

/** Propagates single-placer ownership and a guaranteed-reachable origin along directed SCC paths. */
const propagateSccPlacers = (
  dag: BlockSccDag,
): { readonly states: (string | 'shared' | undefined)[]; readonly singleOrigins: (MaterialOrigin | undefined)[] } => {
  const states: (string | 'shared' | undefined)[] = new Array(dag.count);
  const singleOrigins: (MaterialOrigin | undefined)[] = new Array(dag.count);
  // Tarjan emits sinks first and roots last, so descending index order visits every predecessor before its successors.
  for (let s = dag.count - 1; s >= 0; s -= 1) {
    const direct = dag.directPlacers[s]!;
    const acc: SccPlacerReach = { state: undefined, origin: undefined };
    if (direct.size === 1) {
      const [sourceKey, origin] = [...direct.entries()][0]!;
      acc.state = sourceKey;
      acc.origin = origin;
    } else if (direct.size > 1) {
      acc.state = 'shared';
    }
    for (const prev of dag.prevSccs[s]!) {
      mergeSccPlacerReach(acc, { state: states[prev], origin: singleOrigins[prev] });
    }
    states[s] = acc.state;
    singleOrigins[s] = acc.origin;
  }
  return { states, singleOrigins };
};

const SHARED_BITSET_CHUNK_SOURCES = 2048;

const popcount32 = (value: number): number => {
  let x = value - ((value >>> 1) & 0x55_55_55_55);
  x = (x & 0x33_33_33_33) + ((x >>> 2) & 0x33_33_33_33);
  return (((x + (x >>> 4)) & 0x0f_0f_0f_0f) * 0x01_01_01_01) >>> 24;
};

const popcountBitsetRow = (bits: Uint32Array, rowOffset: number, words: number): number => {
  let total = 0;
  for (let w = 0; w < words; w += 1) {
    const word = bits[rowOffset + w]!;
    if (word !== 0) {
      total += popcount32(word);
    }
  }
  return total;
};

const collectActiveAncestorSccs = (dag: BlockSccDag, costlySharedSccs: readonly number[]): number[] => {
  const active = new Set<number>(costlySharedSccs);
  const queue = [...costlySharedSccs];
  while (queue.length > 0) {
    const s = queue.pop()!;
    for (const prev of dag.prevSccs[s]!) {
      if (!active.has(prev)) {
        active.add(prev);
        queue.push(prev);
      }
    }
  }
  // Descending Tarjan SCC index order is topological order for the condensed DAG.
  return [...active].sort((a, b) => b - a);
};

interface ChainBlockNode {
  ops: number;
  entriesLower: number;
  entriesUpper: number;
  readonly repScc: number;
  minBlockId: string;
  readonly prevs: readonly number[];
  readonly directSources: readonly string[];
  readonly uncertainChunks: Map<DiagYieldChunk, number>;
}

interface CompressedBlockNode {
  ops: number;
  entriesLower: number;
  entriesUpper: number;
  minBlockId: string;
  heaviestRepScc: number;
  heaviestRepWeight: number;
  readonly prevs: readonly number[];
  readonly directSources: readonly string[];
  readonly uncertainChunks: Map<DiagYieldChunk, number>;
}

interface CompressedBlockDag {
  readonly nodes: readonly CompressedBlockNode[];
  readonly costlyNodeIndices: readonly number[];
  readonly sortedSources: readonly string[];
  readonly directSourceIds: readonly (readonly number[])[];
}

const blockCostWeight = (ops: number, entriesUpper: number): number => entriesUpper * 2 + ops;

const mappedCompressedPrevs = (prevSccs: readonly number[], compressedOfScc: ReadonlyMap<number, number>): number[] => {
  const prevSet = new Set<number>();
  for (const prev of prevSccs) {
    prevSet.add(compressedOfScc.get(prev)!);
  }
  return [...prevSet].sort((a, b) => a - b);
};

const compressedSignatureFor = (
  mappedPrevs: readonly number[],
  directSources: readonly string[],
): string | undefined => {
  if (directSources.length === 0) {
    return `p:${mappedPrevs.join(',')}`;
  }
  if (mappedPrevs.length === 0) {
    return `d:${directSources.join('\0')}`;
  }
  return undefined;
};

const mergeSccIntoParentChain = (parent: ChainBlockNode, dag: BlockSccDag, scc: number, includeCost: boolean): void => {
  if (includeCost) {
    parent.ops += dag.ops[scc]!;
    parent.entriesLower += dag.entriesLower[scc]!;
    parent.entriesUpper += dag.entriesUpper[scc]!;
    mergeChunkMults(parent.uncertainChunks, dag.uncertainChunks[scc]!);
  }
  if (compareCodeUnits(dag.minBlockId[scc]!, parent.minBlockId) < 0) {
    parent.minBlockId = dag.minBlockId[scc]!;
  }
};

/** Pass 1 (Rule A): contracts single-predecessor zero-placer chains/trees while keeping each root's `repScc` intact. */
const contractActiveBlockChains = (
  dag: BlockSccDag,
  activeOrder: readonly number[],
  costlySet: ReadonlySet<number>,
): ChainBlockNode[] => {
  const treeOfScc = new Map<number, number>();
  const trees: ChainBlockNode[] = [];
  for (const scc of activeOrder) {
    const includeCost = costlySet.has(scc);
    const mappedPrevs = mappedCompressedPrevs(dag.prevSccs[scc]!, treeOfScc);
    const direct = dag.directPlacers[scc]!;
    if (direct.size === 0 && mappedPrevs.length === 1) {
      const parentIdx = mappedPrevs[0]!;
      mergeSccIntoParentChain(trees[parentIdx]!, dag, scc, includeCost);
      treeOfScc.set(scc, parentIdx);
      continue;
    }
    const treeIdx = trees.length;
    trees.push({
      ops: includeCost ? dag.ops[scc]! : 0,
      entriesLower: includeCost ? dag.entriesLower[scc]! : 0,
      entriesUpper: includeCost ? dag.entriesUpper[scc]! : 0,
      repScc: scc,
      minBlockId: dag.minBlockId[scc]!,
      prevs: mappedPrevs,
      directSources: [...direct.keys()].sort(compareCodeUnits),
      uncertainChunks: includeCost ? new Map(dag.uncertainChunks[scc]!) : new Map(),
    });
    treeOfScc.set(scc, treeIdx);
  }
  return trees;
};

const mergeTreeIntoCompressedNode = (target: CompressedBlockNode, tree: ChainBlockNode, dag: BlockSccDag): void => {
  target.ops += tree.ops;
  target.entriesLower += tree.entriesLower;
  target.entriesUpper += tree.entriesUpper;
  mergeChunkMults(target.uncertainChunks, tree.uncertainChunks);
  if (compareCodeUnits(tree.minBlockId, target.minBlockId) < 0) {
    target.minBlockId = tree.minBlockId;
  }
  const treeWeight = blockCostWeight(tree.ops, tree.entriesUpper);
  if (
    treeWeight > target.heaviestRepWeight ||
    (treeWeight === target.heaviestRepWeight &&
      compareCodeUnits(dag.minBlockId[tree.repScc]!, dag.minBlockId[target.heaviestRepScc]!) < 0)
  ) {
    target.heaviestRepScc = tree.repScc;
    target.heaviestRepWeight = treeWeight;
  }
};

const finalizeCompressedBlockDag = (nodes: readonly CompressedBlockNode[]): CompressedBlockDag => {
  const allSources = new Set<string>();
  for (const node of nodes) {
    for (const sourceKey of node.directSources) {
      allSources.add(sourceKey);
    }
  }
  const sortedSources = [...allSources].sort(compareCodeUnits);
  const sourceIndexOf = new Map<string, number>();
  sortedSources.forEach((sourceKey, idx) => {
    sourceIndexOf.set(sourceKey, idx);
  });
  const directSourceIds = nodes.map((node) => node.directSources.map((sourceKey) => sourceIndexOf.get(sourceKey)!));
  const costlyNodeIndices = nodes
    .map((_, idx) => idx)
    .filter((idx) => nodes[idx]!.ops > 0 || nodes[idx]!.entriesUpper > 0)
    .sort((a, b) => compareCodeUnits(nodes[a]!.minBlockId, nodes[b]!.minBlockId));
  return { nodes, costlyNodeIndices, sortedSources, directSourceIds };
};

/**
 * Compresses the active shared-block SCC DAG for bitset cost sharing in two passes:
 * 1) Contract single-predecessor zero-placer chains/trees while preserving each chain's root `repScc`.
 * 2) Merge identical-signature parallel cohorts while retaining the heaviest constituent chain's `heaviestRepScc`
 *    so origin resolution always walks the uncompressed DAG from the actual costly root.
 */
const compressActiveBlockDag = (dag: BlockSccDag, costlySharedSccs: readonly number[]): CompressedBlockDag => {
  const costlySet = new Set<number>(costlySharedSccs);
  const activeOrder = collectActiveAncestorSccs(dag, costlySharedSccs);
  const trees = contractActiveBlockChains(dag, activeOrder, costlySet);
  const compressedOfTree = new Map<number, number>();
  const nodes: CompressedBlockNode[] = [];
  const bySignature = new Map<string, number>();

  for (let t = 0; t < trees.length; t += 1) {
    const tree = trees[t]!;
    const mappedPrevs = mappedCompressedPrevs(tree.prevs, compressedOfTree);
    const signature = compressedSignatureFor(mappedPrevs, tree.directSources);
    const existingIdx = signature === undefined ? undefined : bySignature.get(signature);
    if (existingIdx !== undefined) {
      mergeTreeIntoCompressedNode(nodes[existingIdx]!, tree, dag);
      compressedOfTree.set(t, existingIdx);
      continue;
    }
    const nodeIdx = nodes.length;
    nodes.push({
      ops: tree.ops,
      entriesLower: tree.entriesLower,
      entriesUpper: tree.entriesUpper,
      minBlockId: tree.minBlockId,
      heaviestRepScc: tree.repScc,
      heaviestRepWeight: blockCostWeight(tree.ops, tree.entriesUpper),
      prevs: mappedPrevs,
      directSources: tree.directSources,
      uncertainChunks: new Map(tree.uncertainChunks),
    });
    compressedOfTree.set(t, nodeIdx);
    if (signature !== undefined) {
      bySignature.set(signature, nodeIdx);
    }
  }
  return finalizeCompressedBlockDag(nodes);
};

/** Maps every source that directly places only a single SCC in `dag` to its exact placement origin in O(|dag|). */
const buildSingleDirectBlockOrigins = (dag: BlockSccDag): Map<string, MaterialOrigin> => {
  const single = new Map<string, MaterialOrigin>();
  const multiple = new Set<string>();
  for (let s = 0; s < dag.count; s += 1) {
    for (const [sourceKey, origin] of dag.directPlacers[s]!) {
      if (multiple.has(sourceKey)) {
        continue;
      }
      if (single.has(sourceKey)) {
        single.delete(sourceKey);
        multiple.add(sourceKey);
      } else {
        single.set(sourceKey, origin);
      }
    }
  }
  return single;
};

/** Resolves `sourceKey`'s best placement origin that can reach `targetScc` on the uncompressed `dag` without caching maps. */
const resolveSourceBlockOrigin = (
  dag: BlockSccDag,
  sourceKey: string,
  targetScc: number,
  singleDirectBySource: ReadonlyMap<string, MaterialOrigin>,
): MaterialOrigin => {
  const onlyOrigin = singleDirectBySource.get(sourceKey);
  if (onlyOrigin) {
    return onlyOrigin;
  }
  const visited = new Uint8Array(dag.count);
  visited[targetScc] = 1;
  const queue = [targetScc];
  let best: MaterialOrigin | undefined;
  while (queue.length > 0) {
    const s = queue.pop()!;
    const direct = dag.directPlacers[s]!.get(sourceKey);
    if (direct) {
      best = pickBetterOrigin(best, direct);
    }
    for (const prev of dag.prevSccs[s]!) {
      if (!visited[prev]) {
        visited[prev] = 1;
        queue.push(prev);
      }
    }
  }
  return best!;
};

/** Resolves one deterministic placement origin that can reach `targetScc` on the uncompressed `dag`. */
const resolveAnyBlockOrigin = (dag: BlockSccDag, targetScc: number): MaterialOrigin | undefined => {
  const visited = new Uint8Array(dag.count);
  visited[targetScc] = 1;
  const queue = [targetScc];
  let best: MaterialOrigin | undefined;
  while (queue.length > 0) {
    const s = queue.pop()!;
    for (const origin of dag.directPlacers[s]!.values()) {
      best = pickBetterOrigin(best, origin);
    }
    for (const prev of dag.prevSccs[s]!) {
      if (!visited[prev]) {
        visited[prev] = 1;
        queue.push(prev);
      }
    }
  }
  return best;
};

interface BitsetChunkSlice {
  readonly start: number;
  readonly end: number;
  readonly words: number;
  readonly bits: Uint32Array;
}

const propagateCompressedBitsetChunk = (plan: CompressedBlockDag, slice: BitsetChunkSlice): void => {
  const rows = plan.nodes.length;
  const { start, end, words, bits } = slice;
  bits.fill(0, 0, rows * words);
  for (let idx = 0; idx < rows; idx += 1) {
    const rowOffset = idx * words;
    for (const sourceIdx of plan.directSourceIds[idx]!) {
      if (sourceIdx >= start && sourceIdx < end) {
        const bit = sourceIdx - start;
        bits[rowOffset + (bit >>> 5)]! |= 1 << (bit & 31);
      }
    }
    for (const prevIdx of plan.nodes[idx]!.prevs) {
      const prevOffset = prevIdx * words;
      for (let w = 0; w < words; w += 1) {
        bits[rowOffset + w]! |= bits[prevOffset + w]!;
      }
    }
  }
};

interface BitsetRowGroup {
  readonly rowOffset: number;
  shareOps: number;
  shareEntriesLower: number;
  shareEntriesUpper: number;
  rawOps: number;
  rawEntriesLower: number;
  heaviestRepScc: number;
  heaviestWeight: number;
  heaviestShareOps: number;
  heaviestShareEntries: number;
  readonly uncertainShares: Map<DiagYieldChunk, number>;
}

const bitsetSliceKey = (bits: Uint32Array, rowOffset: number, words: number): string | undefined => {
  let anyNonZero = false;
  let key = '';
  for (let w = 0; w < words; w += 1) {
    const word = bits[rowOffset + w]!;
    if (word !== 0) {
      anyNonZero = true;
    }
    key += `${word.toString(36)},`;
  }
  return anyNonZero ? key : undefined;
};

const createBitsetRowGroup = (
  node: CompressedBlockNode,
  rowOffset: number,
  invReach: number,
  trackUncertain: boolean,
): BitsetRowGroup => {
  const uncertainShares = new Map<DiagYieldChunk, number>();
  if (trackUncertain && node.uncertainChunks.size > 0) {
    mergeChunkMults(uncertainShares, node.uncertainChunks, invReach);
  }
  const shareOps = node.ops * invReach;
  const shareEntriesUpper = node.entriesUpper * invReach;
  return {
    rowOffset,
    shareOps,
    shareEntriesLower: node.entriesLower * invReach,
    shareEntriesUpper,
    rawOps: node.ops,
    rawEntriesLower: node.entriesLower,
    heaviestRepScc: node.heaviestRepScc,
    heaviestWeight: node.heaviestRepWeight,
    heaviestShareOps: shareOps,
    heaviestShareEntries: shareEntriesUpper,
    uncertainShares,
  };
};

const mergeNodeIntoBitsetRowGroup = (
  dag: BlockSccDag,
  existing: BitsetRowGroup,
  node: CompressedBlockNode,
  opts: { readonly invReach: number; readonly trackUncertain: boolean },
): void => {
  const shareOps = node.ops * opts.invReach;
  const shareEntriesUpper = node.entriesUpper * opts.invReach;
  existing.shareOps += shareOps;
  existing.shareEntriesLower += node.entriesLower * opts.invReach;
  existing.shareEntriesUpper += shareEntriesUpper;
  existing.rawOps += node.ops;
  existing.rawEntriesLower += node.entriesLower;
  if (
    node.heaviestRepWeight > existing.heaviestWeight ||
    (node.heaviestRepWeight === existing.heaviestWeight &&
      compareCodeUnits(dag.minBlockId[node.heaviestRepScc]!, dag.minBlockId[existing.heaviestRepScc]!) < 0)
  ) {
    existing.heaviestRepScc = node.heaviestRepScc;
    existing.heaviestWeight = node.heaviestRepWeight;
    existing.heaviestShareOps = shareOps;
    existing.heaviestShareEntries = shareEntriesUpper;
  }
  if (opts.trackUncertain && node.uncertainChunks.size > 0) {
    mergeChunkMults(existing.uncertainShares, node.uncertainChunks, opts.invReach);
  }
};

const groupCostlyBitsetRows = (
  plan: CompressedBlockDag,
  dag: BlockSccDag,
  reachCounts: Int32Array,
  slice: { readonly bits: Uint32Array; readonly words: number; readonly trackUncertain: boolean },
): Map<string, BitsetRowGroup> => {
  const groups = new Map<string, BitsetRowGroup>();
  for (let c = 0; c < plan.costlyNodeIndices.length; c += 1) {
    const reachCount = reachCounts[c]!;
    if (reachCount <= 0) {
      continue;
    }
    const nodeIdx = plan.costlyNodeIndices[c]!;
    const rowOffset = nodeIdx * slice.words;
    const key = bitsetSliceKey(slice.bits, rowOffset, slice.words);
    if (key === undefined) {
      continue;
    }
    const node = plan.nodes[nodeIdx]!;
    const invReach = 1 / reachCount;
    const existing = groups.get(key);
    if (existing) {
      mergeNodeIntoBitsetRowGroup(dag, existing, node, { invReach, trackUncertain: slice.trackUncertain });
    } else {
      groups.set(key, createBitsetRowGroup(node, rowOffset, invReach, slice.trackUncertain));
    }
  }
  return groups;
};

const MAX_EXPANDED_BLOCK_UNCERTAIN_PAIRS = 65_536;

interface SharedBlockAccumulators {
  readonly sourceOps: Float64Array;
  readonly sourceEntriesLower: Float64Array;
  readonly sourceEntriesUpper: Float64Array;
  readonly soloOps: Float64Array;
  readonly soloEntriesLower: Float64Array;
  readonly heaviestRepScc: Int32Array;
  readonly heaviestWeight: Float64Array;
  readonly heaviestShareOps: Float64Array;
  readonly heaviestShareEntries: Float64Array;
  readonly uniqueChunks: readonly DiagYieldChunk[];
  readonly chunkIndexMap: ReadonlyMap<DiagYieldChunk, number>;
  readonly chunkSourceShares?: Float64Array | undefined;
  readonly dagChunkNodes?: Map<DiagYieldChunk, { readonly nodeIdx: number; readonly shareMult: number }[]> | undefined;
}

const applyBitsetGroupToSource = (
  dag: BlockSccDag,
  group: BitsetRowGroup,
  sourceIdx: number,
  acc: SharedBlockAccumulators,
): void => {
  acc.sourceOps[sourceIdx]! += group.shareOps;
  acc.sourceEntriesLower[sourceIdx]! += group.shareEntriesLower;
  acc.sourceEntriesUpper[sourceIdx]! += group.shareEntriesUpper;
  acc.soloOps[sourceIdx]! += group.rawOps;
  acc.soloEntriesLower[sourceIdx]! += group.rawEntriesLower;
  const curScc = acc.heaviestRepScc[sourceIdx]!;
  if (
    curScc < 0 ||
    group.heaviestWeight > acc.heaviestWeight[sourceIdx]! ||
    (group.heaviestWeight === acc.heaviestWeight[sourceIdx]! &&
      compareCodeUnits(dag.minBlockId[group.heaviestRepScc]!, dag.minBlockId[curScc]!) < 0)
  ) {
    acc.heaviestRepScc[sourceIdx] = group.heaviestRepScc;
    acc.heaviestWeight[sourceIdx] = group.heaviestWeight;
    acc.heaviestShareOps[sourceIdx] = group.heaviestShareOps;
    acc.heaviestShareEntries[sourceIdx] = group.heaviestShareEntries;
  }
  if (acc.chunkSourceShares && group.uncertainShares.size > 0) {
    const stride = acc.sourceOps.length;
    for (const [chunk, mult] of group.uncertainShares) {
      const idx = acc.chunkIndexMap.get(chunk)!;
      acc.chunkSourceShares[idx * stride + sourceIdx]! += mult;
    }
  }
};

const distributeSharedSccChunk = (
  ctx: { readonly plan: CompressedBlockDag; readonly dag: BlockSccDag; readonly reachCounts: Int32Array },
  chunk: { readonly start: number; readonly words: number; readonly bits: Uint32Array },
  acc: SharedBlockAccumulators,
): void => {
  const groups = groupCostlyBitsetRows(ctx.plan, ctx.dag, ctx.reachCounts, {
    ...chunk,
    trackUncertain: Boolean(acc.chunkSourceShares),
  });
  for (const group of groups.values()) {
    for (let w = 0; w < chunk.words; w += 1) {
      let word = chunk.bits[group.rowOffset + w]!;
      while (word !== 0) {
        const lowest = word & -word;
        const sourceIdx = chunk.start + (w << 5) + (31 - Math.clz32(lowest));
        applyBitsetGroupToSource(ctx.dag, group, sourceIdx, acc);
        word ^= lowest;
      }
    }
  }
};

const collectPlanUniqueUncertainChunks = (
  plan: CompressedBlockDag,
): { readonly uniqueChunks: DiagYieldChunk[]; readonly chunkIndexMap: Map<DiagYieldChunk, number> } => {
  const uniqueChunks: DiagYieldChunk[] = [];
  const chunkIndexMap = new Map<DiagYieldChunk, number>();
  for (const nodeIdx of plan.costlyNodeIndices) {
    for (const chunk of plan.nodes[nodeIdx]!.uncertainChunks.keys()) {
      if (!chunkIndexMap.has(chunk)) {
        chunkIndexMap.set(chunk, uniqueChunks.length);
        uniqueChunks.push(chunk);
      }
    }
  }
  return { uniqueChunks, chunkIndexMap };
};

const buildDagChunkNodes = (
  plan: CompressedBlockDag,
  reachCounts: Int32Array,
): Map<DiagYieldChunk, { readonly nodeIdx: number; readonly shareMult: number }[]> => {
  const chunkNodes = new Map<DiagYieldChunk, { readonly nodeIdx: number; readonly shareMult: number }[]>();
  for (let c = 0; c < plan.costlyNodeIndices.length; c += 1) {
    const reachCount = reachCounts[c]!;
    if (reachCount <= 0) {
      continue;
    }
    const nodeIdx = plan.costlyNodeIndices[c]!;
    const invReach = 1 / reachCount;
    for (const [chunk, mult] of plan.nodes[nodeIdx]!.uncertainChunks) {
      const list = chunkNodes.get(chunk);
      const entry = { nodeIdx, shareMult: mult * invReach };
      if (list) {
        list.push(entry);
      } else {
        chunkNodes.set(chunk, [entry]);
      }
    }
  }
  return chunkNodes;
};

const recordSoloBlockUsage = (
  survey: RawUsageSurvey,
  target: SourceOriginTarget,
  cost: { readonly ops: number; readonly entriesLower: number; readonly weight: number },
): void => {
  const existing = survey.soloBlockUsage.get(target.sourceKey);
  if (!existing) {
    survey.soloBlockUsage.set(target.sourceKey, {
      ops: cost.ops,
      entriesLower: cost.entriesLower,
      heaviestWeight: cost.weight,
      origin: target.origin,
      originResolve: target.originResolve,
    });
    return;
  }
  existing.ops += cost.ops;
  existing.entriesLower += cost.entriesLower;
  if (cost.weight > existing.heaviestWeight) {
    existing.heaviestWeight = cost.weight;
    existing.origin = target.origin;
    existing.originResolve = target.originResolve;
  } else if (cost.weight === existing.heaviestWeight) {
    const candidateOrigin = target.origin ?? target.originResolve!();
    if (compareOriginsDeterministic(candidateOrigin, resolveLazyMaterialOrigin(existing)) > 0) {
      existing.origin = candidateOrigin;
      existing.originResolve = undefined;
    }
  }
};

const createSharedBlockAccumulators = (
  sourceCount: number,
  uniqueChunks: readonly DiagYieldChunk[],
  chunkIndexMap: ReadonlyMap<DiagYieldChunk, number>,
  expandShares: boolean,
): SharedBlockAccumulators => ({
  sourceOps: new Float64Array(sourceCount),
  sourceEntriesLower: new Float64Array(sourceCount),
  sourceEntriesUpper: new Float64Array(sourceCount),
  soloOps: new Float64Array(sourceCount),
  soloEntriesLower: new Float64Array(sourceCount),
  heaviestRepScc: new Int32Array(sourceCount).fill(-1),
  heaviestWeight: new Float64Array(sourceCount),
  heaviestShareOps: new Float64Array(sourceCount),
  heaviestShareEntries: new Float64Array(sourceCount),
  uniqueChunks,
  chunkIndexMap,
  ...(expandShares ? { chunkSourceShares: new Float64Array(uniqueChunks.length * sourceCount) } : {}),
});

const accumulateCostlyReachCounts = (
  plan: CompressedBlockDag,
  bits: Uint32Array,
  words: number,
  reachCounts: Int32Array,
): void => {
  for (let c = 0; c < plan.costlyNodeIndices.length; c += 1) {
    reachCounts[c]! += popcountBitsetRow(bits, plan.costlyNodeIndices[c]! * words, words);
  }
};

const finalizeSharedBlockAccumulators = (
  plan: CompressedBlockDag,
  reachCounts: Int32Array,
  acc: SharedBlockAccumulators,
  expandShares: boolean,
): SharedBlockAccumulators =>
  !expandShares && acc.uniqueChunks.length > 0 ? { ...acc, dagChunkNodes: buildDagChunkNodes(plan, reachCounts) } : acc;

const runCompressedSharedBitset = (plan: CompressedBlockDag, dag: BlockSccDag): SharedBlockAccumulators | undefined => {
  const sourceCount = plan.sortedSources.length;
  if (sourceCount === 0 || plan.costlyNodeIndices.length === 0) {
    return undefined;
  }
  const maxWords = Math.ceil(Math.min(sourceCount, SHARED_BITSET_CHUNK_SOURCES) / 32);
  const bits = new Uint32Array(plan.nodes.length * maxWords);
  const reachCounts = new Int32Array(plan.costlyNodeIndices.length);
  const { uniqueChunks, chunkIndexMap } = collectPlanUniqueUncertainChunks(plan);
  const expandShares =
    uniqueChunks.length > 0 && uniqueChunks.length * sourceCount <= MAX_EXPANDED_BLOCK_UNCERTAIN_PAIRS;
  const acc = createSharedBlockAccumulators(sourceCount, uniqueChunks, chunkIndexMap, expandShares);
  const ctx = { plan, dag, reachCounts };
  if (sourceCount <= SHARED_BITSET_CHUNK_SOURCES) {
    propagateCompressedBitsetChunk(plan, { start: 0, end: sourceCount, words: maxWords, bits });
    accumulateCostlyReachCounts(plan, bits, maxWords, reachCounts);
    distributeSharedSccChunk(ctx, { start: 0, words: maxWords, bits }, acc);
    return finalizeSharedBlockAccumulators(plan, reachCounts, acc, expandShares);
  }
  for (let start = 0; start < sourceCount; start += SHARED_BITSET_CHUNK_SOURCES) {
    const end = Math.min(sourceCount, start + SHARED_BITSET_CHUNK_SOURCES);
    const words = Math.ceil((end - start) / 32);
    propagateCompressedBitsetChunk(plan, { start, end, words, bits });
    accumulateCostlyReachCounts(plan, bits, words, reachCounts);
  }
  for (let start = 0; start < sourceCount; start += SHARED_BITSET_CHUNK_SOURCES) {
    const end = Math.min(sourceCount, start + SHARED_BITSET_CHUNK_SOURCES);
    const words = Math.ceil((end - start) / 32);
    propagateCompressedBitsetChunk(plan, { start, end, words, bits });
    distributeSharedSccChunk(ctx, { start, words, bits }, acc);
  }
  return finalizeSharedBlockAccumulators(plan, reachCounts, acc, expandShares);
};

const registerExpandedChunkShares = (
  survey: RawUsageSurvey,
  uniqueChunks: readonly DiagYieldChunk[],
  chunkSourceShares: Float64Array,
  sourceUsages: (SourceTransformUsage | undefined)[],
): void => {
  const stride = sourceUsages.length;
  for (let u = 0; u < uniqueChunks.length; u += 1) {
    const chunk = uniqueChunks[u]!;
    const offset = u * stride;
    for (let s = 0; s < stride; s += 1) {
      const mult = chunkSourceShares[offset + s]!;
      if (mult > 0) {
        registerUncertainChunkConsumer(survey, sourceUsages[s], chunk, mult);
      }
    }
  }
};

const registerSharedBlockUncertainty = (
  survey: RawUsageSurvey,
  plan: CompressedBlockDag,
  acc: SharedBlockAccumulators,
  sourceUsages: (SourceTransformUsage | undefined)[],
): void => {
  if (acc.chunkSourceShares) {
    registerExpandedChunkShares(survey, acc.uniqueChunks, acc.chunkSourceShares, sourceUsages);
    return;
  }
  if (!acc.dagChunkNodes || acc.dagChunkNodes.size === 0) {
    return;
  }
  survey.blockDagUncertainties.push({ plan, sourceUsages, chunkNodes: acc.dagChunkNodes });
  for (const usage of sourceUsages) {
    if (usage) {
      usage.hasDagUncertainty = true;
    }
  }
};

/** Splits each costly shared block SCC equally across the exact set of sources that can reach it by directed paths. */
const creditDirectedSharedBlockSccs = (
  survey: RawUsageSurvey,
  dag: BlockSccDag,
  costlySharedSccs: readonly number[],
): void => {
  const plan = compressActiveBlockDag(dag, costlySharedSccs);
  const acc = runCompressedSharedBitset(plan, dag);
  if (!acc) {
    return;
  }
  const singleDirectBySource = buildSingleDirectBlockOrigins(dag);
  const sourceUsages: (SourceTransformUsage | undefined)[] = new Array(plan.sortedSources.length);
  for (let i = 0; i < plan.sortedSources.length; i += 1) {
    const ops = acc.sourceOps[i]!;
    const entriesLower = acc.sourceEntriesLower[i]!;
    const entriesUpper = acc.sourceEntriesUpper[i]!;
    if (ops <= 0 && entriesUpper <= 0) {
      continue;
    }
    const sourceKey = plan.sortedSources[i]!;
    const targetScc = acc.heaviestRepScc[i]!;
    const singleOrigin = singleDirectBySource.get(sourceKey);
    const target: SourceOriginTarget = singleOrigin
      ? { sourceKey, origin: singleOrigin }
      : { sourceKey, originResolve: () => resolveSourceBlockOrigin(dag, sourceKey, targetScc, singleDirectBySource) };
    sourceUsages[i] = creditSourceUsageTarget(
      survey,
      target,
      { ops, entriesLower, entriesUpper, workLower: entriesLower, workUpper: entriesUpper },
      false,
    );
    recordSoloBlockUsage(survey, target, {
      ops: acc.soloOps[i]!,
      entriesLower: acc.soloEntriesLower[i]!,
      weight: acc.heaviestWeight[i]!,
    });
  }
  registerSharedBlockUncertainty(survey, plan, acc, sourceUsages);
};

const computeBlockCostMap = (survey: RawUsageSurvey, graph: DiagBlockGraph): Map<string, BlockSccCost> => {
  const costByBlock = new Map<string, BlockSccCost>();
  for (const id of [...graph.nextByBlock.keys()].sort(compareCodeUnits)) {
    const nextCount = graph.nextByBlock.get(id)!.length;
    let ops = nextCount;
    let entriesLower = nextCount * 2;
    let entriesUpper = nextCount * 2;
    const uncertainChunks = new Map<DiagYieldChunk, number>();
    for (const chunk of graph.yieldChunksByBlock.get(id) ?? []) {
      if (chunk.upperEntries > 0) {
        ops += 1;
        entriesLower += 1 + chunk.lowerEntries;
        entriesUpper += 1 + chunk.upperEntries;
        if (!chunk.isExact) {
          addChunkMult(uncertainChunks, chunk, 1);
        }
      }
    }
    costByBlock.set(id, {
      ops,
      entriesLower,
      entriesUpper,
      ...(uncertainChunks.size > 0 ? { uncertainChunks } : {}),
    });
    survey.totalOps += ops;
    survey.totalEntriesLower += entriesLower;
    survey.totalEntriesUpper += entriesUpper;
    survey.totalWorkLower += entriesLower;
    survey.totalWorkUpper += entriesUpper;
  }
  return costByBlock;
};

const creditPlacedBlocks = (
  survey: RawUsageSurvey,
  graph: DiagBlockGraph,
  placedBlocks: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>,
): void => {
  if (graph.nextByBlock.size === 0) {
    return;
  }
  const costByBlock = computeBlockCostMap(survey, graph);
  const dag = buildBlockSccDag(graph.nextByBlock, costByBlock, placedBlocks);
  const { states, singleOrigins } = propagateSccPlacers(dag);
  const costlySharedSccs: number[] = [];
  const sccsByBlockId = Array.from({ length: dag.count }, (_, idx) => idx).sort((a, b) =>
    compareCodeUnits(dag.minBlockId[a]!, dag.minBlockId[b]!),
  );
  for (const s of sccsByBlockId) {
    const ops = dag.ops[s]!;
    const entriesLower = dag.entriesLower[s]!;
    const entriesUpper = dag.entriesUpper[s]!;
    if (ops <= 0 && entriesUpper <= 0) {
      continue;
    }
    const state = states[s];
    if (state === 'shared') {
      costlySharedSccs.push(s);
    } else if (state !== undefined) {
      const origin = singleOrigins[s]!;
      const usage = creditSourceUsage(
        survey,
        origin,
        { ops, entriesLower, entriesUpper, workLower: entriesLower, workUpper: entriesUpper },
        false,
      );
      for (const [chunk, mult] of dag.uncertainChunks[s]!) {
        registerUncertainChunkConsumer(survey, usage, chunk, mult);
      }
      recordSoloBlockUsage(
        survey,
        { sourceKey: state, origin },
        { ops, entriesLower, weight: blockCostWeight(ops, entriesUpper) },
      );
    }
  }
  if (costlySharedSccs.length > 0) {
    creditDirectedSharedBlockSccs(survey, dag, costlySharedSccs);
  }
};

const stampBlockOpsForScc = (
  operations: MaterialOperation[],
  members: readonly string[],
  opIndicesByBlock: ReadonlyMap<string, readonly number[]>,
  provenance: OperationProvenance,
): void => {
  for (const blockId of members) {
    for (const opIdx of opIndicesByBlock.get(blockId) ?? []) {
      const existing = operations[opIdx]!;
      operations[opIdx] = {
        balance: existing.balance,
        ...(existing.groups ? { groups: existing.groups } : {}),
        ...provenance,
      };
    }
  }
};

interface BlockSharedProvenance {
  readonly dag: BlockSccDag;
  readonly singleDirectBySource: Map<string, MaterialOrigin>;
  readonly hasShared: boolean;
}

const parseBlockSharedScc = (groupKey: string, dagCount: number): number | undefined => {
  if (!groupKey.startsWith('b:')) {
    return undefined;
  }
  const scc = Number(groupKey.slice(2));
  return Number.isInteger(scc) && scc >= 0 && scc < dagCount ? scc : undefined;
};

const collectWeightedBlockSccs = (
  dag: BlockSccDag,
  weights: readonly SharedOperationWeight[],
): {
  readonly ops: number[];
  readonly nonZeros: number[];
  readonly heaviestOpByScc: Map<number, MaterialOperation>;
  readonly weightedSccs: number[];
} => {
  const ops = new Array<number>(dag.count).fill(0);
  const nonZeros = new Array<number>(dag.count).fill(0);
  const heaviestOpByScc = new Map<number, MaterialOperation>();
  const weightedSccs: number[] = [];
  for (const weight of weights) {
    const scc = parseBlockSharedScc(weight.groupKey, dag.count);
    if (scc === undefined) {
      continue;
    }
    if (ops[scc] === 0 && nonZeros[scc] === 0 && (weight.linearOps > 0 || weight.nonZeros > 0)) {
      weightedSccs.push(scc);
    }
    ops[scc]! += weight.linearOps;
    nonZeros[scc]! += weight.nonZeros;
    heaviestOpByScc.set(scc, weight.heaviestOp);
  }
  return { ops, nonZeros, heaviestOpByScc, weightedSccs };
};

const buildBlockSharedAttributions = (
  provenance: BlockSharedProvenance,
  plan: CompressedBlockDag,
  acc: SharedBlockAccumulators,
  baseOps: { readonly byScc: ReadonlyMap<number, MaterialOperation>; readonly fallback: MaterialOperation },
): SharedOperationAttribution[] => {
  const { dag, singleDirectBySource } = provenance;
  const result: SharedOperationAttribution[] = [];
  for (let i = 0; i < plan.sortedSources.length; i += 1) {
    const linearOps = acc.sourceOps[i]!;
    const nz = acc.sourceEntriesUpper[i]!;
    if (linearOps <= 0 && nz <= 0) {
      continue;
    }
    const owner = plan.sortedSources[i]!;
    const targetScc = acc.heaviestRepScc[i]!;
    const baseOp = baseOps.byScc.get(targetScc) ?? baseOps.fallback;
    result.push({
      owner,
      linearOps,
      nonZeros: nz,
      heaviestLinearOps: acc.heaviestShareOps[i]!,
      heaviestNonZeros: acc.heaviestShareEntries[i]!,
      resolveOrigin: () => {
        const resolved = resolveSourceBlockOrigin(dag, owner, targetScc, singleDirectBySource);
        return {
          balance: baseOp.balance,
          ...(baseOp.groups ? { groups: baseOp.groups } : {}),
          section: resolved.section === 'items' ? 'items' : 'recipes',
          id: resolved.id,
          path: resolved.path,
          owner,
        };
      },
    });
  }
  return result;
};

const createBlockSharedDistributor = (provenance: BlockSharedProvenance): SharedOperationDistributor => {
  const { dag } = provenance;
  return (weights: readonly SharedOperationWeight[]): SharedOperationAttribution[] => {
    const { ops, nonZeros, heaviestOpByScc, weightedSccs } = collectWeightedBlockSccs(dag, weights);
    if (weightedSccs.length === 0) {
      return [];
    }
    const weightedDag: BlockSccDag = {
      count: dag.count,
      sccs: dag.sccs,
      sccOf: dag.sccOf,
      minBlockId: dag.minBlockId,
      ops,
      entriesLower: nonZeros,
      entriesUpper: nonZeros,
      uncertainChunks: dag.uncertainChunks,
      directPlacers: dag.directPlacers,
      prevSccs: dag.prevSccs,
    };
    const plan = compressActiveBlockDag(weightedDag, weightedSccs);
    const acc = runCompressedSharedBitset(plan, weightedDag);
    if (!acc) {
      return [];
    }
    return buildBlockSharedAttributions(provenance, plan, acc, {
      byScc: heaviestOpByScc,
      fallback: weights[0]!.heaviestOp,
    });
  };
};

/**
 * Stamps single-placer block operations with exact provenance and tags shared block SCCs with lazy `sharedGroupKey`
 * references so solver-limit attribution resolves them via bitset propagation only when a limit is actually hit.
 */
const stampEmittedBlockOrigins = (
  context: WorldTransformContext,
  tracker: EmittedBlockTracker,
  placedBlocks: ReadonlyMap<string, ReadonlyMap<string, MaterialOrigin>>,
): BlockSharedProvenance => {
  const costByBlock = new Map<string, BlockSccCost>();
  for (const [id, indices] of tracker.opIndicesByBlock) {
    costByBlock.set(id, { ops: indices.length, entriesLower: 0, entriesUpper: 0 });
  }
  const dag = buildBlockSccDag(tracker.nextByBlock, costByBlock, placedBlocks);
  const { states, singleOrigins } = propagateSccPlacers(dag);
  let hasShared = false;
  for (let s = 0; s < dag.count; s += 1) {
    if (dag.ops[s]! <= 0) {
      continue;
    }
    const state = states[s];
    if (state === 'shared') {
      hasShared = true;
      stampBlockOpsForScc(context.operations, dag.sccs[s]!, tracker.opIndicesByBlock, {
        section: tracker.placeholderOrigin.section,
        id: tracker.placeholderOrigin.id,
        path: tracker.placeholderOrigin.path,
        sharedGroupKey: `b:${s}`,
        isWorldRecovery: true,
      });
    } else if (state !== undefined) {
      const origin = singleOrigins[s]!;
      stampBlockOpsForScc(context.operations, dag.sccs[s]!, tracker.opIndicesByBlock, {
        section: origin.section === 'items' ? 'items' : 'recipes',
        id: origin.id,
        path: origin.path,
        owner: state,
        isWorldRecovery: true,
      });
    }
  }
  return { dag, singleDirectBySource: buildSingleDirectBlockOrigins(dag), hasShared };
};

const collapseChargeSortKey = (charge: SharedCollapseCharge): string => {
  const sortedKeys = [...charge.owners.keys()].sort(compareCodeUnits);
  const firstOrigin = sortedKeys.length > 0 ? charge.owners.get(sortedKeys[0]!)! : undefined;
  const originTag = firstOrigin ? `${firstOrigin.section}:${firstOrigin.id}:${firstOrigin.path}` : '';
  return `${sortedKeys.join('\0')}\u0001${originTag}\u0001${charge.collapseWork}`;
};

const creditSharedCollapseCharges = (survey: RawUsageSurvey, charges: Iterable<SharedCollapseCharge>): void => {
  const ordered = [...charges]
    .map((charge) => ({ sortKey: collapseChargeSortKey(charge), charge }))
    .sort((a, b) => compareCodeUnits(a.sortKey, b.sortKey));
  for (const { charge } of ordered) {
    survey.totalWorkLower += charge.collapseWork;
    survey.totalWorkUpper += charge.collapseWork;
    creditSplitUsage(survey, charge.owners, exactUsageDelta(0, 0, charge.collapseWork));
  }
};

interface ActiveRawLimits {
  readonly ops: boolean;
  readonly entries: boolean;
  readonly work: boolean;
}

interface ActiveLimitEnvelope {
  readonly feasible: readonly ActiveRawLimits[];
  readonly definitelyActive: ActiveRawLimits;
  readonly hasUncertainLimits: boolean;
}

const enumerateFeasibleActiveLimits = (
  ops: boolean,
  entryStates: readonly boolean[],
  workStates: readonly boolean[],
  fallback: ActiveRawLimits,
): ActiveRawLimits[] => {
  const feasible: ActiveRawLimits[] = [];
  for (const entries of entryStates) {
    for (const work of workStates) {
      if (ops || entries || work) {
        feasible.push({ ops, entries, work });
      }
    }
  }
  return feasible.length > 0 ? feasible : [fallback];
};

const feasibleActiveLimits = (survey: RawUsageSurvey, fallback: RawBudgetKind | undefined): ActiveLimitEnvelope => {
  const ops = survey.totalOps > MAX_RAW_MATERIAL_OPERATIONS || fallback === 'ops';
  const entriesDef = survey.totalEntriesLower > MAX_RAW_MATERIAL_ENTRIES || fallback === 'entries';
  const entriesPoss = entriesDef || survey.totalEntriesUpper > MAX_RAW_MATERIAL_ENTRIES;
  const workDef = survey.totalWorkLower > MAX_RAW_MATERIAL_WORK || fallback === 'work';
  const workPoss = workDef || survey.totalWorkUpper > MAX_RAW_MATERIAL_WORK;
  const definitelyActive: ActiveRawLimits =
    ops || entriesDef || workDef
      ? { ops, entries: entriesDef, work: workDef }
      : { ops: false, entries: true, work: false };
  const entryStates = entriesDef === entriesPoss ? [entriesDef] : [false, true];
  const workStates = workDef === workPoss ? [workDef] : [false, true];
  return {
    feasible: enumerateFeasibleActiveLimits(ops, entryStates, workStates, definitelyActive),
    definitelyActive,
    hasUncertainLimits: entriesDef !== entriesPoss || workDef !== workPoss,
  };
};

const scoreForUsageNumbers = (
  ops: number,
  entries: number,
  work: number,
  active: ActiveRawLimits,
): readonly [primary: number, secondary: number] => {
  const opsRatio = ops / MAX_RAW_MATERIAL_OPERATIONS;
  const entriesRatio = entries / MAX_RAW_MATERIAL_ENTRIES;
  const workRatio = work / MAX_RAW_MATERIAL_WORK;
  let primary = 0;
  if (active.ops) {
    primary = Math.max(primary, opsRatio);
  }
  if (active.entries) {
    primary = Math.max(primary, entriesRatio);
  }
  if (active.work) {
    primary = Math.max(primary, workRatio);
  }
  return [primary, opsRatio + entriesRatio + workRatio];
};

const compareUsageScores = (
  aScore: readonly [number, number],
  aUsage: SourceTransformUsage,
  bScore: readonly [number, number],
  bUsage: SourceTransformUsage,
): number => {
  if (aScore[0] !== bScore[0]) {
    return aScore[0] - bScore[0];
  }
  if (aScore[1] !== bScore[1]) {
    return aScore[1] - bScore[1];
  }
  return compareOriginsDeterministic(resolveLazyMaterialOrigin(aUsage), resolveLazyMaterialOrigin(bUsage));
};

const accumulateChunkNodeShares = (
  bits: Uint32Array,
  words: number,
  nodesForChunk: readonly { readonly nodeIdx: number; readonly shareMult: number }[],
  shareByLocal: Float64Array,
): void => {
  for (const { nodeIdx, shareMult } of nodesForChunk) {
    const rowOffset = nodeIdx * words;
    for (let w = 0; w < words; w += 1) {
      let word = bits[rowOffset + w]!;
      while (word !== 0) {
        const lowest = word & -word;
        const localIdx = (w << 5) + (31 - Math.clz32(lowest));
        shareByLocal[localIdx]! += shareMult;
        word ^= lowest;
      }
    }
  }
};

interface ChunkResolutionCallbacks {
  readonly onUsageChanged: (usage: SourceTransformUsage) => void;
  readonly budget?: { remaining: number } | undefined;
}

const applyLocalChunkShareDeltas = (
  sourceUsages: readonly (SourceTransformUsage | undefined)[],
  slice: { readonly start: number; readonly shareByLocal: Float64Array },
  deltas: { readonly lowerDelta: number; readonly upperDelta: number },
  onUsageChanged: (usage: SourceTransformUsage) => void,
): number => {
  let totalMult = 0;
  for (let local = 0; local < slice.shareByLocal.length; local += 1) {
    const mult = slice.shareByLocal[local]!;
    const usage = sourceUsages[slice.start + local];
    if (mult <= 0 || !usage) {
      continue;
    }
    usage.entriesLower += deltas.lowerDelta * mult;
    usage.entriesUpper += deltas.upperDelta * mult;
    usage.workLower += deltas.lowerDelta * mult;
    usage.workUpper += deltas.upperDelta * mult;
    totalMult += mult;
    onUsageChanged(usage);
  }
  return totalMult;
};

const propagateDagChunkDelta = (
  dagUnc: BlockDagUncertainty,
  nodesForChunk: readonly { readonly nodeIdx: number; readonly shareMult: number }[],
  deltas: { readonly lowerDelta: number; readonly upperDelta: number },
  callbacks: ChunkResolutionCallbacks,
): number => {
  const { plan, sourceUsages } = dagUnc;
  const sourceCount = plan.sortedSources.length;
  if (callbacks.budget) {
    callbacks.budget.remaining -= plan.nodes.length * Math.ceil(sourceCount / 32);
  }
  const maxWords = Math.ceil(Math.min(sourceCount, SHARED_BITSET_CHUNK_SOURCES) / 32);
  const bits = new Uint32Array(plan.nodes.length * maxWords);
  let totalMult = 0;
  for (let start = 0; start < sourceCount; start += SHARED_BITSET_CHUNK_SOURCES) {
    const end = Math.min(sourceCount, start + SHARED_BITSET_CHUNK_SOURCES);
    const words = Math.ceil((end - start) / 32);
    propagateCompressedBitsetChunk(plan, { start, end, words, bits });
    const shareByLocal = new Float64Array(end - start);
    accumulateChunkNodeShares(bits, words, nodesForChunk, shareByLocal);
    totalMult += applyLocalChunkShareDeltas(sourceUsages, { start, shareByLocal }, deltas, callbacks.onUsageChanged);
  }
  return totalMult;
};

const propagateTripleBoundDelta = (
  survey: RawUsageSurvey,
  triple: DiagEntityTriple,
  deltas: { readonly lowerDelta: number; readonly upperDelta: number },
  callbacks: ChunkResolutionCallbacks,
): void => {
  if (deltas.lowerDelta === 0 && deltas.upperDelta === 0) {
    return;
  }
  const consumers = survey.uncertainTripleConsumers.get(triple);
  if (!consumers) {
    return;
  }
  if (callbacks.budget) {
    callbacks.budget.remaining -= consumers.size;
  }
  let totalMult = 0;
  for (const [usage, mult] of consumers) {
    usage.entriesLower += deltas.lowerDelta * mult;
    usage.entriesUpper += deltas.upperDelta * mult;
    usage.workLower += deltas.lowerDelta * mult;
    usage.workUpper += deltas.upperDelta * mult;
    totalMult += mult;
    callbacks.onUsageChanged(usage);
  }
  survey.totalEntriesLower += deltas.lowerDelta * totalMult;
  survey.totalEntriesUpper += deltas.upperDelta * totalMult;
  survey.totalWorkLower += deltas.lowerDelta * totalMult;
  survey.totalWorkUpper += deltas.upperDelta * totalMult;
};

const tightenDependentTriplesForChunk = (
  survey: RawUsageSurvey,
  chunk: DiagYieldChunk,
  callbacks: ChunkResolutionCallbacks,
): void => {
  const dependentTriples = survey.chunkToTriples.get(chunk);
  if (!dependentTriples) {
    return;
  }
  survey.chunkToTriples.delete(chunk);
  for (const triple of dependentTriples) {
    if (triple.isExact) {
      continue;
    }
    const { lower, upper } = recomputeTripleBounds(triple);
    const lowerDelta = lower - triple.lowerEntries;
    const upperDelta = upper - triple.upperEntries;
    triple.lowerEntries = lower;
    triple.upperEntries = upper;
    if (lower >= upper) {
      triple.isExact = true;
    }
    propagateTripleBoundDelta(survey, triple, { lowerDelta, upperDelta }, callbacks);
  }
};

const applyExactChunkResolution = (
  survey: RawUsageSurvey,
  chunk: DiagYieldChunk,
  exact: number,
  callbacks: ChunkResolutionCallbacks,
): void => {
  const lowerDelta = exact - chunk.lowerEntries;
  const upperDelta = exact - chunk.upperEntries;
  chunk.distinctEntries = exact;
  chunk.lowerEntries = exact;
  chunk.upperEntries = exact;
  chunk.isExact = true;
  if (lowerDelta !== 0 || upperDelta !== 0) {
    let totalMult = 0;
    for (const [usage, mult] of survey.uncertainChunkConsumers.get(chunk) ?? []) {
      usage.entriesLower += lowerDelta * mult;
      usage.entriesUpper += upperDelta * mult;
      usage.workLower += lowerDelta * mult;
      usage.workUpper += upperDelta * mult;
      totalMult += mult;
      callbacks.onUsageChanged(usage);
    }
    for (const dagUnc of survey.blockDagUncertainties) {
      const nodes = dagUnc.chunkNodes.get(chunk);
      if (!nodes) {
        continue;
      }
      dagUnc.chunkNodes.delete(chunk);
      totalMult += propagateDagChunkDelta(dagUnc, nodes, { lowerDelta, upperDelta }, callbacks);
    }
    survey.totalEntriesLower += lowerDelta * totalMult;
    survey.totalEntriesUpper += upperDelta * totalMult;
    survey.totalWorkLower += lowerDelta * totalMult;
    survey.totalWorkUpper += upperDelta * totalMult;
  }
  tightenDependentTriplesForChunk(survey, chunk, callbacks);
};

const applyExactTripleResolution = (
  survey: RawUsageSurvey,
  triple: DiagEntityTriple,
  exact: number,
  onUsageChanged: (usage: SourceTransformUsage) => void,
): void => {
  const lowerDelta = exact - triple.lowerEntries;
  const upperDelta = exact - triple.upperEntries;
  triple.lowerEntries = exact;
  triple.upperEntries = exact;
  triple.isExact = true;
  propagateTripleBoundDelta(survey, triple, { lowerDelta, upperDelta }, { onUsageChanged });
};

const refineCompSigChunk = (
  survey: RawUsageSurvey,
  chunk: DiagYieldChunk,
  ctx: TripleRefineContext,
): number | undefined => {
  if (survey.partition && ctx.stampCursor && chunk.components && !chunk.customMaps) {
    const refs = chunkCompRefs(chunk);
    if (partitionHasAllRefs(survey.partition, refs)) {
      const work = Math.max(
        1,
        refs.reduce(
          (sum, ref) => sum + survey.partition!.compToClasses[survey.partition!.compIndex.get(ref)!]!.length,
          0,
        ) + (chunk.baseFittedKeys?.length ?? 0),
      );
      if (work > ctx.budget.remaining) {
        return undefined;
      }
      ctx.budget.remaining -= work;
      return resolveChunkExactWithPartition(
        survey.partition,
        chunk,
        ctx.stampCursor.stamp,
        nextPartitionStamp(ctx.stampCursor, 1),
      );
    }
  }
  const compUnion = getOrBuildBoundedCompUnion(
    survey.fittedIndex,
    { key: String(chunkCompSigId(survey, chunk)), layers: [chunk] },
    ctx.cache,
    ctx.budget,
  );
  if (!compUnion) {
    return undefined;
  }
  const baseCost = Math.max(1, chunk.baseKeys!.size);
  if (baseCost > ctx.budget.remaining) {
    return undefined;
  }
  ctx.budget.remaining -= baseCost;
  return chunk.baseKeys!.size + compUnion.size - countSetOverlap(chunk.baseKeys!, compUnion);
};

interface UsageHeapEntry {
  readonly usage: SourceTransformUsage;
  readonly version: number;
  readonly score: readonly [number, number];
}

const heapEntryBeats = (a: UsageHeapEntry, b: UsageHeapEntry): boolean =>
  compareUsageScores(a.score, a.usage, b.score, b.usage) > 0;

const heapPush = (heap: UsageHeapEntry[], entry: UsageHeapEntry): void => {
  heap.push(entry);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >>> 1;
    if (!heapEntryBeats(heap[i]!, heap[parent]!)) {
      break;
    }
    const tmp = heap[parent]!;
    heap[parent] = heap[i]!;
    heap[i] = tmp;
    i = parent;
  }
};

const heapPop = (heap: UsageHeapEntry[]): UsageHeapEntry | undefined => {
  if (heap.length === 0) {
    return undefined;
  }
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length === 0) {
    return top;
  }
  heap[0] = last;
  let i = 0;
  for (;;) {
    const left = (i << 1) + 1;
    if (left >= heap.length) {
      break;
    }
    const right = left + 1;
    const bestChild = right < heap.length && heapEntryBeats(heap[right]!, heap[left]!) ? right : left;
    if (!heapEntryBeats(heap[bestChild]!, heap[i]!)) {
      break;
    }
    const tmp = heap[i]!;
    heap[i] = heap[bestChild]!;
    heap[bestChild] = tmp;
    i = bestChild;
  }
  return top;
};

const isUsageUncertain = (usage: SourceTransformUsage): boolean =>
  usage.entriesLower < usage.entriesUpper || usage.workLower < usage.workUpper;

interface LiveHeapPopResult {
  readonly entry?: UsageHeapEntry | undefined;
  readonly exhausted: boolean;
}

const popLiveHeapEntry = (
  heap: UsageHeapEntry[],
  requireUncertain: boolean,
  budget: { remaining: number },
): LiveHeapPopResult => {
  while (heap.length > 0) {
    if (budget.remaining <= 0) {
      return { exhausted: true };
    }
    budget.remaining -= 1;
    const entry = heapPop(heap)!;
    if (entry.version !== entry.usage.version) {
      continue;
    }
    if (requireUncertain && !isUsageUncertain(entry.usage)) {
      continue;
    }
    return { entry, exhausted: false };
  }
  return { exhausted: false };
};

const peekTopTwoLive = (
  heap: UsageHeapEntry[],
  budget: { remaining: number },
): {
  readonly top?: UsageHeapEntry | undefined;
  readonly second?: UsageHeapEntry | undefined;
  readonly exhausted: boolean;
} => {
  const first = popLiveHeapEntry(heap, false, budget);
  if (!first.entry) {
    return { exhausted: first.exhausted };
  }
  const second = popLiveHeapEntry(heap, false, budget);
  heapPush(heap, first.entry);
  if (second.entry) {
    heapPush(heap, second.entry);
  }
  return { top: first.entry, second: second.entry, exhausted: second.exhausted };
};

const peekUncertainChallenger = (
  heap: UsageHeapEntry[],
  excluded: SourceTransformUsage,
  budget: { remaining: number },
): LiveHeapPopResult => {
  const first = popLiveHeapEntry(heap, true, budget);
  if (!first.entry) {
    return { exhausted: first.exhausted };
  }
  if (first.entry.usage !== excluded) {
    heapPush(heap, first.entry);
    return { entry: first.entry, exhausted: false };
  }
  const second = popLiveHeapEntry(heap, true, budget);
  heapPush(heap, first.entry);
  if (second.entry) {
    heapPush(heap, second.entry);
  }
  return { entry: second.entry, exhausted: second.exhausted };
};

const activeLimitsMask = (active: ActiveRawLimits): number =>
  (active.ops ? 1 : 0) | (active.entries ? 2 : 0) | (active.work ? 4 : 0);

interface MaskHeapPair {
  readonly active: ActiveRawLimits;
  readonly upper: UsageHeapEntry[];
  readonly uncertainUpper: UsageHeapEntry[];
}

interface WinnerRefinementState {
  readonly survey: RawUsageSurvey;
  readonly cache: BoundedCompUnionCache;
  readonly stampCursor?: PartitionStampCursor | undefined;
  readonly heaps: Map<number, MaskHeapPair>;
  readonly budget: { remaining: number };
  surveyRefs?: UncertainSourceRef[] | undefined;
  surveyCursor: number;
}

const getOrCreateMaskHeaps = (state: WinnerRefinementState, active: ActiveRawLimits): MaskHeapPair => {
  const mask = activeLimitsMask(active);
  let pair = state.heaps.get(mask);
  if (!pair) {
    state.budget.remaining -= state.survey.bySource.size;
    const upper: UsageHeapEntry[] = [];
    const uncertainUpper: UsageHeapEntry[] = [];
    for (const usage of state.survey.bySource.values()) {
      const score = scoreForUsageNumbers(usage.ops, usage.entriesUpper, usage.workUpper, active);
      const entry: UsageHeapEntry = { usage, version: usage.version, score };
      heapPush(upper, entry);
      if (isUsageUncertain(usage)) {
        heapPush(uncertainUpper, entry);
      }
    }
    pair = { active, upper, uncertainUpper };
    state.heaps.set(mask, pair);
  }
  return pair;
};

const notifyUsageUpdated = (state: WinnerRefinementState, usage: SourceTransformUsage): void => {
  usage.version += 1;
  state.budget.remaining -= state.heaps.size;
  const uncertain = isUsageUncertain(usage);
  for (const pair of state.heaps.values()) {
    const score = scoreForUsageNumbers(usage.ops, usage.entriesUpper, usage.workUpper, pair.active);
    const entry: UsageHeapEntry = { usage, version: usage.version, score };
    heapPush(pair.upper, entry);
    if (uncertain) {
      heapPush(pair.uncertainUpper, entry);
    }
  }
};

const uncertainRefSpread = (ref: UncertainSourceRef): number => {
  const target = ref.kind === 'chunk' ? ref.chunk : ref.entityTriple;
  if (!target || target.isExact) {
    return 0;
  }
  return (target.upperEntries - target.lowerEntries) * ref.shareMultiplier;
};

const compareUncertainRefs = (a: UncertainSourceRef, b: UncertainSourceRef): number => {
  const spreadDiff = uncertainRefSpread(b) - uncertainRefSpread(a);
  if (spreadDiff !== 0) {
    return spreadDiff;
  }
  if (a.kind !== b.kind) {
    return a.kind === 'chunk' ? -1 : 1;
  }
  if (a.kind === 'entityTriple' && b.kind === 'entityTriple') {
    const aPrimary = a.entityTriple!.primaryBatchKey ?? '';
    const bPrimary = b.entityTriple!.primaryBatchKey ?? '';
    const primaryDiff = compareCodeUnits(aPrimary, bPrimary);
    if (primaryDiff !== 0) {
      return primaryDiff;
    }
  }
  return a.sortId - b.sortId;
};

const ensureUsageSortedRefs = (usage: SourceTransformUsage, budget: { remaining: number }): UncertainSourceRef[] => {
  if (!usage.sortedRefs) {
    const refs: UncertainSourceRef[] = [];
    for (const [chunk, mult] of usage.uncertainChunkMults) {
      if (!chunk.isExact) {
        refs.push({ kind: 'chunk', chunk, shareMultiplier: mult, sortId: chunk.chunkId });
      }
    }
    for (const [triple, mult] of usage.uncertainTripleMults) {
      if (!triple.isExact) {
        refs.push({ kind: 'entityTriple', entityTriple: triple, shareMultiplier: mult, sortId: triple.tripleId });
      }
    }
    refs.sort(compareUncertainRefs);
    budget.remaining -= refs.length;
    usage.sortedRefs = refs;
  }
  return usage.sortedRefs;
};

const nextUsageUnresolvedRef = (
  usage: SourceTransformUsage,
  budget: { remaining: number },
): UncertainSourceRef | undefined => {
  const refs = ensureUsageSortedRefs(usage, budget);
  while (usage.refCursor < refs.length && budget.remaining > 0) {
    const ref = refs[usage.refCursor]!;
    if (uncertainRefSpread(ref) > 0) {
      return ref;
    }
    usage.refCursor += 1;
    budget.remaining -= 1;
  }
  return undefined;
};

const collectSurveyUncertainChunkTotals = (survey: RawUsageSurvey): Map<DiagYieldChunk, number> => {
  const chunkTotalMult = new Map<DiagYieldChunk, number>();
  for (const [chunk, consumers] of survey.uncertainChunkConsumers) {
    if (chunk.isExact) {
      continue;
    }
    let total = 0;
    for (const mult of consumers.values()) {
      total += mult;
    }
    addChunkMult(chunkTotalMult, chunk, total);
  }
  for (const dagUnc of survey.blockDagUncertainties) {
    for (const [chunk, nodes] of dagUnc.chunkNodes) {
      if (chunk.isExact) {
        continue;
      }
      let total = 0;
      for (const { shareMult } of nodes) {
        total += shareMult;
      }
      addChunkMult(chunkTotalMult, chunk, total);
    }
  }
  return chunkTotalMult;
};

const appendSurveyUncertainTripleRefs = (survey: RawUsageSurvey, refs: UncertainSourceRef[]): void => {
  for (const [triple, consumers] of survey.uncertainTripleConsumers) {
    if (triple.isExact) {
      continue;
    }
    let total = 0;
    for (const mult of consumers.values()) {
      total += mult;
    }
    refs.push({ kind: 'entityTriple', entityTriple: triple, shareMultiplier: total, sortId: triple.tripleId });
  }
};

const ensureSurveySortedRefs = (state: WinnerRefinementState): UncertainSourceRef[] => {
  if (!state.surveyRefs) {
    const refs: UncertainSourceRef[] = [];
    for (const [chunk, mult] of collectSurveyUncertainChunkTotals(state.survey)) {
      refs.push({ kind: 'chunk', chunk, shareMultiplier: mult, sortId: chunk.chunkId });
    }
    appendSurveyUncertainTripleRefs(state.survey, refs);
    refs.sort(compareUncertainRefs);
    state.budget.remaining -= refs.length;
    state.surveyRefs = refs;
  }
  return state.surveyRefs;
};

const nextSurveyUnresolvedRef = (state: WinnerRefinementState): UncertainSourceRef | undefined => {
  const refs = ensureSurveySortedRefs(state);
  while (state.surveyCursor < refs.length && state.budget.remaining > 0) {
    const ref = refs[state.surveyCursor]!;
    if (uncertainRefSpread(ref) > 0) {
      return ref;
    }
    state.surveyCursor += 1;
    state.budget.remaining -= 1;
  }
  return undefined;
};

const refineExactChunkTarget = (
  state: WinnerRefinementState,
  chunk: DiagYieldChunk,
  refineCtx: TripleRefineContext,
): boolean => {
  if (chunk.isExact) {
    return true;
  }
  let exact: number | undefined;
  if (chunk.compSigKey !== undefined && chunk.components) {
    exact = refineCompSigChunk(state.survey, chunk, refineCtx);
  } else if (chunk.refineWork <= state.budget.remaining) {
    state.budget.remaining -= chunk.refineWork;
    exact = computeCustomUnionSize(
      state.survey.fittedIndex,
      chunk.baseKeys!,
      chunk.components?.map(({ ref: compRef }) => compRef),
      chunk.customMaps?.map(({ map }) => map),
    );
  }
  if (exact === undefined) {
    return false;
  }
  applyExactChunkResolution(state.survey, chunk, exact, {
    onUsageChanged: refineCtx.onUsageChanged!,
    budget: state.budget,
  });
  return true;
};

const refineSingleUncertainRef = (state: WinnerRefinementState, ref: UncertainSourceRef): boolean => {
  const onUsageChanged = (usage: SourceTransformUsage): void => notifyUsageUpdated(state, usage);
  const refineCtx: TripleRefineContext = {
    cache: state.cache,
    budget: state.budget,
    stampCursor: state.stampCursor,
    onUsageChanged,
  };
  if (ref.kind !== 'entityTriple') {
    return refineExactChunkTarget(state, ref.chunk!, refineCtx);
  }
  const triple = ref.entityTriple!;
  if (triple.isExact) {
    return true;
  }
  const exact = computeTripleExactSizeBudgeted(state.survey, triple, refineCtx);
  if (exact === undefined) {
    return false;
  }
  applyExactTripleResolution(state.survey, triple, exact, onUsageChanged);
  return true;
};

const pickHighestUpperSource = (survey: RawUsageSurvey, active: ActiveRawLimits): SourceTransformUsage | undefined => {
  let best: SourceTransformUsage | undefined;
  let bestScore: readonly [number, number] = [-1, -1];
  for (const usage of survey.bySource.values()) {
    const score = scoreForUsageNumbers(usage.ops, usage.entriesUpper, usage.workUpper, active);
    if (!best || compareUsageScores(score, usage, bestScore, best) > 0) {
      best = usage;
      bestScore = score;
    }
  }
  return best;
};

const pickHighestLowerSource = (
  survey: RawUsageSurvey,
  active: ActiveRawLimits,
): { readonly usage?: SourceTransformUsage | undefined; readonly score: readonly [number, number] } => {
  let best: SourceTransformUsage | undefined;
  let bestScore: readonly [number, number] = [-1, -1];
  for (const usage of survey.bySource.values()) {
    const score = scoreForUsageNumbers(usage.ops, usage.entriesLower, usage.workLower, active);
    if (!best || compareUsageScores(score, usage, bestScore, best) > 0) {
      best = usage;
      bestScore = score;
    }
  }
  return { usage: best, score: bestScore };
};

const provenWinnerAcrossFeasible = (
  state: WinnerRefinementState,
  feasible: readonly ActiveRawLimits[],
): SourceTransformUsage | undefined => {
  if (state.survey.bySource.size <= 1) {
    return state.survey.bySource.values().next().value;
  }
  if (state.budget.remaining <= 0) {
    return undefined;
  }
  const primaryPair = getOrCreateMaskHeaps(state, feasible[0]!);
  const firstTwo = peekTopTwoLive(primaryPair.upper, state.budget);
  if (firstTwo.exhausted || !firstTwo.top) {
    return undefined;
  }
  const candidate = firstTwo.top.usage;
  for (const active of feasible) {
    const pair = getOrCreateMaskHeaps(state, active);
    const { top, second, exhausted } = peekTopTwoLive(pair.upper, state.budget);
    const opponent = top?.usage === candidate ? second : top;
    if (exhausted || !opponent) {
      return undefined;
    }
    const candLower = scoreForUsageNumbers(candidate.ops, candidate.entriesLower, candidate.workLower, active);
    if (compareUsageScores(candLower, candidate, opponent.score, opponent.usage) <= 0) {
      return undefined;
    }
  }
  return candidate;
};

const nextRefForUsageOrDag = (
  state: WinnerRefinementState,
  usage: SourceTransformUsage,
): UncertainSourceRef | undefined => {
  const direct = nextUsageUnresolvedRef(usage, state.budget);
  if (direct) {
    return direct;
  }
  return usage.hasDagUncertainty ? nextSurveyUnresolvedRef(state) : undefined;
};

const nextRefToRefine = (
  state: WinnerRefinementState,
  envelope: ActiveLimitEnvelope,
): UncertainSourceRef | undefined => {
  if (envelope.hasUncertainLimits) {
    return nextSurveyUnresolvedRef(state);
  }
  const active = envelope.feasible[0]!;
  const pair = getOrCreateMaskHeaps(state, active);
  const { top, exhausted } = peekTopTwoLive(pair.upper, state.budget);
  if (exhausted || !top) {
    return undefined;
  }
  const topRef = nextRefForUsageOrDag(state, top.usage);
  if (topRef) {
    return topRef;
  }
  const chalRes = peekUncertainChallenger(pair.uncertainUpper, top.usage, state.budget);
  if (chalRes.exhausted || !chalRes.entry) {
    return undefined;
  }
  const topLower = scoreForUsageNumbers(top.usage.ops, top.usage.entriesLower, top.usage.workLower, active);
  if (compareUsageScores(topLower, top.usage, chalRes.entry.score, chalRes.entry.usage) > 0) {
    return undefined;
  }
  return nextRefForUsageOrDag(state, chalRes.entry.usage);
};

const settleFallbackWinner = (
  state: WinnerRefinementState,
  settled: ActiveLimitEnvelope,
): SourceTransformUsage | undefined => {
  const bestUpper = pickHighestUpperSource(state.survey, settled.definitelyActive);
  const bestLower = pickHighestLowerSource(state.survey, settled.definitelyActive);
  if (!(bestUpper && bestLower.usage)) {
    return bestUpper;
  }
  // Never let an unproven loose upper bound override a source proven to exceed the active limit on its own.
  if (bestLower.score[0] > 1 && bestLower.usage !== bestUpper) {
    const upperAsLower = scoreForUsageNumbers(
      bestUpper.ops,
      bestUpper.entriesLower,
      bestUpper.workLower,
      settled.definitelyActive,
    );
    if (upperAsLower[0] <= 1) {
      return bestLower.usage;
    }
  }
  return bestUpper;
};

/**
 * Deterministically refines uncertain aggregate-limit and candidate bounds using lazy priority queues and advancing
 * cursors so an unrefined upper bound neither activates a non-exceeded limit nor discards a lower-cost source.
 */
const selectRawLimitWinner = (
  survey: RawUsageSurvey,
  fallbackKind: RawBudgetKind | undefined,
): { readonly best: SourceTransformUsage | undefined; readonly active: ActiveRawLimits } => {
  const state: WinnerRefinementState = {
    survey,
    cache: createBoundedCompUnionCache(),
    stampCursor: survey.partition ? createPartitionStampCursor(survey.partition) : undefined,
    heaps: new Map(),
    budget: { remaining: MAX_RAW_MATERIAL_WORK * 2 },
    surveyCursor: 0,
  };
  for (;;) {
    const envelope = feasibleActiveLimits(survey, fallbackKind);
    if (survey.bySource.size === 0) {
      return { best: undefined, active: envelope.definitelyActive };
    }
    const proven = provenWinnerAcrossFeasible(state, envelope.feasible);
    if (proven) {
      return { best: proven, active: envelope.definitelyActive };
    }
    if (state.budget.remaining <= 0) {
      const settled = feasibleActiveLimits(survey, fallbackKind);
      return { best: settleFallbackWinner(state, settled), active: settled.definitelyActive };
    }
    const next = nextRefToRefine(state, envelope);
    if (!(next && refineSingleUncertainRef(state, next))) {
      const settled = feasibleActiveLimits(survey, fallbackKind);
      return { best: settleFallbackWinner(state, settled), active: settled.definitelyActive };
    }
  }
};

const collectYieldChunkDependencies = (
  fittedIndex: FittedItemIndex,
  chunk: DiagYieldChunk,
  seenCompRefs: Set<FittedCompRef>,
  recordItem: (itemId: string) => void,
): void => {
  for (const itemId of chunk.baseKeys ?? []) {
    recordItem(itemId);
  }
  for (const { ref } of chunk.components ?? []) {
    if (seenCompRefs.has(ref)) {
      continue;
    }
    seenCompRefs.add(ref);
    for (const childId of componentMapFor(fittedIndex, ref).keys()) {
      recordItem(childId);
    }
  }
  for (const { map } of chunk.customMaps ?? []) {
    for (const childId of map.keys()) {
      recordItem(childId);
    }
  }
};

const collectBlockGraphYieldDependencies = (
  registry: Registry,
  fittedIndex: FittedItemIndex,
  blockGraph: DiagBlockGraph,
  state: { readonly addOwner: (section: ContentSection, id: string) => void; readonly usedModels: Set<string> },
): boolean => {
  const seenItems = new Set<string>();
  const seenCompRefs = new Set<FittedCompRef>();
  const seenChunks = new Set<DiagYieldChunk>();
  const recordItem = (itemId: string): void => {
    if (seenItems.has(itemId)) {
      return;
    }
    seenItems.add(itemId);
    state.addOwner('items', itemId);
    const item = registry.items.get(itemId);
    if (item?.model !== undefined) {
      state.usedModels.add(item.model);
    }
    if (item?.consumableSlot?.comesWith !== undefined) {
      recordItem(item.consumableSlot.comesWith);
    }
  };
  for (const chunks of blockGraph.yieldChunksByBlock.values()) {
    for (const chunk of chunks) {
      if (seenChunks.has(chunk)) {
        continue;
      }
      seenChunks.add(chunk);
      if (chunk.selfOversized) {
        return false;
      }
      collectYieldChunkDependencies(fittedIndex, chunk, seenCompRefs, recordItem);
    }
  }
  return true;
};

const fallsToTargetsGraph = (
  fallsTo: { readonly block: string } | { readonly yields: readonly unknown[] } | undefined,
  blockGraph: DiagBlockGraph,
): boolean => Boolean(fallsTo && 'block' in fallsTo && blockGraph.nextByBlock.has(fallsTo.block));

const collectBlockAndMaterialDefSources = (
  registry: Registry,
  blockGraph: DiagBlockGraph,
  addOwner: (section: ContentSection, id: string) => void,
): void => {
  const usedMaterials = new Set<string>();
  for (const block of registry.blocks) {
    if (block.id === AIR.id) {
      continue;
    }
    if (blockGraph.nextByBlock.has(block.id) || fallsToTargetsGraph(block.fallsTo, blockGraph)) {
      addOwner('blocks', block.id);
      usedMaterials.add(block.material);
    }
  }
  for (const [materialId, material] of registry.blockMaterials) {
    const burnsIntoGraph = Boolean(material.flammability && blockGraph.nextByBlock.has(material.flammability.burnsTo));
    if (usedMaterials.has(materialId) || fallsToTargetsGraph(material.fallsTo, blockGraph) || burnsIntoGraph) {
      addOwner('blockMaterials', materialId);
    }
  }
};

const collectModelDefSources = (
  registry: Registry,
  fittedIndex: FittedItemIndex,
  addOwner: (section: ContentSection, id: string) => void,
  usedModels: ReadonlySet<string>,
): void => {
  for (const modelId of usedModels) {
    addOwner('models', modelId);
    for (const attachment of registry.models.get(modelId)?.gun?.attachments ?? []) {
      const attachItem = fittedIndex.attachmentItems.get(attachment.id);
      if (attachItem !== undefined) {
        addOwner('items', attachItem);
      }
    }
  }
};

/**
 * Collects only sources whose definitions actually participate in `blockGraph`, `rubbleBlockIds` targeting it,
 * or yielded items and their fitted descendants/models. Block recovery never consults tool qualities, so unrelated
 * tools do not disable solo-offender batching. Returns `undefined` if any block yield chunk was self-oversized.
 */
const collectBlockGraphDefSources = (
  registry: Registry,
  fittedIndex: FittedItemIndex,
  blockGraph: DiagBlockGraph,
): Set<string> | undefined => {
  const sources = new Set<string>();
  const addOwner = (section: ContentSection, id: string): void => {
    const owner = registry.contentOrigins.get(`${section}:${id}`)?.source;
    if (owner !== undefined) {
      sources.add(owner);
    }
  };
  const usedModels = new Set<string>();
  collectBlockAndMaterialDefSources(registry, blockGraph, addOwner);
  if (!collectBlockGraphYieldDependencies(registry, fittedIndex, blockGraph, { addOwner, usedModels })) {
    return undefined;
  }
  collectModelDefSources(registry, fittedIndex, addOwner, usedModels);
  return sources;
};

const soloBlockOffenderOrigins = (
  survey: RawUsageSurvey,
  blockGraph: DiagBlockGraph,
  best: SourceTransformUsage,
  active: ActiveRawLimits,
): MaterialOrigin[] | undefined => {
  const offenders: { readonly sourceKey: string; readonly solo: SoloBlockUsage }[] = [];
  for (const [sourceKey, solo] of survey.soloBlockUsage) {
    const exceedsSolo =
      (active.ops && solo.ops > MAX_RAW_MATERIAL_OPERATIONS) ||
      (active.entries && solo.entriesLower > MAX_RAW_MATERIAL_ENTRIES) ||
      (active.work && solo.entriesLower > MAX_RAW_MATERIAL_WORK);
    if (exceedsSolo) {
      offenders.push({ sourceKey, solo });
    }
  }
  if (offenders.length <= 1) {
    return undefined;
  }
  const defSources = collectBlockGraphDefSources(survey.registry, survey.fittedIndex, blockGraph);
  if (!defSources) {
    return undefined;
  }
  const safeOffenders = offenders.filter(({ sourceKey }) => !defSources.has(sourceKey));
  if (safeOffenders.length <= 1 || !safeOffenders.some(({ sourceKey }) => sourceKey === best.sourceKey)) {
    return undefined;
  }
  return safeOffenders
    .sort((a, b) => compareCodeUnits(a.sourceKey, b.sourceKey))
    .map(({ solo }) => resolveLazyMaterialOrigin(solo));
};

interface RawLimitBlameContext {
  readonly toolLevels: ReadonlyMap<string, number>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly limitKind?: RawBudgetKind | undefined;
  readonly fallbackLimitOrigin?: MaterialOrigin | undefined;
}

const addYieldRowsToSet = (
  target: Set<string>,
  rows: readonly YieldRow[] | undefined,
  seenArrays: Set<readonly YieldRow[]>,
): void => {
  if (!rows || seenArrays.has(rows)) {
    return;
  }
  seenArrays.add(rows);
  for (const row of rows) {
    if (row.count > 0) {
      target.add(row.item);
    }
  }
};

interface ReachableItemCollector {
  readonly itemIds: Set<string>;
  readonly seenArrays: Set<readonly YieldRow[]>;
  readonly seenDisassemblies: Set<RecoveryWork>;
  readonly seenBlueprints: Set<string>;
}

const addDisassemblyItemsToCollector = (
  survey: RawUsageSurvey,
  work: RecoveryWork | undefined,
  collector: ReachableItemCollector,
): void => {
  if (!work || collector.seenDisassemblies.has(work)) {
    return;
  }
  collector.seenDisassemblies.add(work);
  for (const row of maxRecoveryOutputs(survey.registry, work, survey.toolLevels)) {
    if (row.count > 0) {
      collector.itemIds.add(row.item);
    }
  }
};

const addEntityYieldItemsToSet = (
  survey: RawUsageSurvey,
  entityId: string,
  collector: ReachableItemCollector,
): void => {
  const furniture = survey.registry.furniture.get(entityId);
  const blueprint = housingBlueprint(survey.registry, entityId);
  if (blueprint && !collector.seenBlueprints.has(blueprint.id)) {
    collector.seenBlueprints.add(blueprint.id);
    const summary = diagHousingSummary(survey, blueprint);
    addYieldRowsToSet(collector.itemIds, summary.fixed, collector.seenArrays);
    for (const group of summary.failureGroups) {
      if (group.initial !== undefined) {
        collector.itemIds.add(group.initial);
      }
      if (group.failed !== undefined) {
        collector.itemIds.add(group.failed);
      }
    }
  }
  const shardRow = windowShardRow(furniture);
  if (shardRow && shardRow.count > 0) {
    collector.itemIds.add(shardRow.item);
  }
  addDisassemblyItemsToCollector(survey, furniture?.takeApart?.yield, collector);
  addYieldRowsToSet(collector.itemIds, furniture?.ruin?.debris, collector.seenArrays);
};

const collectReachableYieldedItemIds = (survey: RawUsageSurvey, roots: PlacedWorldRoots): Set<string> => {
  const collector: ReachableItemCollector = {
    itemIds: new Set<string>(),
    seenArrays: new Set<readonly YieldRow[]>(),
    seenDisassemblies: new Set<RecoveryWork>(),
    seenBlueprints: new Set<string>(),
  };
  if (survey.fittedIndex.comesWithRefCount.size === 0) {
    return collector.itemIds;
  }
  for (const item of survey.registry.items.values()) {
    addDisassemblyItemsToCollector(survey, item.disassembly, collector);
    addYieldRowsToSet(collector.itemIds, item.salvage, collector.seenArrays);
    if (item.unpack && !item.unpack.inPlace && item.unpack.count > 0) {
      collector.itemIds.add(item.unpack.item);
    }
  }
  for (const recipe of survey.registry.recipes.values()) {
    if (recipe.kind !== 'repair' && 'item' in recipe.result && countSolidInputs(recipe) !== undefined) {
      collector.itemIds.add(recipe.result.item);
    }
  }
  for (const boardingId of roots.boardings.keys()) {
    addDisassemblyItemsToCollector(survey, survey.registry.boardings.get(boardingId)?.takeApart, collector);
  }
  for (const entityId of roots.entities.keys()) {
    addEntityYieldItemsToSet(survey, entityId, collector);
  }
  return collector.itemIds;
};

/**
 * Computes source-order-independent raw-budget blame from a fresh diagnostic state (never reusing admission's partial
 * collapse or fitted caches) while keeping memory and fitted-union expansion bounded.
 */
const blameRawMaterialLimit = (registry: Registry, context: RawLimitBlameContext): MaterialOrigin[] => {
  const fittedIndex = createFittedItemIndex(registry);
  const roots = collectPlacedWorldRoots(registry);
  const survey: RawUsageSurvey = {
    registry,
    fittedIndex,
    fittedTargets: fittedIndex.fittedTargets,
    toolLevels: context.toolLevels,
    rubbleIds: context.rubbleIds,
    nextChunkId: 0,
    nextTripleId: 0,
    nextCompRefId: 0,
    modelCompRefs: new Map(),
    comesWithCompRefs: new Map(),
    compSigIds: new Map(),
    extraCompDeltaCache: new Map(),
    deltaOverlapChecksRemaining: MAX_RAW_MATERIAL_WORK,
    housingSummaries: new Map(),
    blueprintCache: new Map(),
    diagArrays: new Map(),
    diagDisassemblies: new Map(),
    diagSingles: new Map(),
    arrayOwners: new Map(),
    disassemblyOwners: new Map(),
    singleOwners: new Map(),
    itemRoutes: [],
    boardingRoutes: [],
    entityRoutes: [],
    bySource: new Map(),
    soloBlockUsage: new Map(),
    uncertainChunkConsumers: new Map(),
    uncertainTripleConsumers: new Map(),
    chunkToTriples: new Map(),
    blockDagUncertainties: [],
    totalOps: 0,
    totalEntriesLower: 0,
    totalEntriesUpper: 0,
    totalWorkLower: 0,
    totalWorkUpper: 0,
  };
  prewarmFittedItemSignatures(fittedIndex, collectReachableYieldedItemIds(survey, roots));
  discoverItemRoutes(survey);
  discoverBoardingRoutes(survey, roots.boardings);
  discoverEntityRoutes(survey, roots.entities);
  const blockGraph = discoverBlockGraph(survey, roots.blocks);
  resolveUncertainChunksAndTriples(survey);
  creditItemRoutes(survey);
  creditRecipeComponents(survey);
  creditBoardingRoutes(survey);
  creditEntityRoutes(survey);
  creditPlacedBlocks(survey, blockGraph, roots.blocks);
  creditSharedCollapseCharges(survey, survey.singleOwners.values());
  creditSharedCollapseCharges(survey, survey.arrayOwners.values());
  creditSharedCollapseCharges(survey, survey.disassemblyOwners.values());
  const { best, active } = selectRawLimitWinner(survey, context.limitKind);
  if (best) {
    const batch = soloBlockOffenderOrigins(survey, blockGraph, best, active);
    if (batch) {
      return batch;
    }
    return [resolveLazyMaterialOrigin(best)];
  }
  return context.fallbackLimitOrigin ? [context.fallbackLimitOrigin] : [];
};

const emitWorldMaterialTransformations = (
  registry: Registry,
  roots: PlacedWorldRoots,
  worldContext: WorldTransformContext,
): BlockSharedProvenance | undefined => {
  for (const boardingId of [...roots.boardings.keys()].sort(compareCodeUnits)) {
    if (worldContext.limitKind) {
      return undefined;
    }
    appendBoardingMaterialTransformations(
      registry,
      boardingId,
      worldContext,
      provenanceFromPlacers(roots.boardings.get(boardingId)!),
    );
  }
  for (const entityId of [...roots.entities.keys()].sort(compareCodeUnits)) {
    if (worldContext.limitKind) {
      return undefined;
    }
    const key = `@entity:${entityId}`;
    if (worldContext.seenWorld.has(key)) {
      continue;
    }
    worldContext.seenWorld.add(key);
    appendEntityMaterialTransformations(
      registry,
      entityId,
      worldContext,
      provenanceFromPlacers(roots.entities.get(entityId)!),
    );
  }
  const sortedBlockSeeds = [...roots.blocks.keys()].sort(compareCodeUnits);
  if (sortedBlockSeeds.length === 0 || worldContext.limitKind) {
    return undefined;
  }
  const blockTracker: EmittedBlockTracker = {
    nextByBlock: new Map(),
    opIndicesByBlock: new Map(),
    placeholderOrigin: provenanceFromPlacers(roots.blocks.get(sortedBlockSeeds[0]!)!),
  };
  for (const blockId of sortedBlockSeeds) {
    if (worldContext.limitKind) {
      return undefined;
    }
    appendBlockMaterialTransformations(registry, blockId, worldContext, blockTracker);
  }
  if (!worldContext.limitKind && blockTracker.opIndicesByBlock.size > 0) {
    return stampEmittedBlockOrigins(worldContext, blockTracker, roots.blocks);
  }
  return undefined;
};

const materialTransformations = (
  registry: Registry,
  fittedIndex: FittedItemIndex,
): {
  transformations: MaterialOperation[];
  bookkeepingStocks: Set<string>;
  limitOrigins?: MaterialOrigin[];
  blockShared?: BlockSharedProvenance | undefined;
} => {
  const worldContext: WorldTransformContext = {
    fittedIndex,
    collapseCache: {
      byArray: new Map(),
      byDisassembly: new Map(),
      bySingle: new Map(),
      housingSummary: new Map(),
    },
    seenWorld: new Set<string>(),
    toolLevels: maxAttainableToolLevels(registry),
    rubbleIds: rubbleBlockIds(registry),
    bookkeepingStocks: new Set<string>(),
    contentOrigins: registry.contentOrigins,
    operations: [],
    entriesUsed: 0,
    workUsed: 0,
  };
  for (const itemId of [...registry.items.keys()].sort(compareCodeUnits)) {
    if (!appendItemMaterialTransformations(registry, registry.items.get(itemId)!, worldContext)) {
      break;
    }
  }
  const roots: PlacedWorldRoots = { blocks: new Map(), entities: new Map(), boardings: new Map() };
  for (const recipeId of [...registry.recipes.keys()].sort(compareCodeUnits)) {
    if (worldContext.limitKind) {
      break;
    }
    appendRecipeMaterialTransformations(registry, registry.recipes.get(recipeId)!, worldContext, roots);
  }
  const blockShared = worldContext.limitKind
    ? undefined
    : emitWorldMaterialTransformations(registry, roots, worldContext);
  let limitOrigins: MaterialOrigin[] | undefined;
  if (worldContext.limitKind) {
    worldContext.operations.length = 0;
    worldContext.collapseCache.byArray.clear();
    worldContext.collapseCache.byDisassembly.clear();
    worldContext.collapseCache.bySingle.clear();
    worldContext.collapseCache.housingSummary.clear();
    limitOrigins = blameRawMaterialLimit(registry, {
      toolLevels: worldContext.toolLevels,
      rubbleIds: worldContext.rubbleIds,
      limitKind: worldContext.limitKind,
      fallbackLimitOrigin: worldContext.fallbackLimitOrigin,
    });
  }
  return {
    transformations: worldContext.operations,
    bookkeepingStocks: worldContext.bookkeepingStocks,
    ...(limitOrigins && limitOrigins.length > 0 ? { limitOrigins } : {}),
    ...(blockShared ? { blockShared } : {}),
  };
};

const recoveryConsumedWorldToken = (balance: ReadonlyMap<string, bigint>): string | undefined => {
  for (const [stock, qty] of balance) {
    if (qty >= 0n) {
      continue;
    }
    if (stock.startsWith('@entity:') || stock.startsWith('@boarding:') || stock.startsWith('@block:')) {
      return stock;
    }
    if (stock.startsWith('@hslot:')) {
      const rest = stock.slice(7);
      const colon = rest.lastIndexOf(':');
      if (colon > 0) {
        return `@entity:${rest.slice(0, colon)}`;
      }
    }
  }
  return undefined;
};

const computeParticipatingBlockPlacerByScc = (
  dag: BlockSccDag,
  participatingWorldPlacers: ReadonlyMap<string, MaterialOrigin>,
): (MaterialOrigin | undefined)[] => {
  const bestByScc: (MaterialOrigin | undefined)[] = new Array(dag.count);
  for (const [token, placer] of participatingWorldPlacers) {
    if (!token.startsWith('@block:')) {
      continue;
    }
    const scc = dag.sccOf.get(token.slice(7));
    if (scc !== undefined) {
      bestByScc[scc] = pickBetterOrigin(bestByScc[scc], placer);
    }
  }
  // Tarjan emits sinks first and roots last, so descending index order visits every predecessor before its successors.
  for (let s = dag.count - 1; s >= 0; s -= 1) {
    let best = bestByScc[s];
    for (const prev of dag.prevSccs[s]!) {
      const incoming = bestByScc[prev];
      if (incoming) {
        best = pickBetterOrigin(best, incoming);
      }
    }
    bestByScc[s] = best;
  }
  return bestByScc;
};

const resolveTokenPlacerOrigin = (
  token: string,
  participatingWorldPlacers: ReadonlyMap<string, MaterialOrigin>,
  blockLookup?: { readonly dag: BlockSccDag; readonly byScc?: readonly (MaterialOrigin | undefined)[] | undefined },
): MaterialOrigin | undefined => {
  const directPlacer = participatingWorldPlacers.get(token);
  if (directPlacer) {
    return { section: directPlacer.section, id: directPlacer.id, path: '.result' };
  }
  if (!(token.startsWith('@block:') && blockLookup?.byScc)) {
    return undefined;
  }
  const scc = blockLookup.dag.sccOf.get(token.slice(7));
  const reachablePlacer = scc === undefined ? undefined : blockLookup.byScc[scc];
  return reachablePlacer ? { section: reachablePlacer.section, id: reachablePlacer.id, path: '.result' } : undefined;
};

const resolveRecoveryDisplayOrigin = (
  op: MaterialOperation,
  participatingWorldPlacers: ReadonlyMap<string, MaterialOrigin>,
  blockLookup?: { readonly dag: BlockSccDag; readonly byScc?: readonly (MaterialOrigin | undefined)[] | undefined },
): MaterialOrigin => {
  const token = recoveryConsumedWorldToken(op.balance);
  const tokenOrigin = token ? resolveTokenPlacerOrigin(token, participatingWorldPlacers, blockLookup) : undefined;
  if (tokenOrigin) {
    return tokenOrigin;
  }
  if (op.sharedGroupKey?.startsWith('b:') && blockLookup) {
    const resolved = resolveAnyBlockOrigin(blockLookup.dag, Number(op.sharedGroupKey.slice(2)));
    if (resolved) {
      return resolved;
    }
  }
  return op;
};

const collectParticipatingWorldPlacers = (
  operations: readonly MaterialOperation[],
): { readonly placers: Map<string, MaterialOrigin>; readonly hasBlock: boolean } => {
  const placers = new Map<string, MaterialOrigin>();
  let hasBlock = false;
  for (const op of operations) {
    if (op.isWorldRecovery) {
      continue;
    }
    for (const [stock, qty] of op.balance) {
      if (qty <= 0n) {
        continue;
      }
      if (stock.startsWith('@block:')) {
        hasBlock = true;
      } else if (!(stock.startsWith('@entity:') || stock.startsWith('@boarding:'))) {
        continue;
      }
      placers.set(stock, pickBetterOrigin(placers.get(stock), op));
    }
  }
  return { placers, hasBlock };
};

const resolveGainWitnessOrigins = (
  operations: readonly MaterialOperation[],
  blockShared?: BlockSharedProvenance,
): MaterialOrigin[] => {
  const { placers: participatingWorldPlacers, hasBlock } = collectParticipatingWorldPlacers(operations);
  const blockLookup = blockShared
    ? {
        dag: blockShared.dag,
        byScc: hasBlock ? computeParticipatingBlockPlacerByScc(blockShared.dag, participatingWorldPlacers) : undefined,
      }
    : undefined;
  const seen = new Set<string>();
  const resolved: MaterialOrigin[] = [];
  for (const op of operations) {
    const origin: MaterialOrigin = op.isWorldRecovery
      ? resolveRecoveryDisplayOrigin(op, participatingWorldPlacers, blockLookup)
      : op;
    const key = `${origin.section}:${origin.id}:${origin.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      resolved.push(origin);
    }
  }
  return resolved;
};

const checkMaterialCycles = (registry: Registry, report: Report, fittedIndex: FittedItemIndex): void => {
  const { transformations, bookkeepingStocks, limitOrigins, blockShared } = materialTransformations(
    registry,
    fittedIndex,
  );
  if (limitOrigins && limitOrigins.length > 0) {
    for (const limitOrigin of limitOrigins) {
      report(
        limitOrigin.section,
        limitOrigin.id,
        limitOrigin.path,
        'material-cycle analysis exceeded its work limit; item stock could not be validated',
      );
    }
    return;
  }
  const result = materialCycle(
    transformations,
    blockShared?.hasShared ? { distributeShared: createBlockSharedDistributor(blockShared) } : {},
    undefined,
    bookkeepingStocks,
  );
  if (result.kind === 'balanced') {
    return;
  }
  if (result.kind === 'gain') {
    const witness = resolveGainWitnessOrigins(result.operations, blockShared);
    const origin = witness[0] ?? transformations[0]!;
    report(
      origin.section,
      origin.id,
      origin.path,
      `craft-and-take-apart cycle returns more material than it consumes: ${witness.map(({ id, path }) => `${id}${path}`).join(', ')}`,
    );
    return;
  }
  const origin: MaterialOrigin = result.operations[0] ?? transformations[0]!;
  report(
    origin.section,
    origin.id,
    origin.path,
    'material-cycle analysis exceeded its work limit; item stock could not be validated',
  );
};

interface FuelTotal {
  readonly grams: number;
  readonly burnGameMs: number;
}

/** One of an item as fuel, or undefined where its mass or burn time can't be worked out. */
const fuelUnit = (registry: Registry, itemId: string): FuelTotal | undefined => {
  const fuel = registry.items.get(itemId)?.fuel;
  const grams = safeItemTypeWeightGrams(registry, itemId);
  return fuel && grams !== undefined && Number.isFinite(grams)
    ? { grams, burnGameMs: burnGameMilliseconds(fuel.burnTimeGameMinutes) }
    : undefined;
};

const fuelStack = (registry: Registry, itemId: string, count: number): FuelTotal | undefined => {
  const unit = fuelUnit(registry, itemId);
  return unit && { grams: unit.grams * count, burnGameMs: unit.burnGameMs * count };
};

/** The least this component group can put in, mass and burn time each at its leanest alternative. */
const leanestPart = (registry: Registry, group: RecipeDef['components'][number]): FuelTotal | undefined => {
  let grams = Number.POSITIVE_INFINITY;
  let burnGameMs = Number.POSITIVE_INFINITY;
  for (const part of group) {
    const stack = 'item' in part ? fuelStack(registry, part.item, part.count) : undefined;
    // Each alternative must add up: a minimum would hide an unsafe one behind a safe smaller one.
    if (!(stack && Number.isFinite(stack.grams) && Number.isSafeInteger(stack.burnGameMs))) {
      return undefined;
    }
    grams = Math.min(grams, stack.grams);
    burnGameMs = Math.min(burnGameMs, stack.burnGameMs);
  }
  return { grams, burnGameMs };
};

const leanestCharge = (registry: Registry, recipe: RecipeDef): FuelTotal | undefined => {
  let grams = 0;
  let burnGameMs = 0;
  for (const group of recipe.components) {
    const part = leanestPart(registry, group);
    if (!part) {
      return undefined;
    }
    grams += part.grams;
    burnGameMs += part.burnGameMs;
  }
  return Number.isFinite(grams) && Number.isSafeInteger(burnGameMs) ? { grams, burnGameMs } : undefined;
};

/** Rounding in summed part masses, which must not pass equal masses off as a loss. */
const MASS_TOLERANCE = 1e-9;

const checkCharcoalRecipe = (registry: Registry, recipe: RecipeDef, report: Report): void => {
  if (!('item' in recipe.result)) {
    return;
  }
  const made = fuelStack(registry, recipe.result.item, recipe.result.count);
  const charge = leanestCharge(registry, recipe);
  if (!(made && charge && Number.isSafeInteger(made.burnGameMs))) {
    report('recipes', recipe.id, '.components', 'what makes charcoal takes only fuel whose mass and burn time add up');
    return;
  }
  if (!(charge.grams - made.grams > MASS_TOLERANCE * charge.grams)) {
    report('recipes', recipe.id, '.result', 'charcoal must weigh less than everything that went into it');
  }
  if (!(made.burnGameMs < charge.burnGameMs)) {
    report('recipes', recipe.id, '.result', 'charcoal must burn for less time than everything that went into it');
  }
};

/** Everything but a recipe that hands out items, with what it names. */
const unweighedYields = (
  registry: Registry,
): readonly (readonly [Parameters<Report>[0], string, string, readonly { readonly item: string }[]])[] => [
  ...[...registry.items.values()].flatMap((item) =>
    itemSupplyOutputs(item).map(([path, output]) => ['items', item.id, path, [{ item: output }]] as const),
  ),
  ...[...registry.actors.values()].flatMap((actor) =>
    Object.entries(actor.severedItems ?? {}).map(
      ([bone, parts]) => ['actors', actor.id, `.severedItems.${bone}`, parts] as const,
    ),
  ),
  ...[...registry.furniture.values()].flatMap((furniture) => [
    ['furniture', furniture.id, '.takeApart.yield', furniture.takeApart?.yield?.yields ?? []] as const,
    ['furniture', furniture.id, '.ruin.debris', furniture.ruin?.debris ?? []] as const,
  ]),
  ...[...registry.boardings.values()].map(
    (boarding) => ['boardings', boarding.id, '.takeApart', boarding.takeApart?.yields ?? []] as const,
  ),
  ...registry.blocks.flatMap((block) => [
    ['blocks', block.id, '.fallsTo', block.fallsTo && 'yields' in block.fallsTo ? block.fallsTo.yields : []] as const,
    ['blocks', block.id, '.dig.outputs', block.dig?.outputs ?? []] as const,
    ['blocks', block.id, '.fell', Object.values(block.fell?.shapes ?? {}).flatMap((shape) => shape.outputs)] as const,
  ]),
  ...[...registry.blockMaterials.values()].flatMap((material) => [
    ['blockMaterials', material.id, '.rubble', material.rubble] as const,
    [
      'blockMaterials',
      material.id,
      '.fallsTo',
      material.fallsTo && 'yields' in material.fallsTo ? material.fallsTo.yields : [],
    ] as const,
  ]),
];

/**
 * Charcoal is compact fuel, never free fuel: every recipe that makes it loses both mass and burn time over all it
 * takes, and nothing else hands it out, since nothing else says what it was made from.
 */
const checkCharcoalConversion = (registry: Registry, report: Report): void => {
  const charcoal = new Set(
    [...registry.items.values()].flatMap((item) => (item.fuel?.kind === 'charcoal' ? [item.id] : [])),
  );
  if (charcoal.size === 0) {
    return;
  }
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind !== 'repair' && 'item' in recipe.result && charcoal.has(recipe.result.item)) {
      checkCharcoalRecipe(registry, recipe, report);
    }
  }
  for (const [section, id, path, yields] of unweighedYields(registry)) {
    if (yields.some(({ item }) => charcoal.has(item))) {
      report(section, id, path, 'only a recipe gives charcoal, so its mass and burn time can be checked');
    }
  }
  // Whatever makes such an item makes its fitted charcoal too. Each link of a fitted chain is an item of its own.
  const fitted = createFittedItemIndex(registry);
  for (const item of registry.items.values()) {
    if (indexedDefaultFittedEntries(fitted, item).some((entry) => charcoal.has(entry.item))) {
      report('items', item.id, '', 'only a recipe gives charcoal, so no item comes with it fitted');
    }
  }
};

const checkRecipeCategories = (registry: Registry, report: Report): void => {
  const checked = new Set<string>();
  for (const category of registry.recipeCategories.values()) {
    const path = new Set<string>();
    let next: string | undefined = category.id;
    while (next !== undefined && !checked.has(next)) {
      if (path.has(next)) {
        report('recipeCategories', next, '.parent', 'recipe category cycle');
        break;
      }
      path.add(next);
      const node: RecipeCategoryDef = registry.recipeCategories.get(next)!;
      if (node.parent !== undefined && !registry.recipeCategories.has(node.parent)) {
        report('recipeCategories', node.id, '.parent', `no recipe category "${node.parent}"`);
        break;
      }
      next = node.parent;
    }
    for (const id of path) {
      checked.add(id);
    }
  }
};

const checkRecipes = (registry: Registry, report: Report, skipMaterialCycles = false) => {
  checkRecipeCategories(registry, report);
  if (!skipMaterialCycles) {
    // Default-fitted expansion is valid here; otherwise `buildRegistry` drops the offending source and re-checks.
    checkMaterialCycles(registry, report, createFittedItemIndex(registry));
  }
  const qualities = new Set([
    ...[...registry.items.values()].flatMap((item) => Object.keys(item.tool?.qualities ?? {})),
    ...[...registry.furniture.values()].flatMap((furniture) => Object.keys(furniture.workstation?.qualities ?? {})),
  ]);
  const workstations = new Set(
    [...registry.furniture.values()].flatMap((furniture) => (furniture.workstation ? [furniture.workstation.id] : [])),
  );
  for (const recipe of registry.recipes.values()) {
    checkRecipe({ registry, recipe, qualities, workstations, buildable: !skipMaterialCycles, report });
  }
  checkProcessCharges(registry, report);
  checkCharcoalConversion(registry, report);
};

const checkKeys = (registry: Registry, report: Report) => {
  const sources = [
    ...[...registry.templates.values()].map((definition) => ({ section: 'templates' as const, definition })),
    ...[...registry.mapPieces.values()].map((definition) => ({ section: 'mapPieces' as const, definition })),
  ];
  const doorLocks = new Set(sources.flatMap(({ definition }) => templateLockIds(registry, definition)));
  const keyLocks = new Set([...registry.items.values()].flatMap((item) => (item.key ? [item.key.lock] : [])));
  for (const item of registry.items.values()) {
    if (item.key && !doorLocks.has(item.key.lock)) {
      report('items', item.id, '.key.lock', `no door has lock "${item.key.lock}"`);
    }
  }
  for (const { section, definition } of sources) {
    for (const lock of new Set(templateLockIds(registry, definition))) {
      if (!keyLocks.has(lock)) {
        report(section, definition.id, '.palette', `no key names lock "${lock}"`);
      }
    }
  }
};

const checkLayoutGuidance = (layout: SiteLayoutDef, registry: Registry, report: Report): void => {
  if (layout.guidance) {
    if (!layout.practice) {
      report('layouts', layout.id, '.guidance', 'guidance requires an authored exit mark');
    }
    for (const [path, message] of guidanceIssues(layout.guidance, registry)) {
      report('layouts', layout.id, `.guidance${path}`, message);
    }
  }
  const light = layout.practice?.light;
  if (light && !registry.items.get(light.light)?.consumableSlot?.accepts.includes(light.battery)) {
    report('layouts', layout.id, '.practice.light', `"${light.light}" is not a light that takes "${light.battery}"`);
  }
};

const checkCatalogueRows = (registry: Registry, report: Report): void => {
  for (const row of registry.catalogueRows.values()) {
    row.furniture.forEach((furniture, i) => {
      if (!registry.furniture.has(furniture)) {
        report('catalogueRows', row.id, `.furniture[${i}]`, `no furniture "${furniture}"`);
      }
    });
  }
};

const checkLayoutReferences = (layout: SiteLayoutDef, registry: Registry, report: Report): void => {
  if (layout.attemptPolicy?.exportFormat === 'attempt') {
    report('layouts', layout.id, '.attemptPolicy.exportFormat', 'attempt reports require scenario run state');
  }
  if (layout.weatheringProfile && !registry.weathering.has(layout.weatheringProfile)) {
    report('layouts', layout.id, '.weatheringProfile', `no weathering profile "${layout.weatheringProfile}"`);
  }
  for (const [path, message] of authoredLayoutIssues(layout, registry)) {
    report('layouts', layout.id, path, message);
  }
  checkLayoutVehicles(layout, registry, report);
  checkLayoutGuidance(layout, registry, report);
};

const checkLayoutVehicles = (layout: SiteLayoutDef, registry: Registry, report: Report): void => {
  for (const [index, path, message] of parkedVehicleIssues(registry, layout.vehicles ?? [])) {
    report('layouts', layout.id, `.vehicles[${index}]${path}`, message);
  }
};

const reportMissingCamoSettings = (block: BlockDef, report: Report): void => {
  if (!block.patternPalette) {
    report('blocks', block.id, '.patternPalette', 'camo blocks require a four-colour pattern palette');
  }
  if (block.patternWashout === undefined) {
    report('blocks', block.id, '.patternWashout', 'camo blocks require a pattern washout value');
  }
};

const reportCamoSettingMismatch = (first: BlockDef, block: BlockDef, report: Report): void => {
  if (
    !first.patternPalette ||
    first.patternWashout === undefined ||
    !block.patternPalette ||
    block.patternWashout === undefined
  ) {
    return;
  }
  const paletteDiffers = block.patternPalette.some((color, i) => color !== first.patternPalette?.[i]);
  const washoutDiffers = block.patternWashout !== first.patternWashout;
  if (!(paletteDiffers || washoutDiffers)) {
    return;
  }
  report(
    'blocks',
    block.id,
    paletteDiffers ? '.patternPalette' : '.patternWashout',
    `camo palette and washout must match the first camo block "${first.id}"`,
  );
};

const checkCamoBlocks = (registry: Registry, report: Report): void => {
  const [first, ...rest] = registry.blocks.filter((block) => block.pattern === 'camo');
  if (!first) {
    return;
  }

  reportMissingCamoSettings(first, report);
  for (const block of rest) {
    reportMissingCamoSettings(block, report);
    reportCamoSettingMismatch(first, block, report);
  }
};

/**
 * The shader reads a block's corner shading back by dividing by its colour, which black alone makes impossible: it would
 * lose the shading, the pattern's palette, and a neighbour's colour at a border.
 */
const checkShadedColour = (block: BlockDef, report: Report): void => {
  if (block.color.toLowerCase() === '#000000') {
    report('blocks', block.id, '.color', 'is black, which the shader cannot read corner shading back from; lighten it');
  }
};

const checkSoftEdges = (registry: Registry, report: Report): void => {
  const { of } = blendClasses(registry);
  registry.blocks.forEach((block, id) => {
    if (of[id]! > BLEND_CLASS_LIMIT) {
      report('blocks', block.id, '.softEdge', `at most ${BLEND_CLASS_LIMIT} looks may fray, and this is one more`);
    }
    if (block.softEdge) {
      checkShadedColour(block, report);
    }
  });
};

// A self-colouring pattern reads exactly its named colours and amounts, and one set serves every block of the pattern.
const checkPatternSettings = (registry: Registry, report: Report): void => {
  for (const [pattern, names] of Object.entries(PATTERN_SETTINGS)) {
    const blocks = registry.blocks.filter((block) => block.pattern === pattern);
    // Compared by declared name, so key order is not a difference; the block colour is part of the set because the
    // shader reads corner shading back against it.
    const settingsOf = ({ color, patternColors, patternValues }: (typeof blocks)[number]) =>
      JSON.stringify([
        color,
        names.colors.map((name) => patternColors?.[name]),
        names.values.map((name) => patternValues?.[name]),
      ]);
    const fields = [
      ['patternColors', names.colors],
      ['patternValues', names.values],
    ] as const;
    for (const block of blocks) {
      checkShadedColour(block, report);
      for (const [field, wanted] of fields) {
        const given = Object.keys(block[field] ?? {});
        if (given.length !== wanted.length || wanted.some((name) => !given.includes(name))) {
          report('blocks', block.id, `.${field}`, `"${pattern}" blocks need exactly: ${wanted.join(', ') || 'none'}`);
        }
      }
    }
    for (const block of blocks.filter((other) => settingsOf(other) !== settingsOf(blocks[0]!))) {
      report('blocks', block.id, '.color', `"${pattern}" colour and settings must match "${blocks[0]!.id}"`);
    }
  }
};

// The saved firing record is keyed by rule id, so a duplicate id would let one rule's firing silence another.
const checkEventRules = (registry: Registry, scenario: ScenarioDef, report: Report): void => {
  const ids = new Set<string>();
  scenario.eventRules.forEach((rule, index) => {
    if (ids.has(rule.id)) {
      report('scenarios', scenario.id, `.eventRules[${index}].id`, `duplicate event rule "${rule.id}"`);
    }
    ids.add(rule.id);
    rule.effects.forEach((effect, effectIndex) => {
      const path = `.eventRules[${index}].effects[${effectIndex}].members`;
      const total = effect.members.reduce((sum, { count }) => sum + count, 0);
      if (scenario.hordeCountBudget === undefined) {
        report('scenarios', scenario.id, path, 'needs an authored horde count budget');
      } else if (total > scenario.hordeCountBudget) {
        report('scenarios', scenario.id, path, `exceeds horde count budget ${scenario.hordeCountBudget}`);
      }
      for (const [memberPath, message] of hordeMemberIssues(registry, effect.members, { path, row: 'member' })) {
        report('scenarios', scenario.id, memberPath, message);
      }
    });
  });
};

const checkScenarioPopulation = (registry: Registry, scenario: ScenarioDef, report: Report): void => {
  if (scenario.kind !== 'assembledCity') {
    return;
  }
  for (const [capability, required, field] of [
    ['settlementHorde', scenario.population.hordes > 0, 'hordes'],
    ['settlementWanderer', scenario.population.settlementPressure, 'settlementPressure'],
  ] as const) {
    if (required && !claimed(registry.actors, capability)) {
      report('scenarios', scenario.id, `.population.${field}`, `missing required capability "${capability}"`);
    }
  }
};

const checkScenario = (registry: Registry, scenario: ScenarioDef, report: Report): void => {
  checkScenarioPopulation(registry, scenario, report);
  for (const [path, message] of scenario.kind === 'assembledCity'
    ? scenarioPlanIssues(registry, scenario)
    : composedSiteIssues(registry, scenario)) {
    report('scenarios', scenario.id, path, message);
  }
  if (!registry.body.has(scenario.body)) {
    report('scenarios', scenario.id, '.body', `no body tuning "${scenario.body}"`);
  }
  if (!registry.compression.has(scenario.compression)) {
    report('scenarios', scenario.id, '.compression', `no compression tuning "${scenario.compression}"`);
  }
  checkEventRules(registry, scenario, report);
  if (registry.layouts.has(scenario.id) || ['city', 'forest', 'weatheringTest'].includes(scenario.id)) {
    report('scenarios', scenario.id, '.id', 'scenario id collides with another site selector');
  }
};

const checkBlockFootsteps = (registry: Registry, report: Report): void => {
  for (const senses of registry.senses.values()) {
    if (!registry.soundFamilies.has(senses.footsteps.family)) {
      report('senses', senses.id, '.footsteps.family', `no sound family "${senses.footsteps.family}"`);
    }
  }
  for (const { id, footsteps } of registry.blocks) {
    if (!footsteps) {
      continue;
    }
    for (const [family, event] of Object.entries(footsteps)) {
      if (!registry.soundFamilies.has(family)) {
        report('blocks', id, `.footsteps.${family}`, `no sound family "${family}"`);
      }
      if (!registry.sounds.has(event)) {
        report('blocks', id, `.footsteps.${family}`, `no sound event "${event}"`);
      }
    }
  }
};

const checkFootstepSounds = (registry: Registry, report: Report): void => {
  for (const { id, family, block, sound } of registry.footstepSounds.values()) {
    if (family === BLOCK_FOOTSTEP_FAMILY) {
      report('footstepSounds', id, '.family', `"${family}" footsteps belong on the block`);
    }
    if (!registry.soundFamilies.has(family)) {
      report('footstepSounds', id, '.family', `no sound family "${family}"`);
    }
    if (!registry.blockIds.has(block)) {
      report('footstepSounds', id, '.block', `no block "${block}"`);
    }
    if (!registry.sounds.has(sound)) {
      report('footstepSounds', id, '.sound', `no sound event "${sound}"`);
    }
  }
};

/** A silent step is a content bug. Reported at the block, so the issue's source is the file authoring that block. */
const checkFootstepCoverage = (registry: Registry, report: Report): void => {
  const families = new Set(
    [...registry.actors.values()].flatMap(({ footstepSound }) =>
      footstepSound !== undefined &&
      footstepSound !== BLOCK_FOOTSTEP_FAMILY &&
      registry.soundFamilies.has(footstepSound)
        ? [footstepSound]
        : [],
    ),
  );
  for (const family of families) {
    for (const block of registry.blocks) {
      if (block.footsteps && footstepEventForBlock(registry, block, family) === undefined) {
        report('blocks', block.id, '.footsteps', `no footstep row for family "${family}" on block "${block.id}"`);
      }
    }
  }
};

const checkSkillAndUiReferences = (registry: Registry, report: Report): void => {
  for (const tuning of registry.ui.values()) {
    if (!registry.sounds.has(tuning.refusalSound)) {
      report('ui', tuning.id, '.refusalSound', `no sound event "${tuning.refusalSound}"`);
    }
  }
};

// A heartbeat plays one recording per beat, so each of its sounds has exactly one variant.
const checkHeartbeatSounds = (registry: Registry, report: Report): void => {
  for (const tuning of registry.body.values()) {
    for (const [pace, event] of Object.entries(tuning.heartbeat.sounds)) {
      const sound = registry.sounds.get(event);
      if (!sound) {
        report('body', tuning.id, `.heartbeat.sounds.${pace}`, `no sound event "${event}"`);
      } else if (sound.variants.length !== 1) {
        report('body', tuning.id, `.heartbeat.sounds.${pace}`, `heartbeat sound "${event}" needs exactly one variant`);
      }
    }
  }
};

/** A model a figure row draws, with the anchors and parts the row names on it. */
export interface FigurePartNames {
  path: string;
  model: string;
  /** Each named anchor as the row path that names it and the anchor name. */
  anchors: [string, string][];
  /** Each named model part, the same way. */
  parts: [string, string][];
}

/**
 * @internal Each model a figure draws, with what the row names on it, so a check can find each anchor and part on the
 * model that holds it: neither the view nor a stance may bend a part that isn't there.
 */
export const figurePartNames = (figure: FigureDef): FigurePartNames[] => {
  const segmentParts = (segment: ArmSegment): [string, string][] =>
    figure.armRig[segment].parts.map((part, index) => [`.armRig.${segment}.parts[${index}]`, part]);
  const armSegments = ARM_SEGMENTS.filter((segment) => figure.armRig[segment].mount === undefined);
  const rigAnchors: [string, string][] = [
    ...ARM_SEGMENTS.map((segment): [string, string] => {
      const { mount, pivot } = figure.armRig[segment];
      return mount ? [`.armRig.${segment}.mount.anchor`, mount.anchor] : [`.armRig.${segment}.pivot`, pivot];
    }),
    ['.armRig.grip', figure.armRig.grip],
  ];
  const rigParts = armSegments.flatMap(segmentParts);
  const mountedSegments = ARM_SEGMENTS.flatMap((segment): FigurePartNames[] => {
    const { mount, pivot } = figure.armRig[segment];
    return mount
      ? [
          {
            path: `.armRig.${segment}.mount`,
            model: mount.model,
            anchors: [[`.armRig.${segment}.pivot`, pivot]],
            parts: segmentParts(segment),
          },
        ]
      : [];
  });
  const legAnchors = LEG_SEGMENTS.map((segment): [string, string] => [
    `.legRig.${segment}.pivot`,
    figure.legRig[segment].pivot,
  ]);
  const legParts = LEG_SEGMENTS.map((segment): [string, string] => [
    `.legRig.${segment}.part`,
    figure.legRig[segment].part,
  ]);
  return [
    {
      path: '.body',
      model: figure.body.model,
      anchors: [
        ...Object.entries(figure.body.joints).map(([field, anchor]): [string, string] => [
          `.body.joints.${field}`,
          anchor,
        ]),
        ...(['spine', 'neck', 'head'] as const).map((joint): [string, string] => [
          `.body.${joint}.pivot`,
          figure.body[joint].pivot,
        ]),
        ...figure.body.eyes.map((eye, index): [string, string] => [`.body.eyes[${index}]`, eye]),
        ...Object.entries(figure.body.clavicle.joints).map(([side, { anchor }]): [string, string] => [
          `.body.clavicle.joints.${side}.anchor`,
          anchor,
        ]),
      ],
      parts: (['spine', 'neck', 'head'] as const).map((joint) => [`.body.${joint}.part`, figure.body[joint].part]),
    },
    { path: '.body.clavicle', model: figure.body.clavicle.model, anchors: [], parts: [] },
    ...mountedSegments,
    ...FIGURE_LIMBS.map((limb): FigurePartNames => {
      const arm = isArm(limb);
      return {
        path: `.limbs.${limb}`,
        model: figure.limbs[limb].model,
        anchors: [[`.limbs.${limb}.joint`, figure.limbs[limb].joint], ...(arm ? rigAnchors : legAnchors)],
        parts: arm ? rigParts : legParts,
      };
    }),
  ];
};

const isArm = (limb: FigureLimb): boolean => FIGURE_LIMB_JOINTS[limb].endsWith('Shoulder');

interface ArmRigCoverage {
  id: string;
  path: string;
  segmentOf: Map<string, ArmSegment>;
}

/** The part map a segment's own model shares with every other segment drawn from it, added on first use. */
const segmentModelParts = (covered: ArmRigCoverage[], model: string, segment: ArmSegment): Map<string, ArmSegment> => {
  const known = covered.find(({ id }) => id === model);
  if (known !== undefined) {
    return known.segmentOf;
  }
  const segmentOf = new Map<string, ArmSegment>();
  covered.push({ id: model, path: `.armRig.${segment}.mount.model`, segmentOf });
  return segmentOf;
};

/**
 * Every part of an arm model, or of a model an arm segment mounts, turns with exactly one arm segment: the
 * first-person view draws only the parts the rig hangs, so a part left out would vanish from view, and a part listed
 * twice would be hung twice.
 */
const checkArmRigCoverage = (registry: Registry, report: Report, figure: FigureDef): void => {
  // A segment without a model of its own hangs parts of each arm's model, so both arms share one part map.
  const armParts = new Map<string, ArmSegment>();
  const covered: ArmRigCoverage[] = FIGURE_LIMBS.filter(isArm).map((limb) => ({
    id: figure.limbs[limb].model,
    path: `.limbs.${limb}.model`,
    segmentOf: armParts,
  }));
  for (const segment of ARM_SEGMENTS) {
    const { mount, parts } = figure.armRig[segment];
    const segmentOf = mount === undefined ? armParts : segmentModelParts(covered, mount.model, segment);
    parts.forEach((part, index) => {
      const owner = segmentOf.get(part);
      if (owner === undefined) {
        segmentOf.set(part, segment);
      } else {
        report(
          'figures',
          figure.id,
          `.armRig.${segment}.parts[${index}]`,
          `part "${part}" already turns with "${owner}"`,
        );
      }
    });
  }
  for (const { id, path, segmentOf } of covered) {
    for (const part of Object.keys(registry.models.get(id)?.parts ?? {})) {
      if (!segmentOf.has(part)) {
        report('figures', figure.id, path, `model "${id}" part "${part}" is in no arm rig segment`);
      }
    }
  }
};

const checkFigurePart = (registry: Registry, report: Report, figure: FigureDef, part: FigurePartNames): void => {
  const { path, model: id, anchors, parts } = part;
  const model = registry.models.get(id);
  if (!model) {
    report('figures', figure.id, `${path}.model`, `no model "${id}"`);
    return;
  }
  for (const [at, anchor] of anchors) {
    if (model.anchors?.[anchor] === undefined) {
      report('figures', figure.id, at, `model "${id}" has no anchor "${anchor}"`);
    }
  }
  for (const [at, name] of parts) {
    if (model.parts?.[name] === undefined) {
      report('figures', figure.id, at, `model "${id}" has no part "${name}"`);
    }
  }
};

const attachmentPivots = (figure: FigureDef, part: FigureDef['attachmentFrames'][string]['part']): string[] => {
  if (part === 'body') {
    return [figure.body.spine.pivot, figure.body.neck.pivot, figure.body.head.pivot];
  }
  if (part.endsWith('Arm')) {
    return [figure.armRig.fore.pivot, figure.armRig.hand.pivot];
  }
  return LEG_SEGMENTS.map((segment) => figure.legRig[segment].pivot);
};

const checkFigures = (registry: Registry, report: Report): void => {
  for (const figure of registry.figures.values()) {
    const model = registry.models.get(figure.body.model);
    const bounds = model?.drawnBounds;
    if (model && !bounds?.max.every((value, axis) => value > bounds.min[axis]!)) {
      report('figures', figure.id, '.body.model', 'body model needs nonempty drawn bounds for prone search');
    }
    for (const part of figurePartNames(figure)) {
      checkFigurePart(registry, report, figure, part);
    }
    checkArmRigCoverage(registry, report, figure);
    for (const [name, frame] of Object.entries(figure.attachmentFrames)) {
      const pivots = attachmentPivots(figure, frame.part);
      if (frame.pivot !== undefined && !pivots.includes(frame.pivot)) {
        report(
          'figures',
          figure.id,
          `.attachmentFrames.${name}.pivot`,
          `no posed pivot "${frame.pivot}" on "${frame.part}"`,
        );
      }
    }
    // The right arm hangs right of and below the eye, else the view bends it through the head.
    const [x, y] = figure.armRig.shoulderFromEye;
    if (x <= 0 || y >= 0) {
      report('figures', figure.id, '.armRig.shoulderFromEye', 'the right shoulder must sit right of and below the eye');
    }
  }
};

/**
 * A margin's cube must fit inside the body box in every stance, or its anchor is not certain to be clear; see
 * `packages/deadvox/docs/body-point-clearance.md`, "Margins are content".
 */
const checkPlayerClearance = (registry: Registry, report: Report): void => {
  const figure = claimed(registry.figures, 'player');
  const player = claimed(registry.player, 'player');
  if (!(figure && player)) {
    return;
  }
  const lowest = Math.min(player.height, player.crouch.bodyHeightMetres, player.prone.bodyHeightMetres);
  const limit = Math.min(player.halfWidth, lowest / 2);
  for (const [role, margin] of Object.entries(figure.clearanceMetres)) {
    if (margin >= limit) {
      report(
        'figures',
        figure.id,
        `.clearanceMetres.${role}`,
        `margin must be under ${limit} m to fit inside player "${player.id}"`,
      );
    }
  }
};

/**
 * A two-handed firearm is drawn held by its authored hands (`packages/deadvox/DESIGN.md`, "Models"), so its model must author them;
 * a hold's seat is authored for the right shoulder, and its palm and fingers span the hand frame.
 */
const checkHeldHands = (registry: Registry, report: Report): void => {
  for (const item of registry.items.values()) {
    const model = item.model === undefined ? undefined : registry.models.get(item.model);
    if (item.firearm && item.twoHanded && model && model.hands === undefined) {
      report('items', item.id, '.model', `two-handed firearm model "${model.id}" authors no hands`);
    }
  }
  for (const model of registry.models.values()) {
    if (model.hands) {
      checkHands(model.id, model.hands, report);
    }
  }
};

const checkHands = (modelId: string, hands: HandsModelDef, report: Report): void => {
  if (hands.butt && !hands.proneSupport) {
    report(
      'models',
      modelId,
      '.hands.proneSupport',
      'a stocked gun needs a prone support hold, since none is inferred',
    );
  }
  if (hands.butt && hands.seat[0] <= 0) {
    report('models', modelId, '.hands.seat', 'the seat is the right shoulder: it must sit right of the eye');
  }
  for (const hold of ['firing', 'support'] as const) {
    const { palm, fingers } = hands[hold];
    if (Math.abs(palm[0] * fingers[0] + palm[1] * fingers[1] + palm[2] * fingers[2]) > 1e-6) {
      report('models', modelId, `.hands.${hold}`, 'the palm and the fingers must be perpendicular');
    }
  }
};

const checkBurnResults = (registry: Registry, report: Report): void => {
  for (const material of registry.blockMaterials.values()) {
    if (!material.flammability) {
      continue;
    }
    const result = registry.blocks[registry.blockIds.get(material.flammability.burnsTo) ?? -1];
    const char = result && registry.blockMaterials.get(result.material);
    if (!result?.solid || char?.span !== 0) {
      report(
        'blockMaterials',
        material.id,
        '.flammability.burnsTo',
        'burn-out needs a solid block with zero material span',
      );
    }
  }
};

const checkFallResult = (
  registry: Registry,
  report: Report,
  owner: { section: 'blocks' | 'blockMaterials'; id: string; result: NonNullable<BlockDef['fallsTo']> },
): void => {
  const { section, id, result } = owner;
  if ('block' in result) {
    const rubble = registry.blockIds.get(result.block);
    if (rubble === undefined || !registry.blocks[rubble]?.solid) {
      report(section, id, '.fallsTo.block', `no solid rubble block "${result.block}"`);
    }
  } else {
    result.yields.forEach(({ item }, index) => {
      if (!registry.items.has(item)) {
        report(section, id, `.fallsTo.yields[${index}].item`, `no item "${item}"`);
      }
    });
  }
};

const checkBeamShape = (registry: Registry, block: BlockDef, report: Report): void => {
  if (block.loadPath?.kind !== 'beam') {
    return;
  }
  if (!registry.blockMaterials.get(block.material)?.structural) {
    report('blocks', block.id, '.loadPath', 'beams require a structural material');
  }
  if (!isFullCube(block)) {
    report('blocks', block.id, '.loadPath', 'beams require solid bodies and no other shape');
  }
};

const checkBlockShape = (registry: Registry, block: BlockDef, report: Report): void => {
  checkBeamShape(registry, block, report);
  if (block.loadPath?.kind === 'strut' && !block.strut) {
    report('blocks', block.id, '.loadPath', 'strut load paths require a strut shape');
  }
  if (block.strut) {
    const opposite = { '+x': '-x', '-x': '+x', '+z': '-z', '-z': '+z' } as const;
    if (!registry.blockMaterials.get(block.material)?.structural) {
      report('blocks', block.id, '.strut', 'struts require a structural material');
    }
    const fall = block.fallsTo ?? registry.blockMaterials.get(block.material)?.fallsTo;
    if (!(fall && 'yields' in fall)) {
      report('blocks', block.id, '.fallsTo', 'struts must fall to yields');
    }
    if (
      block.loadPath?.kind !== 'strut' ||
      block.loadPath.bearing !== opposite[block.strut.rise] ||
      !block.solid ||
      block.opaque !== false ||
      block.wireMesh ||
      block.fencePosts ||
      block.liquid
    ) {
      report(
        'blocks',
        block.id,
        '.strut',
        'struts need their diagonal bearing, solid bodies, open sight and no other shape',
      );
    }
  }
};

/** A vessel dips into a surface that shows: a medium that neither stops the body nor sight, with nothing drawn in it. */
const checkCollectsLiquid = (registry: Registry, block: BlockDef, report: Report): void => {
  const liquid = block.collectsLiquid;
  if (liquid === undefined) {
    return;
  }
  const path = '.collectsLiquid';
  if (!registry.liquids.has(liquid)) {
    report('blocks', block.id, path, `no liquid "${liquid}"`);
  }
  if (!block.liquid || block.solid || (block.opaque ?? block.solid) || block.wireMesh || block.fencePosts) {
    report('blocks', block.id, path, 'only a see-through, passable liquid medium with no other shape can be collected');
  }
};

/** A ramp reaches past its chunk only as far as the mesher's border, so an edit dirties no more chunks than a cube does. */
const checkRampLength = (block: BlockDef, report: Report): void => {
  const length = block.rampLength ?? 0;
  if (length > MESH_REACH) {
    report('blocks', block.id, '.rampLength', `ramp lengths reach at most ${MESH_REACH} cells, the mesh border`);
  }
  if (length > 0 && !isFullCube(block)) {
    report('blocks', block.id, '.rampLength', 'ramps require solid bodies and no other shape');
  }
  const [eases, stated] = [length > 0, block.slopesFrom !== undefined];
  if (eases !== stated) {
    report('blocks', block.id, '.slopesFrom', 'a block states whose slopes it takes exactly when it has a ramp length');
  }
};

const checkBlockBurnResult = (registry: Registry, block: BlockDef, report: Report): void => {
  const burn = registry.blockMaterials.get(block.material)?.flammability;
  if ((block.strut || block.loadPath?.kind === 'beam') && burn && !block.burnsTo) {
    report('blocks', block.id, '.burnsTo', 'flammable members need a burn result');
  }
  if (block.burnsTo) {
    if (!burn) {
      report('blocks', block.id, '.burnsTo', 'burn overrides require a flammable material');
    }
    const result = registry.blocks[registry.blockIds.get(block.burnsTo) ?? -1];
    if (
      !result?.solid ||
      registry.blockMaterials.get(result.material)?.span !== 0 ||
      result.strut?.rise !== block.strut?.rise ||
      (block.loadPath?.kind === 'beam' && result.loadPath !== undefined)
    ) {
      report(
        'blocks',
        block.id,
        '.burnsTo',
        'burn-out must preserve strut orientation, discard beam orientation and use a solid zero-span material so char cannot bridge unsupported gaps',
      );
    }
  }
};

/** The blocks something in content can put into the world again once it is gone. */
const remadeBlocks = (registry: Registry): ReadonlySet<string> =>
  new Set([
    ...[...registry.recipes.values()].flatMap((recipe) => ('block' in recipe.result ? placedBlockIds(recipe) : [])),
    ...[...registry.blocks, ...registry.blockMaterials.values()].flatMap(({ fallsTo }) =>
      fallsTo && 'block' in fallsTo ? [fallsTo.block] : [],
    ),
    ...registry.blocks.flatMap(({ burnsTo }) => (burnsTo ? [burnsTo] : [])),
    ...[...registry.blockMaterials.values()].flatMap(({ flammability }) =>
      flammability ? [flammability.burnsTo] : [],
    ),
  ]);

/** A job pays its items where it ends, and a paper map is made only with the coverage of where it is found. */
const PAPER_MAP_YIELD = 'a paper map is drawn for where it is found, so no job can give one';

const checkFellOutputs = (
  registry: Registry,
  shapes: NonNullable<Registry['blocks'][number]['fell']>['shapes'],
  issue: (path: string, message: string) => void,
): void => {
  for (const [shape, { outputs }] of Object.entries(shapes)) {
    outputs.forEach(({ item }, index) => {
      const path = `.shapes.${shape}.outputs[${index}].item`;
      if (!registry.items.has(item)) {
        issue(path, `no item "${item}"`);
      }
      if (registry.items.get(item)?.paperMap) {
        issue(path, PAPER_MAP_YIELD);
      }
      if (outputs.findIndex((other) => other.item === item) !== index) {
        issue(path, `"${item}" is listed twice`);
      }
    });
  }
};

/** A quality a fell asks for needs a name to refuse it by, and some tool that gives it. */
const checkFellQualities = (
  registry: Registry,
  qualities: NonNullable<Registry['blocks'][number]['fell']>['qualities'],
  issue: (path: string, message: string) => void,
): void => {
  for (const [quality, level] of Object.entries(qualities)) {
    if (!registry.toolQualities.has(quality)) {
      issue(`.qualities.${quality}`, `no toolQualities entry names "${quality}"`);
    }
    if (![...registry.items.values()].some((item) => (item.tool?.qualities[quality] ?? 0) >= level)) {
      issue(`.qualities.${quality}`, `no tool gives "${quality}" at level ${level}`);
    }
  }
};

/** A tree is felled once: only a planted trunk declares it, and nothing makes that block again. */
const checkFelling = (registry: Registry, report: Report): void => {
  const declared = registry.blocks.filter(({ fell }) => fell);
  if (declared.length === 0) {
    return;
  }
  const planted = new Set([...registry.siteGeneration.values()].map(({ palette }) => palette.trees.trunk));
  const remade = remadeBlocks(registry);
  const rubble = rubbleBlockIds(registry);
  for (const { id, tree, solid, fell } of declared) {
    const issue = (path: string, message: string): void => report('blocks', id, `.fell${path}`, message);
    if (!(tree === 'trunk' && solid && planted.has(id))) {
      issue('', 'only the solid trunk block that trees are planted with is felled');
    }
    if (remade.has(id) || rubble.has(id)) {
      issue('', 'a felled trunk block can be neither rubble nor made again');
    }
    if (!claimed(registry.supportTuning, 'support')) {
      issue('', 'naming a tree needs support tuning');
    }
    checkFellQualities(registry, fell!.qualities, issue);
    checkFellOutputs(registry, fell!.shapes, issue);
  }
};

type Stamp = readonly [section: ContentSection, id: string, path: string, block: string];

/** The blocks a building's own template or assembly lays, its way and stairs included. */
const buildingStamps = (registry: Registry): Stamp[] => [
  ...[...registry.templates.values()].flatMap((template) =>
    Object.entries(template.palette).flatMap(([char, entry]): Stamp[] =>
      typeof entry === 'string' ? [['templates', template.id, `.palette["${char}"]`, entry]] : [],
    ),
  ),
  ...[...registry.mapStyles.values()].flatMap((style) =>
    Object.entries(style.bindings).map(
      ([name, { block }]): Stamp => ['mapStyles', style.id, `.bindings.${name}.block`, block],
    ),
  ),
  ...(['templates', 'mapAssemblies'] as const).flatMap((section) =>
    [...registry[section].values()].flatMap(({ id, access }): Stamp[] => [
      ...(access?.approach ? [[section, id, '.access.approach.surface', access.approach.surface] as const] : []),
      ...(access?.stairs ?? []).map(({ block }, i): Stamp => [section, id, `.access.stairs[${i}].block`, block]),
    ]),
  ),
];

/** The blocks a site lays on its ground by plan: ways, floors, walls and the ground palette. */
const siteStamps = (registry: Registry): Stamp[] => [
  ...[...registry.roadProfiles.values()].map(({ id, surface }): Stamp => ['roadProfiles', id, '.surface', surface]),
  ...[...registry.layouts.values()].flatMap(({ id, tracks, paving, showroom }): Stamp[] => [
    ...tracks.map(({ surface }, i): Stamp => ['layouts', id, `.tracks[${i}].surface`, surface]),
    ...(paving ?? []).map(({ surface }, i): Stamp => ['layouts', id, `.paving[${i}].surface`, surface]),
    ...(showroom?.catalogue ? [['layouts', id, '.showroom.catalogue.floor', showroom.catalogue.floor] as const] : []),
  ]),
  ...[...registry.scenarios.values()].flatMap((scenario): Stamp[] => {
    if ('asks' in scenario) {
      return scenario.asks.flatMap((ask, i): Stamp[] =>
        ask.kind === 'compound' && ask.paving
          ? [['scenarios', scenario.id, `.asks[${i}].paving.surface`, ask.paving.surface]]
          : [],
      );
    }
    const { perimeter } = scenario.city;
    return perimeter
      ? [
          ['scenarios', scenario.id, '.city.perimeter.block', perimeter.block],
          ...(perimeter.wire
            ? [['scenarios', scenario.id, '.city.perimeter.wire.block', perimeter.wire.block] as const]
            : []),
        ]
      : [];
  }),
  ...[...registry.siteGeneration.values()].flatMap(({ id, palette }): Stamp[] => {
    const { terrain, trees, ...single } = palette;
    return Object.entries({ ...terrain, ...trees, ...single }).map(
      ([key, block]): Stamp => ['siteGeneration', id, `.palette.${key}`, block],
    );
  }),
];

/** The deposits some ground cover puts down: what a mix or a covered region surfaces and can be dug. */
const coverDeposits = (registry: Registry): ReadonlySet<string> => {
  const profiles = claimed(registry.siteGeneration, 'authoredSite')?.vegetation.regionProfiles ?? {};
  const surfaces = new Set(Object.values(profiles).flatMap(profileSurfaces));
  return new Set(registry.blocks.flatMap(({ id, dig }) => (dig && surfaces.has(id) ? [id] : [])));
};

/** A deposit is dug once: nothing makes its block again, and it is no other kind of work. */
const checkDigging = (registry: Registry, report: Report): void => {
  // A deposit of the cover is a natural find, and a stamped cell is never dug, so laying one would only look diggable.
  const natural = coverDeposits(registry);
  for (const [section, id, path, block] of [...buildingStamps(registry), ...siteStamps(registry)]) {
    if (natural.has(block)) {
      report(section, id, path, `"${block}" is a deposit of the ground cover, which nothing else lays`);
    }
  }
  const remade = remadeBlocks(registry);
  const rubble = rubbleBlockIds(registry);
  for (const { id, solid, fell, dig } of registry.blocks) {
    if (!dig) {
      continue;
    }
    const issue = (path: string, message: string): void => report('blocks', id, `.dig${path}`, message);
    if (!solid) {
      issue('', 'only solid ground is dug');
    }
    if (fell || remade.has(id) || rubble.has(id)) {
      issue('', 'a dug block can be neither felled, rubble nor made again');
    }
    const missing = dig.outputs.filter(({ item }) => !registry.items.has(item));
    dig.outputs.forEach(({ item }, index) => {
      const path = `.outputs[${index}].item`;
      if (!registry.items.has(item)) {
        issue(path, `no item "${item}"`);
      }
      if (registry.items.get(item)?.paperMap) {
        issue(path, PAPER_MAP_YIELD);
      }
      if (dig.outputs.findIndex((other) => other.item === item) !== index) {
        issue(path, `"${item}" is listed twice`);
      }
    });
    if (missing.length === 0 && !fitsOnePile(registry, dig.outputs)) {
      issue('.outputs', 'what one dig gives must lie in one pile');
    }
  }
};

const checkBlockMaterials = (registry: Registry, report: Report): void => {
  checkFelling(registry, report);
  checkDigging(registry, report);
  checkBurnResults(registry, report);
  checkBlowSounds(registry, report, 'blockMaterials');
  for (const block of registry.blocks.slice(1)) {
    checkBlockShape(registry, block, report);
    checkCollectsLiquid(registry, block, report);
    checkRampLength(block, report);
    checkBlockBurnResult(registry, block, report);
    if (block.fallsTo) {
      checkFallResult(registry, report, { section: 'blocks', id: block.id, result: block.fallsTo });
    }
    if (!registry.blockMaterials.has(block.material)) {
      report('blocks', block.id, '.material', `no block material "${block.material}"`);
    }
  }
  for (const material of registry.blockMaterials.values()) {
    checkFallResult(registry, report, { section: 'blockMaterials', id: material.id, result: material.fallsTo });
    if (material.breakable && material.rubble.length === 0) {
      report('blockMaterials', material.id, '.rubble', 'breakable materials need a yield');
    }
    material.rubble.forEach(({ item }, i) => {
      if (!registry.items.has(item)) {
        report('blockMaterials', material.id, `.rubble[${i}].item`, `no item "${item}"`);
      }
    });
  }
};

/**
 * Every attribute content names must be one the stack defines. A stack that defines none reads every attribute as
 * average, as a stack without skills trains none, so a pack tested alone needs no vocabulary of its own.
 */
const checkAttributeNames = (registry: Registry, report: Report): void => {
  if (registry.attributes.size === 0) {
    return;
  }
  const named = (section: ContentSection, id: string, path: string, attributes: object | undefined): void => {
    for (const attribute of Object.keys(attributes ?? {})) {
      if (!registry.attributes.has(attribute)) {
        report(section, id, `${path}.${attribute}`, `no attribute "${attribute}"`);
      }
    }
  };
  for (const tuning of registry.inventory.values()) {
    named('inventory', tuning.id, '.handling.attributes', tuning.handling.attributes);
    named('inventory', tuning.id, '.furnitureMove.lift.attributes', tuning.furnitureMove.lift.attributes);
  }
  for (const tuning of registry.body.values()) {
    named('body', tuning.id, '.pain.attributes.knockoutAt', tuning.pain.attributes?.knockoutAt);
  }
  for (const kind of registry.damageKinds.values()) {
    named('damageKinds', kind.id, '.attributes.damage', kind.attributes?.damage);
    named('damageKinds', kind.id, '.attributes.impulse', kind.attributes?.impulse);
  }
  for (const tuning of registry.player.values()) {
    named('player', tuning.id, '.stanceChange.attributes', tuning.stanceChange.attributes);
    named('player', tuning.id, '.movement.attributes', tuning.movement.attributes);
    named('player', tuning.id, '.jumpEffects.attributes', tuning.jumpEffects?.attributes);
    named('player', tuning.id, '.ledge.speedEffects.attributes', tuning.ledge.speedEffects?.attributes);
    named('player', tuning.id, '.ledge.effortEffects.attributes', tuning.ledge.effortEffects?.attributes);
  }
  for (const progression of registry.skillProgression.values()) {
    named('skillProgression', progression.id, '.attributes.practice', progression.attributes?.practice);
  }
  for (const pool of registry.pools.values()) {
    named('pools', pool.id, '.attributes.maximum', pool.attributes?.maximum);
    named('pools', pool.id, '.attributes.recovery', pool.attributes?.recovery);
  }
  for (const actor of registry.actors.values()) {
    named('actors', actor.id, '.attributes', actor.attributes);
    named('actors', actor.id, '.speed.attributes', actor.speed.attributes);
  }
  for (const item of registry.items.values()) {
    item.modifiers?.forEach(({ attribute }, index) => {
      if (attribute !== undefined && !registry.attributes.has(attribute)) {
        report('items', item.id, `.modifiers[${index}].attribute`, `no attribute "${attribute}"`);
      }
    });
  }
};

/** An ability names the rule it casts and the pool it draws on; an item names the ability it casts. */
const checkAbilities = (registry: Registry, report: Report): void => {
  for (const body of registry.body.values()) {
    if (!registry.pools.has(body.resources.exertion)) {
      report('body', body.id, '.resources.exertion', `no pool "${body.resources.exertion}"`);
    }
  }
  for (const ability of registry.abilities.values()) {
    if (!registry.rules.has(ability.rule)) {
      report('abilities', ability.id, '.rule', `no rule "${ability.rule}"`);
    }
    if (!registry.pools.has(ability.cost.pool)) {
      report('abilities', ability.id, '.cost.pool', `no pool "${ability.cost.pool}"`);
    }
  }
  for (const item of registry.items.values()) {
    if (item.casting && !registry.abilities.has(item.casting.ability)) {
      report('items', item.id, '.casting.ability', `no ability "${item.casting.ability}"`);
    }
  }
};

/** A check of one thing in a registry, computed again only where a selection changed what it reads. */
type Reused = (id: string, check: (reading: Registry, note: Report) => void) => void;

// Sites and starts are checked row by row, so a selection that adds one walks that one and the rows it touches.
const checkSites = (registry: Registry, reused: Reused): void => {
  for (const id of registry.layouts.keys()) {
    reused(`checkLayoutReferences:${id}`, (reading, note) =>
      checkLayoutReferences(reading.layouts.get(id)!, reading, note),
    );
  }
  for (const id of registry.scenarios.keys()) {
    reused(`checkScenarios:${id}`, (reading, note) => checkScenario(reading, reading.scenarios.get(id)!, note));
  }
};

const checkStarts = (registry: Registry, reused: Reused): void => {
  const rivals = rivalDefaultStarts(registry);
  for (const startId of registry.starts.keys()) {
    const rival = rivals.has(startId);
    reused(`checkStarts:${startId}:${rival}`, (reading, note) => {
      for (const { section, id, path, message } of startRowIssues(reading, reading.starts.get(startId)!, rival)) {
        note(section ?? 'starts', id, path, message);
      }
    });
  }
};

const referenceIssues = (registry: Registry, origins: Map<string, Origin>, reuse?: AuthoringReuse): ContentIssue[] => {
  const issues: ContentIssue[] = [];
  const report: Report = (section, id, path, message) => {
    const [key, rest] =
      typeof path === 'string' ? [`${section}:${id}`, path] : [elementOriginKey(section, id, path), path.path];
    const origin = origins.get(key)!;
    issues.push({ source: origin.source, path: `${origin.path}${rest}`, message });
  };
  const reusedValue = <T>(id: string, check: (reading: Registry, note: Report) => T): T => {
    if (!reuse) {
      return check(registry, report);
    }
    const { reports, value } = reuse.run(registry, id, (reading) => {
      const noted: Parameters<Report>[] = [];
      const result = check(reading, (...args) => noted.push(args));
      return { reports: noted, value: result };
    });
    for (const args of reports) {
      report(...args);
    }
    return value;
  };
  // The dearest checks are reused across selections that read alike; see `AuthoringReuse`.
  const reused: Reused = (id, check) => {
    reusedValue(id, (reading, note) => {
      check(reading, note);
    });
  };
  for (const issue of itemPresentationIssues(registry)) {
    report(issue.section, issue.id, '.itemPresentation', issue.message);
  }
  checkCamoBlocks(registry, report);
  checkPatternSettings(registry, report);
  checkSoftEdges(registry, report);
  checkBlockFootsteps(registry, report);
  checkFootstepSounds(registry, report);
  checkFootstepCoverage(registry, report);
  checkDropSounds(registry, report);
  checkBlockMaterials(registry, report);
  for (const block of registry.blocks) {
    for (const [gait, event] of Object.entries(block.rustle ?? {})) {
      const sound = registry.sounds.get(event);
      if (!sound) {
        report('blocks', block.id, `.rustle.${gait}`, `no sound "${event}"`);
      } else if (!sound.noise.enabled) {
        report('blocks', block.id, `.rustle.${gait}`, `rustle sound "${event}" must emit noise`);
      }
    }
  }
  checkWearSlots(registry, report);
  const hasInvalidFitted = reusedValue('checkItems', checkItems);
  checkActorOutfits(registry, report);
  checkBuoyancyClaims(registry, report);
  checkModelPartItems(registry, report);
  checkModelPieces(registry, report);
  checkFigures(registry, report);
  checkPlayerClearance(registry, report);
  checkHeldHands(registry, report);
  checkLoot(registry, report);
  checkItemEconomyRows(registry, report);
  checkMilitaryLoot(registry, report);
  checkFurniture(registry, report);
  checkTemplates(registry, report);
  checkSpawnWindows(registry, report);
  checkSiteGeneration(registry, report);
  for (const issue of [...aftermathIssues(registry), ...mapKitIssues(registry, reuse)]) {
    report(issue.section, issue.id, issue.path, issue.message);
  }
  checkKeys(registry, report);
  checkActors(registry, report);
  checkActorFigures(registry, report);
  checkGoreChunkModels(registry, report);
  checkDamageKinds(registry, report);
  checkRecipes(registry, report, hasInvalidFitted);
  checkSkillAndUiReferences(registry, report);
  checkHeartbeatSounds(registry, report);
  checkActionSounds(registry, report);
  checkPowerDevices(registry, report);
  checkCatalogueRows(registry, report);
  checkSites(registry, reused);
  checkCoverSurfaces(registry, report);
  checkCoverProfileReferences(registry, report);
  checkAbilities(registry, report);
  checkStarts(registry, reused);
  checkAttributeNames(registry, report);
  for (const { section, id, path, message } of cityBenchmarkIssues(registry)) {
    report(section, id, path, message);
  }
  for (const { section, id, path, message } of vehicleContentIssues(registry)) {
    report(section, id, path, message);
  }
  for (const { section, id, path, message } of housingContentIssues(registry)) {
    report(section, id, path, message);
  }
  return issues;
};

const checkGoreChunkModels = (registry: Registry, report: Report): void => {
  for (const graphics of registry.graphics.values()) {
    for (const [index, model] of (graphics.gore.chunks?.models ?? []).entries()) {
      if (!registry.models.has(model)) {
        report('graphics', graphics.id, `.gore.chunks.models[${index}]`, `no model "${model}"`);
      }
    }
  }
};

const checkShock = (registry: Registry, report: Report, device: PowerDeviceDef): void => {
  const shock = device.kind === 'consumer' ? device.shock : undefined;
  if (shock && !registry.sounds.has(shock.sound)) {
    report('powerDevices', device.id, '.shock.sound', `no sound event "${shock.sound}"`);
  }
  if (shock && !registry.damageKinds.has(shock.kind)) {
    report('powerDevices', device.id, '.shock.kind', `no damage kind "${shock.kind}"`);
  }
};

const checkPowerDevices = (registry: Registry, report: Report): void => {
  for (const device of registry.powerDevices.values()) {
    const liquid = device.kind === 'generator' ? device.tank?.liquid : undefined;
    if (liquid !== undefined && !registry.liquids.has(liquid)) {
      report('powerDevices', device.id, '.tank.liquid', `no liquid "${liquid}"`);
    }
    const sound = 'hum' in device ? device.hum?.sound : undefined;
    if (sound !== undefined && !registry.sounds.has(sound)) {
      report('powerDevices', device.id, '.hum.sound', `no sound event "${sound}"`);
    }
    checkShock(registry, report, device);
  }
};

const checkActionSounds = (registry: Registry, report: Report): void => {
  const selected = (section: ContentSection, id: string, path: string, sound: string | undefined): void => {
    if (sound !== undefined && !registry.sounds.has(sound)) {
      report(section, id, path, `no sound event "${sound}"`);
    }
  };
  const group = (section: ContentSection, id: string, path: string, sounds: Record<string, string>): void => {
    for (const [field, sound] of Object.entries(sounds)) {
      selected(section, id, `${path}.${field}`, sound);
    }
  };
  const checkCrunch = (id: string, event: string): void => {
    const crunch = registry.sounds.get(event);
    if (!crunch?.noise.enabled || crunch.minIntervalSimSeconds !== 0 || crunch.gain <= 0) {
      report('body', id, '.sharpGround.crunch', 'needs an audible noise event without an admission interval');
    }
  };
  for (const body of registry.body.values()) {
    const { hurt, block, breath, strain, landing, continuousDamage } = body.sounds;
    group('body', body.id, '.sounds', { strain, landing });
    checkCrunch(body.id, body.sharpGround.crunch);
    group('body', body.id, '.sounds.continuousDamage', { event: continuousDamage.event });
    group('body', body.id, '.sounds.hurt', { light: hurt.light, heavy: hurt.heavy });
    group('body', body.id, '.sounds.block', block);
    group('body', body.id, '.sounds.breath', breath);
  }
  for (const furniture of registry.furniture.values()) {
    if (furniture.moveSounds) {
      group('furniture', furniture.id, '.moveSounds', furniture.moveSounds);
    }
    if (furniture.door) {
      selected('furniture', furniture.id, '.door.openSound', furniture.door.openSound);
      selected('furniture', furniture.id, '.door.closeSound', furniture.door.closeSound);
      selected('furniture', furniture.id, '.door.blockedCloseSound', furniture.door.blockedCloseSound);
    }
    if (furniture.window) {
      selected('furniture', furniture.id, '.window.impactSound', furniture.window.impactSound);
      selected('furniture', furniture.id, '.window.shatterSound', furniture.window.shatterSound);
    }
    selected('furniture', furniture.id, '.container.takeSound', furniture.container?.takeSound);
  }
  for (const item of registry.items.values()) {
    const opening = item.vehicle?.opening;
    if (opening) {
      selected('items', item.id, '.vehicle.opening.openSound', opening.openSound);
      selected('items', item.id, '.vehicle.opening.closeSound', opening.closeSound);
    }
  }
  for (const meleeClass of registry.meleeClasses.values()) {
    if (meleeClass.unarmed) {
      const { swingSound, hitSound } = meleeClass.unarmed;
      group('meleeClasses', meleeClass.id, '.unarmed', { swingSound, hitSound });
    }
  }
  const checkCableSounds = ({ id, cable, remote }: ItemDef): void => {
    if (cable) {
      const { plugSound, unplugSound, snapSound } = cable;
      group('items', id, '.cable', { plugSound, unplugSound, snapSound });
    }
    if (remote) {
      const { clickSound, relaySound } = remote;
      group('items', id, '.remote', { clickSound, relaySound });
    }
  };
  const checkItem = (item: ItemDef): void => {
    selected('items', item.id, '.container.takeSound', item.container?.takeSound);
    selected('items', item.id, '.explosive.sound', item.explosive?.sound);
    checkCableSounds(item);
    if (item.ammo) {
      const { loadSound, stripSound } = item.ammo;
      group('items', item.id, '.ammo', { loadSound, stripSound });
    }
    const { firearm } = item;
    if (!firearm) {
      return;
    }
    const needed = {
      rackSound: !(firearm.bolt || firearm.revolver),
      rackForwardSound: firearm.pump,
      caseDropSound: firearm.pump,
      roundInsertSound: firearm.roundLoadSimSeconds !== undefined,
    };
    for (const field of ['rackSound', 'rackForwardSound', 'roundInsertSound', 'caseDropSound'] as const) {
      selected('items', item.id, `.firearm.${field}`, firearm[field]);
      if (needed[field] && firearm[field] === undefined) {
        report('items', item.id, `.firearm.${field}`, 'missing sound selection for this firearm action');
      }
    }
    if (firearm.revolver) {
      group('items', item.id, '.firearm.revolver.sounds', firearm.revolver.sounds);
    }
    selected('items', item.id, '.firearm.handling.magazine.changeSound', firearm.handling.magazine?.changeSound);
  };
  for (const item of registry.items.values()) {
    checkItem(item);
  }
};

export const requiredContentIssues = (registry: Registry): ContentIssue[] => {
  const issues: ContentIssue[] = capabilityIssues(registry);
  if ([...registry.items.values()].filter((item) => item.workInProgress).length !== 1) {
    issues.push({
      source: 'core content',
      path: 'items',
      message: 'expected exactly one work-in-progress item definition',
    });
  }
  if (registry.dayCycle === undefined) {
    issues.push({ source: 'core content', path: 'dayCycle', message: 'missing required day cycle' });
  }
  return issues;
};

/** Authoring checks computed over one registry, reused over another wherever they read alike; see `authoringIssues`. */
export type AuthoringReuse = RegistryReadMemo;
export const authoringReuse = (): AuthoringReuse => new RegistryReadMemo();

/**
 * Checks only an author needs: nothing the game reads depends on them, so the registry build, which every load, test
 * and bundle stamp pays for, skips them and `validate` runs them. A run that checks several selections passes one
 * `reuse` to each, so a check is walked again only where a selection changed what it reads.
 */
export const authoringIssues = (registry: Registry, { reuse }: { reuse?: AuthoringReuse } = {}): ContentIssue[] => {
  const reused = <T>(id: string, check: (reading: Registry) => T): T =>
    reuse ? reuse.run(registry, id, check) : check(registry);
  return [
    ...[...registry.templates.keys()].flatMap((templateId) =>
      reused(`templateFit:${templateId}`, (reading) =>
        templateFitIssues(reading, [reading.templates.get(templateId)!]),
      ),
    ),
    ...mapKitFitIssues(registry, reuse),
    ...reused('scenarioFit', (reading) =>
      [...reading.scenarios.values()].flatMap((scenario) =>
        scenario.kind === 'assembledCity'
          ? scenarioFitIssues(reading, scenario).map(([path, message]) => ({
              section: 'scenarios' as const,
              id: scenario.id,
              path,
              message,
            }))
          : [],
      ),
    ),
    ...reused('excludedPoolChoice', excludedPoolChoiceIssues),
    ...reused('reversibleFamilies', reversibleFamilyIssues),
    ...buildingBriefIssues(registry, reuse),
  ].map(({ section, id, path, message }) => {
    const origin = registry.contentOrigins.get(`${section}:${id}`)!;
    return { source: origin.source, path: `${origin.path}${path}`, message };
  });
};

/**
 * Merges content files in order into a registry. A file with a shape issue is
 * skipped. Unless a matching build stamp already proves this unmodified input,
 * references are checked; files with a broken reference or a patch that cannot apply are
 * dropped and the rest merged again until what's left is consistent.
 */
export const buildRegistry = (
  sources: readonly ContentSource[],
  {
    bundle,
    modsSelected = false,
    reuse,
    parsed: shared,
  }: {
    bundle?: BundleAdmission | undefined;
    modsSelected?: boolean;
    reuse?: AuthoringReuse;
    parsed?: ParsedFiles;
  } = {},
): {
  registry: Registry;
  issues: ContentIssue[];
  /** Winning origins, including ordered overrides and whole-file removal. */
  origins: ReadonlyMap<string, Origin>;
} => {
  const trusted = !modsSelected && bundle?.matches(sources) === true;
  const issues: ContentIssue[] = [];
  let files: { source: string; file: ContentFile }[] = [];
  for (const src of sources) {
    const parsed = sharedParse(src, shared);
    appendAll(issues, parsed.issues);
    if (parsed.issues.length === 0 && parsed.file) {
      files.push({ source: src.source, file: parsed.file });
    }
  }
  for (;;) {
    const { registry, origins, issues: patchIssues } = merge(files);
    const conflicts = capabilityIssues(registry, false);
    if (conflicts.length > 0) {
      appendAll(issues, patchIssues);
      appendAll(issues, conflicts);
      return { registry, issues, origins };
    }
    const broken: ContentIssue[] = [];
    appendAll(broken, patchIssues);
    appendAll(broken, castRuleIssues(registry));
    appendAll(broken, abilityIssues(registry));
    if (!trusted) {
      appendAll(broken, referenceIssues(registry, origins, reuse));
    }
    if (broken.length === 0) {
      return { registry, issues, origins };
    }
    appendAll(issues, broken);
    const bad = new Set(broken.map((i) => i.source));
    files = files.filter((f) => !bad.has(f.source));
  }
};

/** Looks up a block's runtime id, failing loudly if content doesn't define it. */
export const blockId = (registry: Registry, id: string): number => {
  const n = registry.blockIds.get(id);
  if (n === undefined) {
    throw new Error(`content does not define block "${id}"`);
  }
  return n;
};

/** The display name of what a repair recipe mends: the furniture, the terrain block, or the result item. */
export const repairTargetName = (registry: Registry, recipe: RecipeDef): string => {
  if (recipe.repair?.entity) {
    return registry.furniture.get(recipe.repair.entity)!.name;
  }
  if (recipe.repair?.block) {
    return registry.blocks[blockId(registry, recipe.repair.block)]!.name;
  }
  if ('block' in recipe.result) {
    return registry.blocks[blockId(registry, recipe.result.block)]!.name;
  }
  if ('entity' in recipe.result) {
    return registry.furniture.get(recipe.result.entity)!.name;
  }
  if ('boarding' in recipe.result) {
    return registry.boardings.get(recipe.result.boarding)!.name;
  }
  return registry.items.get(recipe.result.item)!.name;
};

/** RGB bytes per runtime block id, for the mesher. */
export const blockColors = (registry: Registry): Uint8Array => {
  const out = new Uint8Array(registry.blocks.length * 3);
  registry.blocks.forEach((b, i) => {
    const n = Number.parseInt(b.color.slice(1), 16);
    out[i * 3] = (n >> 16) & 255;
    out[i * 3 + 1] = (n >> 8) & 255;
    out[i * 3 + 2] = n & 255;
  });
  return out;
};

function checkCoverSurfaces(registry: Registry, report: Report) {
  for (const entry of registry.siteGeneration.values()) {
    for (const [id, { surface }] of Object.entries(entry.vegetation.regionProfiles)) {
      if (surface === undefined) {
        continue;
      }
      const block = registry.blockIds.get(surface);
      if (block === undefined || !registry.blocks[block]!.solid) {
        report('siteGeneration', entry.id, `.vegetation.regionProfiles.${id}.surface`, `no solid block "${surface}"`);
      }
    }
  }
}

function checkCoverProfileReferences(registry: Registry, report: Report) {
  const coverProfiles = claimed(registry.siteGeneration, 'authoredSite')?.vegetation.regionProfiles;
  for (const [section, definitions] of [
    ['layouts', registry.layouts],
    ['scenarios', registry.scenarios],
  ] as const) {
    for (const definition of definitions.values()) {
      if ('woodlands' in definition) {
        definition.woodlands.forEach((region, index) => {
          if (!(coverProfiles && Object.hasOwn(coverProfiles, region.profile))) {
            report(section, definition.id, `.woodlands[${index}].profile`, `no cover profile "${region.profile}"`);
          }
        });
      }
      if ('cover' in definition) {
        definition.cover?.rules.forEach((rule, index) => {
          rule.classes.forEach((profile, at) => {
            if (!(coverProfiles && Object.hasOwn(coverProfiles, profile))) {
              report(section, definition.id, `.cover.rules[${index}].classes[${at}]`, `no cover profile "${profile}"`);
            }
          });
        });
      }
    }
  }
}
