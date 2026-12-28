import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  type AuthoringReuse,
  actorFigureFileIssues,
  assetFileIssues,
  authoringIssues,
  authoringReuse,
  buildRegistry,
  buildStaticIndex,
  type CapabilityDiagnostic,
  CONTENT_SECTION_KEYS,
  CONTENT_SECTIONS,
  type ContentIssue,
  type ContentSource,
  checkCatalogueReachability,
  checkHoldoutStructuralFloor,
  checkHoldoutZeroBook,
  checkSourceSinkLints,
  checkStartReachability,
  cursorFileIssues,
  fontFileIssues,
  MANIFEST_PATH,
  modelFileIssues,
  modelPresentationAssetIssues,
  type ParsedFiles,
  parsedFiles,
  type Registry,
  reachabilityStaticKey,
  recordReachabilityStaticReads,
  requiredContentIssues,
  type StartDef,
  type StaticReachabilityIndex,
  soundFileIssues,
  touchStaticIndexSections,
  validateManifest,
  wieldMotionFileIssues,
  withIndexRegistry,
} from '@skelly/engine/content';
import { bundledModCatalogueIssues } from '@skelly/engine/modCatalogue';
import { admitPacks, type PackInput, packStartIssues } from '@skelly/engine/packs';
import {
  declaredFileOwner,
  declaredFileReader,
  type PackSelection,
  readPackSelections,
} from '../../tools/readBundledPacks.ts';
import { EXTERNAL_ASSET_ROOT } from '../product/externalRoot.ts';
import { PRODUCT_ENTRY_PACK } from '../product/packSelection.ts';
import { controlIssues } from './controlIssues.ts';

const CATALOGUE = 'src/config/bundled-mods.json';

/**
 * What the selections of one run share. Every opt-in loads the defaults, so a document is read and parsed once, and a
 * check is computed again only where a selection changed what it reads. Nothing outlives the run: a cache on disk
 * could let an unvalidated bundle through.
 */
interface NonDebugBaseline {
  readonly registry: Registry;
  readonly packs: readonly PackSummary[];
  readonly cleanItems: ReadonlySet<string>;
  readonly expectedOverriddenOrphans: Map<string, ReadonlySet<string>>;
}

interface SharedChecks {
  readonly reuse: AuthoringReuse;
  readonly parsed: ParsedFiles;
  /** JSON documents by path, and models' embedded JSON by file. */
  readonly documents: Map<string, unknown>;
  readonly models: Map<string, unknown>;
  /**
   * Verified-clean non-debug production baselines keyed by non-debug pack set + fragments, used solely to compute the
   * exact set of unchanged items that lose their only sink when a `debugOnly` pack overrides specific production sites.
   */
  readonly nonDebugBaselines: Map<string, NonDebugBaseline>;
}

const sharedChecks = (): SharedChecks => ({
  reuse: authoringReuse(),
  parsed: parsedFiles(),
  documents: new Map(),
  models: new Map(),
  nonDebugBaselines: new Map(),
});

/** What `read` found under this key before; a read that throws is tried again. */
const once = (known: Map<string, unknown>, key: string, read: () => unknown): unknown => {
  if (!known.has(key)) {
    known.set(key, read());
  }
  return known.get(key);
};

const presentationAssetIssues = (
  registry: Registry,
  packFile: (contentFile: string, file: string) => string,
  models: Map<string, unknown>,
): ContentIssue[] =>
  [...registry.models.values()].flatMap((model) => {
    const origin = registry.modelOrigins.get(model.id)!;
    const file = packFile(origin.source, model.file);
    if (!existsSync(file)) {
      return [];
    }
    let messages: string[];
    try {
      const asset = once(models, file, () => {
        const bytes = readFileSync(file);
        return JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
      });
      messages = modelPresentationAssetIssues(model, asset as Parameters<typeof modelPresentationAssetIssues>[1]);
    } catch (error) {
      messages = [`cannot read model presentation: ${error instanceof Error ? error.message : String(error)}`];
    }
    return messages.map((message) => ({
      source: origin.source,
      path: origin.path,
      message,
    }));
  });

/** How a selection reads the files a content file's rows name, and which of its packs that content file belongs to. */
interface DeclaredFiles {
  readonly read: (contentFile: string, file: string) => Buffer;
  readonly ownerOf: (contentFile: string) => string | undefined;
}

/**
 * A row's issues with the files it names, read in Node from the files its pack declares. Parsing those files is dear
 * and the selections of a run name the same ones, so a row's check is reused wherever the registry reads alike.
 */
const rowFileIssues =
  (registry: Registry, { read, ownerOf }: DeclaredFiles, reuse: AuthoringReuse) =>
  (
    key: string,
    what: string,
    files: readonly string[],
    issuesOf: (reading: Registry, parse: (file: string) => unknown) => readonly { path: string; message: string }[],
  ): ContentIssue[] => {
    const origin = registry.contentOrigins.get(key)!;
    // The reuse sees only registry reads, so what else decides the result names the computation: the row's file names,
    // and the owning pack, which a selection without it cannot tell.
    const id = JSON.stringify([ownerOf(origin.source) ?? null, origin.source, key, ...files]);
    const found = reuse.run(registry, id, (reading) => {
      try {
        return issuesOf(reading, (file) => JSON.parse(read(origin.source, file).toString('utf8')));
      } catch (error) {
        return [
          { path: '', message: `cannot read ${what}: ${error instanceof Error ? error.message : String(error)}` },
        ];
      }
    });
    return found.map(({ path, message }) => ({ source: origin.source, path: origin.path + path, message }));
  };

/** Each figure row's body and clips; the browser never reads them. */
export const figureFileIssues = (registry: Registry, files: DeclaredFiles, reuse: AuthoringReuse): ContentIssue[] =>
  [...registry.actorFigures.values()].flatMap(({ id, body, clips }) =>
    rowFileIssues(registry, files, reuse)(`actorFigures:${id}`, 'figure files', [body, clips], (reading, parse) =>
      actorFigureFileIssues(reading, id, parse(body), parse(clips)),
    ),
  );

/** Each wield motions row's rig and clips. */
const wieldFileIssues = (registry: Registry, files: DeclaredFiles, reuse: AuthoringReuse): ContentIssue[] =>
  [...registry.wieldMotions.values()].flatMap(({ id, rig, clips }) =>
    rowFileIssues(registry, files, reuse)(`wieldMotions:${id}`, 'wield motion files', [rig, clips], (_, parse) =>
      wieldMotionFileIssues(parse(rig), parse(clips)),
    ),
  );

interface PackSummary {
  readonly source: string;
  readonly manifest: {
    readonly id: string;
    readonly dependencies: readonly string[];
    readonly debugOnly?: boolean | undefined;
  };
}

const HOLDOUT_PACK_ID = 'skelly.deadvox.scenario.holdout';
const ORIGIN_PATH_PREFIX = /^([a-zA-Z]+):([^.\0[]+)(.*)$/;
const DIAGNOSTIC_ORIGIN_SECTIONS: Readonly<Record<string, string>> = {
  recipe: 'recipes',
  recipes: 'recipes',
  item: 'items',
  items: 'items',
  entity: 'furniture',
  furniture: 'furniture',
  vehicle: 'vehicleBlueprints',
  vehicleBlueprints: 'vehicleBlueprints',
  liquid: 'liquids',
  liquids: 'liquids',
};

const formatFallbackDiagnosticPath = (basePath: string, diagPath: string): string => {
  if (diagPath.length === 0) {
    return basePath;
  }
  if (diagPath.startsWith('.') || diagPath.startsWith('[')) {
    return `${basePath}${diagPath}`;
  }
  const normalized = diagPath.replace(/[:\0]+/g, '.');
  return basePath.length > 0 ? `${basePath}.${normalized}` : normalized;
};

const packOfContent = (packs: readonly PackSummary[], source: string | undefined): PackSummary | undefined =>
  packs.find(({ source: root }) => source === root || source?.startsWith(`${root}/`));

/** Each start is diagnosed against the recipes its own pack's dependency closure offers, not the whole stack. */
const startRecipeScope = (registry: Registry, packs: readonly PackSummary[]) => {
  const closures = new Map<string, ReadonlySet<string>>();
  const closureOf = (id: string): ReadonlySet<string> => {
    const cached = closures.get(id);
    if (cached) {
      return cached;
    }
    const closure = new Set<string>([id]);
    for (const dependency of packs.find((pack) => pack.manifest.id === id)?.manifest.dependencies ?? []) {
      for (const reachable of closureOf(dependency)) {
        closure.add(reachable);
      }
    }
    closures.set(id, closure);
    return closure;
  };
  return (start: { id: string }): ReadonlySet<string> | undefined => {
    const owner = packOfContent(packs, registry.contentOrigins.get(`starts:${start.id}`)?.source)?.manifest.id;
    if (!owner) {
      // A start outside every pack is diagnosed against every recipe, as a directly supplied fragment is.
      return undefined;
    }
    const closure = closureOf(owner);
    return new Set(
      [...registry.recipes.keys()].filter((id) => {
        const pack = packOfContent(packs, registry.contentOrigins.get(`recipes:${id}`)?.source)?.manifest.id;
        return pack === undefined || closure.has(pack);
      }),
    );
  };
};

const isProductionStart = (registry: Registry, packs: readonly PackSummary[], start: StartDef): boolean => {
  if (start.debugOnly) {
    return false;
  }
  const startOwner = packOfContent(packs, registry.contentOrigins.get(`starts:${start.id}`)?.source);
  if (startOwner?.manifest.debugOnly) {
    return false;
  }
  if (registry.layouts.get(start.site)?.demo) {
    return false;
  }
  const siteOrigin =
    registry.contentOrigins.get(`layouts:${start.site}`) ?? registry.contentOrigins.get(`scenarios:${start.site}`);
  return !packOfContent(packs, siteOrigin?.source)?.manifest.debugOnly;
};

const overriddenProductionSites = (registry: Registry, packs: readonly PackSummary[]): string[] => {
  const sites = new Set<string>();
  for (const start of registry.starts.values()) {
    if (start.debugOnly || registry.layouts.get(start.site)?.demo) {
      continue;
    }
    const startOwner = packOfContent(packs, registry.contentOrigins.get(`starts:${start.id}`)?.source);
    if (startOwner?.manifest.debugOnly) {
      continue;
    }
    const siteOrigin =
      registry.contentOrigins.get(`layouts:${start.site}`) ?? registry.contentOrigins.get(`scenarios:${start.site}`);
    if (packOfContent(packs, siteOrigin?.source)?.manifest.debugOnly === true) {
      sites.add(start.site);
    }
  }
  return [...sites].sort();
};

const recipeScopeKey = (recipes: ReadonlySet<string> | undefined): string =>
  recipes === undefined ? '*' : [...recipes].sort().join(',');

const capabilityToContentIssue = (
  registry: Registry,
  fallbackOriginKey: string,
  diagnostic: CapabilityDiagnostic,
  prefix: string,
): ContentIssue => {
  const match = ORIGIN_PATH_PREFIX.exec(diagnostic.path);
  if (match) {
    const section = DIAGNOSTIC_ORIGIN_SECTIONS[match[1]!] ?? match[1]!;
    const origin = registry.contentOrigins.get(`${section}:${match[2]!}`);
    if (origin) {
      const tail = match[3]!;
      const suffix = tail.startsWith('.') || tail.startsWith('[') ? tail : '';
      return { source: origin.source, path: origin.path + suffix, message: `${prefix}${diagnostic.message}` };
    }
  }
  const fallback = registry.contentOrigins.get(fallbackOriginKey);
  return {
    source: fallback?.source ?? fallbackOriginKey,
    path: formatFallbackDiagnosticPath(fallback?.path ?? '', diagnostic.path),
    message: `${prefix}${diagnostic.message}`,
  };
};

interface ReachabilityRunContext {
  readonly registry: Registry;
  readonly packs: readonly PackSummary[];
  readonly write: (line: string) => void;
  readonly described: ReadonlySet<string>;
  readonly reuse: AuthoringReuse;
  readonly getIndex: () => StaticReachabilityIndex;
  readonly recipeScope: (start: { id: string }) => ReadonlySet<string> | undefined;
  readonly isNonDebugSelection?: boolean | undefined;
  readonly nonDebugBaseline?: (() => NonDebugBaseline | undefined) | undefined;
  readonly recordNonDebugBaseline?: ((baseline: NonDebugBaseline) => void) | undefined;
}

/**
 * Exact set of sites that stack-wide reachability reads for a demo or debug start: its own site plus every non-demo,
 * non-debug-only layout and non-debug-only scenario. Excluding `demo: true` layouts and debug-only fixture sites keeps
 * opt-in look packs from polluting unrelated demo starts and invalidating their cached reachability.
 */
const demoStartSites = (registry: Registry, packs: readonly PackSummary[], start: StartDef): string[] => {
  const sites = new Set<string>([start.site]);
  const anyReferenced = new Set<string>();
  const nonDebugReferenced = new Set<string>();
  for (const s of registry.starts.values()) {
    anyReferenced.add(s.site);
    if (
      !(s.debugOnly || packOfContent(packs, registry.contentOrigins.get(`starts:${s.id}`)?.source)?.manifest.debugOnly)
    ) {
      nonDebugReferenced.add(s.site);
    }
  }
  const isDebugOnlySite = (id: string, kind: 'layouts' | 'scenarios'): boolean => {
    const origin = registry.contentOrigins.get(`${kind}:${id}`);
    if (packOfContent(packs, origin?.source)?.manifest.debugOnly) {
      return true;
    }
    return anyReferenced.has(id) && !nonDebugReferenced.has(id);
  };
  for (const layout of registry.layouts.values()) {
    if (!(layout.demo || isDebugOnlySite(layout.id, 'layouts'))) {
      sites.add(layout.id);
    }
  }
  for (const id of registry.scenarios.keys()) {
    if (!isDebugOnlySite(id, 'scenarios')) {
      sites.add(id);
    }
  }
  return [...sites].sort(byCodeUnit);
};

const byCodeUnit = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

const checkSingleStartCapability = (ctx: ReachabilityRunContext, start: StartDef): ContentIssue[] => {
  const { registry, packs, write, described, reuse, getIndex, recipeScope } = ctx;
  const isProd = isProductionStart(registry, packs, start);
  const startOwner = packOfContent(packs, registry.contentOrigins.get(`starts:${start.id}`)?.source)?.manifest.id;
  const scenarioOwner = packOfContent(packs, registry.contentOrigins.get(`scenarios:${start.site}`)?.source)?.manifest
    .id;
  const isHoldout =
    isProd && start.id === 'holdout' && startOwner === HOLDOUT_PACK_ID && scenarioOwner === HOLDOUT_PACK_ID;
  const recipes = recipeScope(start);
  const selectedSites = isProd ? [start.site] : demoStartSites(registry, packs, start);
  const staticKey = reachabilityStaticKey(getIndex());
  const id = JSON.stringify([
    'startReachability',
    start.id,
    isProd ? start.site : selectedSites,
    isHoldout,
    recipeScopeKey(recipes),
    staticKey,
  ]);

  const summary = reuse.run(registry, id, (reading) => {
    const currentStart = reading.starts.get(start.id)!;
    const index = withIndexRegistry(getIndex(), reading);
    const reachable = checkStartReachability(reading, currentStart, {
      sites: new Set(selectedSites),
      ...(recipes === undefined ? {} : { recipes }),
      index,
      reuse,
      skipEconomySummary: true,
    });
    const lints = isHoldout
      ? checkSourceSinkLints(reading, reachable, { index, ...(recipes === undefined ? {} : { recipes }) })
      : [];
    recordReachabilityStaticReads(reading, {
      world: reachable.world,
      items: [...reachable.toolReachable, ...reachable.components],
      craftableEntities: reachable.craftableEntities,
      index,
    });
    return {
      issues: reachable.issues,
      unproven: reachable.unproven,
      lints,
      components: reachable.components,
      foundSize: reachable.found.size,
    };
  });

  if (!described.has(start.id)) {
    const eligible = [...registry.itemEconomy.values()].filter((row) => !row.notLoot).map((row) => row.id);
    const count = eligible.filter((itemId) => summary.components.has(itemId)).length;
    const unreachable = eligible.filter((itemId) => !summary.components.has(itemId)).sort(byCodeUnit);
    write(`Start "${start.id}": component closure ${summary.components.size} item types (${summary.foundSize} found)`);
    write(`Content count: ${count} reachable / ${eligible.length} defined eligible types`);
    write(`Defined but unreachable: ${unreachable.join(', ') || 'none'}`);
  }
  const issues: ContentIssue[] = [];
  for (const issue of summary.issues) {
    const origin = registry.contentOrigins.get(`recipes:${issue.recipe}`)!;
    issues.push({
      source: origin.source,
      path: origin.path + issue.path,
      message: `Start "${start.id}": ${issue.message}`,
    });
  }
  for (const diag of summary.unproven) {
    issues.push(capabilityToContentIssue(registry, `starts:${start.id}`, diag, `Start "${start.id}": `));
  }
  for (const lint of summary.lints) {
    issues.push(capabilityToContentIssue(registry, `starts:${start.id}`, lint, `Start "${start.id}": `));
  }
  return issues;
};

const collectProductionRecipes = (
  productionStarts: readonly StartDef[],
  recipeScope: (start: { id: string }) => ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined => {
  const union = new Set<string>();
  for (const start of productionStarts) {
    const scoped = recipeScope(start);
    if (scoped === undefined) {
      return undefined;
    }
    for (const id of scoped) {
      union.add(id);
    }
  }
  return union;
};

const expectedOverriddenBaselineOrphans = (
  baseline: NonDebugBaseline,
  overriddenSites: readonly string[],
  reuse: AuthoringReuse,
): ReadonlySet<string> => {
  const key = overriddenSites.join(',');
  const cached = baseline.expectedOverriddenOrphans.get(key);
  if (cached) {
    return cached;
  }
  const excluded = new Set(overriddenSites);
  const remainingStarts = [...baseline.registry.starts.values()].filter(
    (start) => isProductionStart(baseline.registry, baseline.packs, start) && !excluded.has(start.site),
  );
  const expected = new Set<string>();
  if (remainingStarts.length > 0) {
    const recipeScope = startRecipeScope(baseline.registry, baseline.packs);
    const remainingSites = new Set(remainingStarts.map((start) => start.site));
    const remainingRecipes = collectProductionRecipes(remainingStarts, recipeScope);
    const sortedStarts = remainingStarts.map((start) => start.id).sort(byCodeUnit);
    const baselineIndex = reuse.run(baseline.registry, 'reachability:staticIndex', (idxReading) => {
      touchStaticIndexSections(idxReading);
      return buildStaticIndex(idxReading);
    });
    const cacheId = JSON.stringify([
      'baselineOverriddenOrphans',
      sortedStarts,
      [...remainingSites].sort(byCodeUnit),
      recipeScopeKey(remainingRecipes),
      reachabilityStaticKey(baselineIndex),
    ]);
    const orphans = reuse.run(baseline.registry, cacheId, (reading) => {
      const index = withIndexRegistry(baselineIndex, reading);
      const starts = sortedStarts.map((startId) => reading.starts.get(startId)!);
      const reachable = checkCatalogueReachability(reading, starts, {
        sites: remainingSites,
        ...(remainingRecipes === undefined ? {} : { recipes: remainingRecipes }),
        index,
        reuse,
        skipEconomySummary: true,
      });
      const lints = checkSourceSinkLints(reading, reachable, {
        index,
        ...(remainingRecipes === undefined ? {} : { recipes: remainingRecipes }),
      });
      recordReachabilityStaticReads(reading, {
        world: reachable.world,
        items: [...reachable.toolReachable, ...reachable.components],
        craftableEntities: reachable.craftableEntities,
        index,
      });
      return lints
        .filter((lint) => lint.code === 'orphan-source' && lint.path.startsWith('items:'))
        .map((lint) => lint.path.slice('items:'.length));
    });
    for (const itemId of orphans) {
      if (baseline.cleanItems.has(itemId)) {
        expected.add(itemId);
      }
    }
  }
  baseline.expectedOverriddenOrphans.set(key, expected);
  return expected;
};

const checkCatalogueLints = (ctx: ReachabilityRunContext, productionStarts: readonly StartDef[]): ContentIssue[] => {
  const { registry, packs, reuse, getIndex, recipeScope } = ctx;
  if (productionStarts.length === 0) {
    return [];
  }
  const overriddenSites = overriddenProductionSites(registry, packs);
  const productionSites = new Set(productionStarts.map((start) => start.site));
  const productionRecipes = collectProductionRecipes(productionStarts, recipeScope);
  const sortedStarts = productionStarts.map((start) => start.id).sort();
  const cacheId = JSON.stringify([
    'catalogueSourceSinkLints',
    sortedStarts,
    [...productionSites].sort(),
    recipeScopeKey(productionRecipes),
    reachabilityStaticKey(getIndex()),
  ]);

  const result = reuse.run(registry, cacheId, (reading) => {
    const starts = sortedStarts.map((startId) => reading.starts.get(startId)!);
    const index = withIndexRegistry(getIndex(), reading);
    const reachable = checkCatalogueReachability(reading, starts, {
      sites: productionSites,
      ...(productionRecipes === undefined ? {} : { recipes: productionRecipes }),
      index,
      reuse,
      skipEconomySummary: true,
    });
    const lints = checkSourceSinkLints(reading, reachable, {
      index,
      ...(productionRecipes === undefined ? {} : { recipes: productionRecipes }),
    });
    recordReachabilityStaticReads(reading, {
      world: reachable.world,
      items: [...reachable.toolReachable, ...reachable.components],
      craftableEntities: reachable.craftableEntities,
      index,
    });
    const repairIssues = reachable.issues.filter(
      (issue) => issue.code === 'repair-target-missing' || issue.code === 'repair-no-damage-path',
    );
    const orphanIds = new Set(
      lints
        .filter((lint) => lint.code === 'orphan-source' && lint.path.startsWith('items:'))
        .map((lint) => lint.path.slice('items:'.length)),
    );
    const cleanItems = new Set<string>();
    for (const itemId of reachable.toolReachable) {
      if (!orphanIds.has(itemId)) {
        cleanItems.add(itemId);
      }
    }
    return {
      lints,
      repairIssues,
      unproven: reachable.unproven,
      cleanItems,
    };
  });

  if (ctx.isNonDebugSelection) {
    ctx.recordNonDebugBaseline?.({
      registry,
      packs,
      cleanItems: result.cleanItems,
      expectedOverriddenOrphans: new Map(),
    });
  }
  const baseline = overriddenSites.length > 0 ? ctx.nonDebugBaseline?.() : undefined;
  const expectedOrphans =
    baseline && overriddenSites.length > 0
      ? expectedOverriddenBaselineOrphans(baseline, overriddenSites, reuse)
      : undefined;
  const reported =
    baseline && expectedOrphans
      ? result.lints.filter((lint) => {
          if (!(lint.code === 'orphan-source' && lint.path.startsWith('items:'))) {
            return true;
          }
          const itemId = lint.path.slice('items:'.length);
          if (!expectedOrphans.has(itemId)) {
            return true;
          }
          return JSON.stringify(registry.items.get(itemId)) !== JSON.stringify(baseline.registry.items.get(itemId));
        })
      : result.lints;
  return [
    ...result.repairIssues.map((issue) => {
      const origin = registry.contentOrigins.get(`recipes:${issue.recipe}`)!;
      return {
        source: origin.source,
        path: origin.path + issue.path,
        message: `Catalogue: ${issue.message}`,
      };
    }),
    ...result.unproven.map((diag) =>
      capabilityToContentIssue(registry, `starts:${sortedStarts[0]!}`, diag, 'Catalogue: '),
    ),
    ...reported.map((lint) => capabilityToContentIssue(registry, `starts:${sortedStarts[0]!}`, lint, 'Catalogue: ')),
  ];
};

const checkHoldoutInvariants = (ctx: ReachabilityRunContext): ContentIssue[] => {
  const { registry, packs, reuse, getIndex, recipeScope } = ctx;
  const holdoutStart = registry.starts.get('holdout');
  const holdoutScenario = registry.scenarios.get('holdout');
  if (!(holdoutStart && holdoutScenario && holdoutScenario.kind === 'composedSite')) {
    return [];
  }
  const startOwner = packOfContent(packs, registry.contentOrigins.get('starts:holdout')?.source)?.manifest.id;
  const scenarioOwner = packOfContent(packs, registry.contentOrigins.get('scenarios:holdout')?.source)?.manifest.id;
  if (startOwner !== HOLDOUT_PACK_ID || scenarioOwner !== HOLDOUT_PACK_ID) {
    return [];
  }
  const recipes = recipeScope(holdoutStart);
  const scopeKey = recipeScopeKey(recipes);
  const staticKey = reachabilityStaticKey(getIndex());

  const floorIssues = reuse.run(
    registry,
    JSON.stringify(['holdoutStructuralFloor', scopeKey, staticKey]),
    (reading) => {
      const currentStart = reading.starts.get('holdout')!;
      const currentScenario = reading.scenarios.get('holdout')!;
      if (currentScenario.kind !== 'composedSite') {
        return [];
      }
      const index = withIndexRegistry(getIndex(), reading);
      const res = checkHoldoutStructuralFloor(reading, currentScenario, currentStart, {
        index,
        ...(recipes === undefined ? {} : { recipes }),
        reuse,
      });
      recordReachabilityStaticReads(reading, {
        world: res.world,
        items: res.toolReachable,
        craftableEntities: res.craftableEntities,
        index,
      });
      return res.issues;
    },
  );

  const poweredMachineIds = [...registry.furniture.values()]
    .filter((def) => def.workstation !== undefined && def.power !== undefined)
    .map((def) => def.id)
    .sort(byCodeUnit);
  const zeroBookIssues = reuse.run(
    registry,
    JSON.stringify(['holdoutZeroBook', scopeKey, staticKey, poweredMachineIds]),
    (reading) => {
      const currentStart = reading.starts.get('holdout')!;
      const index = withIndexRegistry(getIndex(), reading);
      const res = checkHoldoutZeroBook(reading, currentStart, {
        index,
        ...(recipes === undefined ? {} : { recipes }),
        reuse,
        poweredMachineIds,
      });
      recordReachabilityStaticReads(reading, {
        world: res.world,
        items: res.toolReachable,
        craftableEntities: res.craftableEntities,
        index,
      });
      return res.issues;
    },
  );

  return [
    ...floorIssues.map((issue) => capabilityToContentIssue(registry, 'scenarios:holdout', issue, 'Holdout floor: ')),
    ...zeroBookIssues.map((issue) =>
      capabilityToContentIssue(registry, 'starts:holdout', issue, 'Holdout zero-book: '),
    ),
  ];
};

const playableStartIssues = (
  registry: Registry,
  packs: readonly PackSummary[],
  options: {
    readonly write: (line: string) => void;
    readonly described: ReadonlySet<string>;
    readonly reuse: AuthoringReuse;
    readonly isNonDebugSelection?: boolean | undefined;
    readonly nonDebugBaseline?: (() => NonDebugBaseline | undefined) | undefined;
    readonly recordNonDebugBaseline?: ((baseline: NonDebugBaseline) => void) | undefined;
  },
): ContentIssue[] => {
  if (registry.starts.size === 0) {
    return [];
  }
  let selectionIndex: StaticReachabilityIndex | undefined;
  const ctx: ReachabilityRunContext = {
    registry,
    packs,
    write: options.write,
    described: options.described,
    reuse: options.reuse,
    isNonDebugSelection: options.isNonDebugSelection,
    nonDebugBaseline: options.nonDebugBaseline,
    recordNonDebugBaseline: options.recordNonDebugBaseline,
    getIndex: () => {
      selectionIndex ??= options.reuse.run(registry, 'reachability:staticIndex', (reading) => {
        touchStaticIndexSections(reading);
        return buildStaticIndex(reading);
      });
      return selectionIndex;
    },
    recipeScope: startRecipeScope(registry, packs),
  };

  const productionStarts = [...registry.starts.values()].filter((start) => isProductionStart(registry, packs, start));
  const issues: ContentIssue[] = [];
  for (const start of registry.starts.values()) {
    issues.push(...checkSingleStartCapability(ctx, start));
  }
  issues.push(...checkCatalogueLints(ctx, productionStarts), ...checkHoldoutInvariants(ctx));
  return issues;
};

interface SelectionReport {
  /** One `FAIL` line per issue. */
  readonly failures: readonly string[];
  readonly starts: ReadonlySet<string>;
  readonly summary: string;
}

interface SelectionCheck {
  readonly packs: readonly PackInput[];
  /** Content files named on the command line, checked beside the packs. */
  readonly fragments: readonly string[];
  readonly write: (line: string) => void;
  /** Starts whose reports an earlier check wrote. */
  readonly described: ReadonlySet<string>;
  /** What the run's other selections read and computed. */
  readonly shared: SharedChecks;
}

/** Every CLI rule over one pack selection and the named fragments. */
const checkSelection = (
  root: string,
  { packs, fragments, write, described, shared }: SelectionCheck,
): SelectionReport => {
  const { reuse, parsed, documents, models } = shared;
  const admitted = admitPacks(packs.map((pack) => ({ ...pack, source: join('src/product', pack.source) })));
  const base = admitted.sources.map(({ source }) => source);
  const isManifest = (f: string) => basename(f) === 'manifest.json';
  const files = [...base, ...fragments.filter((f) => !isManifest(f))];
  const manifests = [
    ...admitted.packs.flatMap((pack) =>
      pack.manifest.files.some(({ path }) => path === MANIFEST_PATH) ? [join(pack.source, MANIFEST_PATH)] : [],
    ),
    ...fragments.filter(isManifest),
  ];

  /** A pack's external namespace, as validate's pack roots are relative to `src/product`, where the product globs them. */
  const namespace = (id: string): string => resolve(root, 'src/product', EXTERNAL_ASSET_ROOT, id);
  const listed = (from: string, packRoot: string): string[] =>
    existsSync(from)
      ? readdirSync(from, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => relative(packRoot, join(entry.parentPath, entry.name)).split('\\').join('/'))
      : [];
  /** Local assets and declared external assets; unused installed release files are not part of the product. */
  const assetFiles = (pack: string): string[] => {
    const owner = admitted.packs.find(({ source }) => resolve(root, source) === resolve(root, pack));
    const external =
      owner?.manifest.files
        .filter(({ path, kind }) => kind === 'asset' && existsSync(join(namespace(owner.manifest.id), path)))
        .map(({ path }) => path) ?? [];
    return [...new Set([...listed(resolve(root, pack, 'assets'), resolve(root, pack)), ...external])];
  };
  /** A file named from content, under its pack's root or, failing that, the same path in its external namespace. */
  const packFile = (contentFile: string, file: string): string => {
    const local = resolve(root, dirname(contentFile), file);
    if (existsSync(local)) {
      return local;
    }
    for (const pack of admitted.packs) {
      const within = relative(resolve(root, pack.source), local);
      if (!(within.startsWith('..') || isAbsolute(within))) {
        return join(namespace(pack.manifest.id), within);
      }
    }
    return local;
  };

  const unreadable: string[] = [];
  const read = (source: string): unknown => {
    try {
      const path = resolve(root, source);
      return once(documents, path, () => JSON.parse(readFileSync(path, 'utf8')));
    } catch (e) {
      unreadable.push(`FAIL  ${source}: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  };
  const sources: ContentSource[] = [];
  for (const source of files) {
    const data = read(source);
    if (data !== undefined) {
      sources.push({ source, data });
    }
  }
  const isNonDebugSelection = admitted.packs.every((pack) => !pack.manifest.debugOnly);
  const nonDebugKey = JSON.stringify([
    packs
      .filter((pack) => !pack.manifest.debugOnly)
      .map((pack) => pack.manifest.id)
      .sort(),
    fragments,
  ]);
  const resolveNonDebugBaseline = (): NonDebugBaseline | undefined => {
    const cached = shared.nonDebugBaselines.get(nonDebugKey);
    if (cached) {
      return cached;
    }
    const nonDebugPacks = packs.filter((pack) => !pack.manifest.debugOnly);
    if (nonDebugPacks.length === 0 || nonDebugPacks.length === packs.length) {
      return undefined;
    }
    const nonDebugAdmitted = admitPacks(
      nonDebugPacks.map((pack) => ({ ...pack, source: join('src/product', pack.source) })),
    );
    const nonDebugFiles = [
      ...nonDebugAdmitted.sources.map(({ source }) => source),
      ...fragments.filter((f) => !isManifest(f)),
    ];
    const nonDebugSources: ContentSource[] = [];
    for (const source of nonDebugFiles) {
      const data = read(source);
      if (data !== undefined) {
        nonDebugSources.push({ source, data });
      }
    }
    const { registry: prodRegistry } = buildRegistry(nonDebugSources, { reuse, parsed });
    const prodStarts = [...prodRegistry.starts.values()].filter((start) =>
      isProductionStart(prodRegistry, nonDebugAdmitted.packs, start),
    );
    let recorded: NonDebugBaseline = {
      registry: prodRegistry,
      packs: nonDebugAdmitted.packs,
      cleanItems: new Set(),
      expectedOverriddenOrphans: new Map(),
    };
    if (prodStarts.length > 0) {
      let prodIndex: StaticReachabilityIndex | undefined;
      checkCatalogueLints(
        {
          registry: prodRegistry,
          packs: nonDebugAdmitted.packs,
          write: () => undefined,
          described: new Set(),
          reuse,
          isNonDebugSelection: true,
          getIndex: () => {
            prodIndex ??= reuse.run(prodRegistry, 'reachability:staticIndex', (reading) => {
              touchStaticIndexSections(reading);
              return buildStaticIndex(reading);
            });
            return prodIndex;
          },
          recipeScope: startRecipeScope(prodRegistry, nonDebugAdmitted.packs),
          recordNonDebugBaseline: (baseline) => {
            recorded = baseline;
          },
        },
        prodStarts,
      );
    }
    shared.nonDebugBaselines.set(nonDebugKey, recorded);
    return recorded;
  };
  const { registry, issues, origins } = buildRegistry(sources, { reuse, parsed });
  issues.unshift(...admitted.issues, ...packStartIssues(admitted.packs, registry));
  issues.push(
    ...playableStartIssues(registry, admitted.packs, {
      write,
      described,
      reuse,
      isNonDebugSelection,
      nonDebugBaseline: resolveNonDebugBaseline,
      recordNonDebugBaseline: (baseline) => {
        if (isNonDebugSelection && !shared.nonDebugBaselines.has(nonDebugKey)) {
          shared.nonDebugBaselines.set(nonDebugKey, baseline);
        }
      },
    }),
  );
  issues.push(
    ...requiredContentIssues(registry),
    ...authoringIssues(registry, { reuse }),
    ...controlIssues(registry, origins, new Set(base)),
  );
  const catalogue = read(CATALOGUE);
  if (catalogue !== undefined) {
    issues.push(...bundledModCatalogueIssues(catalogue).map((message) => ({ source: CATALOGUE, path: '', message })));
  }
  issues.push(...presentationAssetIssues(registry, packFile, models));
  const declared = {
    read: declaredFileReader(root, admitted.packs, packs),
    ownerOf: declaredFileOwner(root, admitted.packs),
  };
  issues.push(...figureFileIssues(registry, declared, reuse), ...wieldFileIssues(registry, declared, reuse));
  let assets = 0;
  for (const source of manifests) {
    const data = read(source);
    if (data !== undefined) {
      const checked = validateManifest(source, data);
      assets += checked.manifest.sources.length;
      issues.push(
        ...checked.issues,
        ...assetFileIssues(source, checked.manifest, assetFiles(dirname(dirname(source)))),
      );
    }
  }
  issues.push(
    ...cursorFileIssues(registry, (contentFile, file) => existsSync(resolve(root, dirname(contentFile), file))),
    ...fontFileIssues(registry, (contentFile, file) => existsSync(packFile(contentFile, file))),
  );
  issues.push(...modelFileIssues(registry, (contentFile, file) => existsSync(packFile(contentFile, file))));
  issues.push(...soundFileIssues(registry, (contentFile, file) => existsSync(packFile(contentFile, file))));

  const counts = CONTENT_SECTION_KEYS.map((section) => {
    const count = section === 'blocks' ? registry.blocks.length - 1 : registry[section].size;
    return `${count} ${CONTENT_SECTIONS[section].label}`;
  });
  counts.push(`${assets} asset sources`);
  return {
    failures: [...unreadable, ...issues.map(({ source, path, message }) => `FAIL  ${source} ${path}: ${message}`)],
    starts: new Set(registry.starts.keys()),
    summary: `${files.length} file(s): ${counts.join(', ')}`,
  };
};

/** Removes every `flag <value>` from the arguments and returns the values, with '' for a missing value. */
const takeFlags = (args: string[], flag: string): string[] => {
  const values: string[] = [];
  for (let index = args.indexOf(flag); index >= 0; index = args.indexOf(flag)) {
    const [, value] = args.splice(index, 2);
    values.push(value && !value.startsWith('--') ? value : '');
  }
  return values;
};

/**
 * Runs the CLI rules and returns the exit code, so semantic tests avoid process startup. Without `--pack` it checks
 * the stack's defaults. Each `--pack` names the selection that loads that pack: a default pack lists the defaults'
 * issues, and an opt-in is checked on top of the defaults, as the game loads it, reporting only what it adds to the
 * defaults' issues, including issues its placements raise in default content, such as the brief fit of a building it
 * places in a style nothing else does.
 */
export const validate = (
  args: readonly string[],
  write: (line: string) => void = console.log,
  root = process.cwd(),
): number => {
  const fragments = [...args];
  const [stack = PRODUCT_ENTRY_PACK] = takeFlags(fragments, '--stack');
  const named = takeFlags(fragments, '--pack');
  if (stack === '' || named.includes('')) {
    write(`FAIL  ${stack === '' ? '--stack' : '--pack'} requires a pack id`);
    return 1;
  }
  let selections: PackSelection[];
  try {
    selections = readPackSelections(root, stack);
  } catch (error) {
    write(`FAIL  bundled packs: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const [defaults, ...optIns] = selections;
  const isDefault = (id: string) => defaults!.packs.some(({ manifest }) => manifest.id === id);
  const unknown = named.filter((id) => !(isDefault(id) || optIns.some(({ optIn }) => optIn === id)));
  if (unknown.length > 0) {
    write(`FAIL  bundled packs: no pack ${unknown.map((id) => `"${id}"`).join(', ')} in the stack or its opt-ins`);
    return 1;
  }
  const listDefaults = named.length === 0 || named.some(isDefault);
  const shared = sharedChecks();
  const base = checkSelection(root, {
    packs: defaults!.packs,
    fragments,
    write: listDefaults ? write : () => undefined,
    described: new Set(),
    shared,
  });
  const status = reportDefaults(base, listDefaults, write);
  const chosen = optIns.filter(({ optIn }) => named.includes(optIn!));
  return checkOptIns(root, chosen, base, { fragments, write, shared }) > 0 ? 1 : status;
};

/** Lists the defaults' issues, or only notes their count when just opt-ins were named; returns the defaults' status. */
const reportDefaults = (defaults: SelectionReport, listed: boolean, write: (line: string) => void): number => {
  if (!listed) {
    if (defaults.failures.length > 0) {
      write(
        `Note: the defaults have ${defaults.failures.length} issue(s) of their own; validate without --pack lists them`,
      );
    }
    return 0;
  }
  for (const line of defaults.failures) {
    write(line);
  }
  write(`${defaults.summary}; ${defaults.failures.length} issue(s)`);
  return defaults.failures.length > 0 ? 1 : 0;
};

/** Checks each opt-in selection, writes the issues it adds to the defaults' and returns how many it added in all. */
const checkOptIns = (
  root: string,
  optIns: readonly PackSelection[],
  defaults: SelectionReport,
  { fragments, write, shared }: Pick<SelectionCheck, 'fragments' | 'write' | 'shared'>,
): number => {
  const known = new Set(defaults.failures);
  let added = 0;
  for (const { optIn, packs } of optIns) {
    const report = checkSelection(root, { packs, fragments, write, described: defaults.starts, shared });
    const own = report.failures.filter((line) => !known.has(line));
    for (const line of own) {
      write(line);
    }
    write(`Opt-in ${optIn}: ${own.length} issue(s) beyond the defaults'`);
    added += own.length;
  }
  return added;
};

/** Each shard process holds a whole registry, so the shard count bounds the run's memory as well as its time. */
const MAX_OPT_IN_SHARDS = 4;

const runShard = (args: readonly string[]): Promise<{ status: number; output: string }> =>
  new Promise((done) => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...args], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('close', (code) => done({ status: code ?? 1, output: Buffer.concat(chunks).toString('utf8') }));
  });

/**
 * The command line checks the defaults and then, unless `--pack` narrows it, every opt-in, so no selection a link can
 * load goes unchecked. Opt-ins are checked in parallel shard processes, as each costs about a whole default run.
 */
const validateEverySelection = async (args: readonly string[]): Promise<number> => {
  const flags = [...args];
  const [stack = PRODUCT_ENTRY_PACK] = takeFlags(flags, '--stack');
  if (args.includes('--pack') || stack === '') {
    return validate(args);
  }
  let ids: string[];
  try {
    ids = readPackSelections(process.cwd(), stack).flatMap(({ optIn }) => (optIn === undefined ? [] : [optIn]));
  } catch {
    // The defaults' run reports why the packs cannot be read.
    return validate(args);
  }
  if (ids.length === 0) {
    return validate(args);
  }
  const count = Math.min(availableParallelism(), MAX_OPT_IN_SHARDS, ids.length);
  const size = Math.ceil(ids.length / count);
  const running = Array.from({ length: count }, (_, shard) =>
    runShard([...args, ...ids.slice(shard * size, (shard + 1) * size).flatMap((id) => ['--pack', id])]),
  );
  // The defaults' own check runs here while the shards run, so it adds no wait after them.
  const status = validate(args);
  const shards = await Promise.all(running);
  for (const { output } of shards) {
    process.stdout.write(output);
  }
  return Math.max(status, ...shards.map(({ status: shard }) => shard));
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await validateEverySelection(process.argv.slice(2));
}
