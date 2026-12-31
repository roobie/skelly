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
  type ReachabilityScope,
  type RecipeDiagnostic,
  type Registry,
  requiredContentIssues,
  type StartDef,
  soundFileIssues,
  validateManifest,
  wieldMotionFileIssues,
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
import { HOLDOUT_GUARANTEE_POLICY } from './holdoutPolicy.ts';

const CATALOGUE = 'src/config/bundled-mods.json';

/**
 * What the selections of one run share. Every opt-in loads the defaults, so a document is read and parsed once, and a
 * check is computed again only where a selection changed what it reads. Nothing outlives the run: a cache on disk
 * could let an unvalidated bundle through.
 */
interface ExpectedOverriddenLosses {
  readonly orphans: ReadonlySet<string>;
  readonly deadAlts: ReadonlySet<string>;
}

interface NonDebugBaseline {
  readonly registry: Registry;
  readonly packs: readonly PackSummary[];
  readonly cleanItems: ReadonlySet<string>;
  readonly cleanRecipeDiags: ReadonlySet<string>;
  readonly expectedOverridden: Map<string, ExpectedOverriddenLosses>;
}

const recipeDiagKey = (issue: Pick<RecipeDiagnostic, 'recipe' | 'code' | 'path'>): string =>
  `${issue.recipe}|${issue.code}|${issue.path}`;

const recipeAndItemsUnchanged = (current: Registry, base: Registry, recipeId: string): boolean => {
  const curRecipe = current.recipes.get(recipeId);
  const baseRecipe = base.recipes.get(recipeId);
  if (!(curRecipe && baseRecipe) || JSON.stringify(curRecipe) !== JSON.stringify(baseRecipe)) {
    return false;
  }
  const itemIds = new Set<string>();
  if ('item' in curRecipe.result) {
    itemIds.add(curRecipe.result.item);
  }
  for (const group of curRecipe.components) {
    for (const part of group) {
      if ('item' in part) {
        itemIds.add(part.item);
      }
    }
  }
  for (const itemId of itemIds) {
    if (JSON.stringify(current.items.get(itemId)) !== JSON.stringify(base.items.get(itemId))) {
      return false;
    }
  }
  return true;
};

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
    readonly overrides?: readonly { readonly pack: string; readonly entry: string }[] | undefined;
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
  const overriddenRecipeOwners = new Map<string, Set<string>>();
  for (const pack of packs) {
    for (const override of pack.manifest.overrides ?? []) {
      if (!override.entry.startsWith('recipes:')) {
        continue;
      }
      const recipeId = override.entry.slice('recipes:'.length);
      const owners = overriddenRecipeOwners.get(recipeId) ?? new Set<string>();
      owners.add(override.pack);
      overriddenRecipeOwners.set(recipeId, owners);
    }
  }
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
        if (pack === undefined || closure.has(pack)) {
          return true;
        }
        const overridden = overriddenRecipeOwners.get(id);
        return overridden !== undefined && [...overridden].some((target) => closure.has(target));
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
  readonly recipeScope: (start: { id: string }) => ReadonlySet<string> | undefined;
  readonly limits?: ReachabilityScope['limits'] | undefined;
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
  const { registry, packs, write, described, reuse, recipeScope, limits } = ctx;
  const isProd = isProductionStart(registry, packs, start);
  const startOwner = packOfContent(packs, registry.contentOrigins.get(`starts:${start.id}`)?.source)?.manifest.id;
  const scenarioOwner = packOfContent(packs, registry.contentOrigins.get(`scenarios:${start.site}`)?.source)?.manifest
    .id;
  const isHoldout =
    isProd && start.id === 'holdout' && startOwner === HOLDOUT_PACK_ID && scenarioOwner === HOLDOUT_PACK_ID;
  const recipes = recipeScope(start);
  const selectedSites = isProd ? [start.site] : demoStartSites(registry, packs, start);
  const id = JSON.stringify([
    'startReachability',
    start.id,
    selectedSites,
    isHoldout,
    recipeScopeKey(recipes),
    limits ?? null,
  ]);

  const summary = reuse.run(registry, id, (reading) => {
    const currentStart = reading.starts.get(start.id)!;
    const reachable = checkStartReachability(reading, currentStart, {
      mode: 'any-alternative',
      siteIds: selectedSites,
      ...(recipes === undefined ? {} : { recipeIds: recipes }),
      ...(limits === undefined ? {} : { limits }),
      memo: reuse,
    });
    const lints = isHoldout && reachable.internalErrors.length === 0 ? checkSourceSinkLints(reading, reachable) : [];
    return {
      issues: reachable.issues,
      internalErrors: reachable.internalErrors,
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
  for (const diag of summary.internalErrors) {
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

const expectedOverriddenBaselineLosses = (
  baseline: NonDebugBaseline,
  overriddenSites: readonly string[],
  reuse: AuthoringReuse,
  limits?: ReachabilityScope['limits'],
): ExpectedOverriddenLosses => {
  const key = JSON.stringify([overriddenSites, limits ?? null]);
  const cached = baseline.expectedOverridden.get(key);
  if (cached) {
    return cached;
  }
  const excluded = new Set(overriddenSites);
  const remainingStarts = [...baseline.registry.starts.values()].filter(
    (start) => isProductionStart(baseline.registry, baseline.packs, start) && !excluded.has(start.site),
  );
  // When every production site is overridden, the reduced baseline has no starts left, so treat it as an empty
  // universe: any loss that was absent in the full clean baseline is expected while the recipe and items stay intact.
  if (remainingStarts.length === 0) {
    const result: ExpectedOverriddenLosses = {
      orphans: baseline.cleanItems,
      deadAlts: new Set(['*']),
    };
    baseline.expectedOverridden.set(key, result);
    return result;
  }
  const recipeScope = startRecipeScope(baseline.registry, baseline.packs);
  const remainingSites = [...new Set(remainingStarts.map((start) => start.site))].sort(byCodeUnit);
  const remainingRecipes = collectProductionRecipes(remainingStarts, recipeScope);
  const sortedStarts = remainingStarts.map((start) => start.id).sort(byCodeUnit);
  const cacheId = JSON.stringify([
    'baselineOverriddenLosses',
    sortedStarts,
    remainingSites,
    recipeScopeKey(remainingRecipes),
    limits ?? null,
  ]);
  const reduced = reuse.run(baseline.registry, cacheId, (reading) => {
    const starts = sortedStarts.map((startId) => reading.starts.get(startId)!);
    const reachable = checkCatalogueReachability(reading, starts, {
      mode: 'all-alternatives',
      siteIds: remainingSites,
      ...(remainingRecipes === undefined ? {} : { recipeIds: remainingRecipes }),
      ...(limits === undefined ? {} : { limits }),
      memo: reuse,
    });
    const lints = checkSourceSinkLints(reading, reachable);
    return {
      orphans: lints
        .filter((lint) => lint.code === 'orphan-source' && lint.path.startsWith('items:'))
        .map((lint) => lint.path.slice('items:'.length)),
      deadAlts: reachable.issues.map(recipeDiagKey),
    };
  });
  const result: ExpectedOverriddenLosses = {
    orphans: new Set(reduced.orphans.filter((itemId) => baseline.cleanItems.has(itemId))),
    deadAlts: new Set(reduced.deadAlts.filter((diag) => !baseline.cleanRecipeDiags.has(diag))),
  };
  baseline.expectedOverridden.set(key, result);
  return result;
};

const extraOptInRecipeIds = (
  allIds: string[],
  productionStarts: readonly StartDef[],
  productionRecipes: ReadonlySet<string> | undefined,
): string[] => {
  if (productionStarts.length === 0) {
    return allIds.sort(byCodeUnit);
  }
  if (productionRecipes === undefined) {
    return [];
  }
  return allIds.filter((id) => !productionRecipes.has(id)).sort(byCodeUnit);
};

const checkOptInStartCatalogue = (
  ctx: ReachabilityRunContext,
  start: StartDef,
  extraIds: readonly string[],
  shouldReportIssue: (issue: RecipeDiagnostic) => boolean,
): ContentIssue[] => {
  const { registry, packs, reuse, recipeScope, limits } = ctx;
  const scope = recipeScope(start);
  const sites = demoStartSites(registry, packs, start);
  const cacheId = JSON.stringify([
    'optInCatalogueLints',
    start.id,
    sites,
    recipeScopeKey(scope),
    extraIds,
    limits ?? null,
  ]);
  const extra = reuse.run(registry, cacheId, (reading) => {
    const currentStart = reading.starts.get(start.id)!;
    const reachable = checkStartReachability(reading, currentStart, {
      mode: 'all-alternatives',
      siteIds: sites,
      ...(scope === undefined ? {} : { recipeIds: scope }),
      diagnosedRecipeIds: new Set(extraIds),
      ...(limits === undefined ? {} : { limits }),
      memo: reuse,
    });
    return { issues: reachable.issues, internalErrors: reachable.internalErrors };
  });
  const issues: ContentIssue[] = [];
  for (const issue of extra.issues) {
    if (!shouldReportIssue(issue)) {
      continue;
    }
    const origin = registry.contentOrigins.get(`recipes:${issue.recipe}`)!;
    issues.push({
      source: origin.source,
      path: origin.path + issue.path,
      message: `Catalogue: ${issue.message}`,
    });
  }
  for (const diag of extra.internalErrors) {
    issues.push(capabilityToContentIssue(registry, `starts:${start.id}`, diag, 'Catalogue: '));
  }
  return issues;
};

const checkOptInCatalogueLints = (
  ctx: ReachabilityRunContext,
  productionStarts: readonly StartDef[],
  productionRecipes: ReadonlySet<string> | undefined,
  shouldReportIssue: (issue: RecipeDiagnostic) => boolean,
): ContentIssue[] => {
  const { registry, packs, recipeScope } = ctx;
  const issues: ContentIssue[] = [];
  for (const start of registry.starts.values()) {
    if (isProductionStart(registry, packs, start)) {
      continue;
    }
    const scope = recipeScope(start);
    const allIds = scope ? [...scope] : [...registry.recipes.keys()];
    const extraIds = extraOptInRecipeIds(allIds, productionStarts, productionRecipes);
    if (extraIds.length > 0) {
      issues.push(...checkOptInStartCatalogue(ctx, start, extraIds, shouldReportIssue));
    }
  }
  return issues;
};

const computeProductionCatalogue = (
  ctx: ReachabilityRunContext,
  productionStarts: readonly StartDef[],
  productionRecipes: ReadonlySet<string> | undefined,
) => {
  const { registry, reuse, limits } = ctx;
  const productionSites = [...new Set(productionStarts.map((start) => start.site))].sort(byCodeUnit);
  const sortedStarts = productionStarts.map((start) => start.id).sort(byCodeUnit);
  const cacheId = JSON.stringify([
    'catalogueSourceSinkLints',
    sortedStarts,
    productionSites,
    recipeScopeKey(productionRecipes),
    limits ?? null,
  ]);
  const result = reuse.run(registry, cacheId, (reading) => {
    const starts = sortedStarts.map((startId) => reading.starts.get(startId)!);
    const reachable = checkCatalogueReachability(reading, starts, {
      mode: 'all-alternatives',
      siteIds: productionSites,
      ...(productionRecipes === undefined ? {} : { recipeIds: productionRecipes }),
      ...(limits === undefined ? {} : { limits }),
      memo: reuse,
    });
    const lints = reachable.internalErrors.length === 0 ? checkSourceSinkLints(reading, reachable) : [];
    const orphanIds = new Set(
      lints
        .filter((lint) => lint.code === 'orphan-source' && lint.path.startsWith('items:'))
        .map((lint) => lint.path.slice('items:'.length)),
    );
    const cleanItems = new Set([...reachable.presentItems].filter((itemId) => !orphanIds.has(itemId)));
    return {
      issues: reachable.issues,
      internalErrors: reachable.internalErrors,
      lints,
      cleanItems,
      cleanRecipeDiags: new Set(reachable.issues.map(recipeDiagKey)),
    };
  });
  return { sortedStarts, result };
};

const shouldReportCatalogueLint = (
  registry: Registry,
  baseline: NonDebugBaseline | undefined,
  expected: ExpectedOverriddenLosses | undefined,
  lint: CapabilityDiagnostic,
): boolean => {
  if (!(baseline && expected && lint.code === 'orphan-source' && lint.path.startsWith('items:'))) {
    return true;
  }
  const itemId = lint.path.slice('items:'.length);
  if (!expected.orphans.has(itemId)) {
    return true;
  }
  return JSON.stringify(registry.items.get(itemId)) !== JSON.stringify(baseline.registry.items.get(itemId));
};

const makeCatalogueIssueFilter =
  (
    registry: Registry,
    baseline: NonDebugBaseline | undefined,
    expected: ExpectedOverriddenLosses | undefined,
  ): ((issue: RecipeDiagnostic) => boolean) =>
  (issue) => {
    if (!(baseline && expected)) {
      return true;
    }
    const diagKey = recipeDiagKey(issue);
    if (baseline.cleanRecipeDiags.has(diagKey)) {
      return true;
    }
    if (!(expected.deadAlts.has('*') || expected.deadAlts.has(diagKey))) {
      return true;
    }
    return !recipeAndItemsUnchanged(registry, baseline.registry, issue.recipe);
  };

const collectProductionCatalogueIssues = (
  ctx: ReachabilityRunContext,
  opts: {
    readonly productionStarts: readonly StartDef[];
    readonly productionRecipes: ReadonlySet<string> | undefined;
    readonly baseline: NonDebugBaseline | undefined;
    readonly expected: ExpectedOverriddenLosses | undefined;
    readonly shouldReportIssue: (issue: RecipeDiagnostic) => boolean;
  },
): ContentIssue[] => {
  const { registry, packs } = ctx;
  const { sortedStarts, result } = computeProductionCatalogue(ctx, opts.productionStarts, opts.productionRecipes);
  if (ctx.isNonDebugSelection) {
    ctx.recordNonDebugBaseline?.({
      registry,
      packs,
      cleanItems: result.cleanItems,
      cleanRecipeDiags: result.cleanRecipeDiags,
      expectedOverridden: new Map(),
    });
  }
  const issues: ContentIssue[] = [];
  for (const issue of result.issues.filter(opts.shouldReportIssue)) {
    const origin = registry.contentOrigins.get(`recipes:${issue.recipe}`)!;
    issues.push({ source: origin.source, path: origin.path + issue.path, message: `Catalogue: ${issue.message}` });
  }
  for (const diag of result.internalErrors) {
    issues.push(capabilityToContentIssue(registry, `starts:${sortedStarts[0]!}`, diag, 'Catalogue: '));
  }
  for (const lint of result.lints) {
    if (shouldReportCatalogueLint(registry, opts.baseline, opts.expected, lint)) {
      issues.push(capabilityToContentIssue(registry, `starts:${sortedStarts[0]!}`, lint, 'Catalogue: '));
    }
  }
  return issues;
};

const checkCatalogueLints = (ctx: ReachabilityRunContext, productionStarts: readonly StartDef[]): ContentIssue[] => {
  const { registry, packs, reuse, recipeScope, limits } = ctx;
  const productionRecipes =
    productionStarts.length > 0 ? collectProductionRecipes(productionStarts, recipeScope) : undefined;
  const overriddenSites = overriddenProductionSites(registry, packs);
  const baseline = overriddenSites.length > 0 ? ctx.nonDebugBaseline?.() : undefined;
  const expected =
    baseline && overriddenSites.length > 0
      ? expectedOverriddenBaselineLosses(baseline, overriddenSites, reuse, limits)
      : undefined;
  const shouldReportIssue = makeCatalogueIssueFilter(registry, baseline, expected);
  const issues =
    productionStarts.length > 0
      ? collectProductionCatalogueIssues(ctx, {
          productionStarts,
          productionRecipes,
          baseline,
          expected,
          shouldReportIssue,
        })
      : [];
  issues.push(...checkOptInCatalogueLints(ctx, productionStarts, productionRecipes, shouldReportIssue));
  return issues;
};

const checkHoldoutInvariants = (ctx: ReachabilityRunContext): ContentIssue[] => {
  const { registry, packs, reuse, recipeScope, limits } = ctx;
  const holdoutStart = registry.starts.get('holdout');
  const holdoutScenario = registry.scenarios.get('holdout');
  if (
    !(
      holdoutStart &&
      holdoutScenario &&
      holdoutScenario.kind === 'composedSite' &&
      isProductionStart(registry, packs, holdoutStart)
    )
  ) {
    return [];
  }
  const startOwner = packOfContent(packs, registry.contentOrigins.get('starts:holdout')?.source)?.manifest.id;
  const scenarioOwner = packOfContent(packs, registry.contentOrigins.get('scenarios:holdout')?.source)?.manifest.id;
  if (startOwner !== HOLDOUT_PACK_ID || scenarioOwner !== HOLDOUT_PACK_ID) {
    return [];
  }
  const recipes = recipeScope(holdoutStart);
  const scopeKey = recipeScopeKey(recipes);

  const floorIssues = reuse.run(
    registry,
    JSON.stringify(['holdoutStructuralFloor', scopeKey, limits ?? null]),
    (reading) => {
      const currentStart = reading.starts.get('holdout')!;
      const currentScenario = reading.scenarios.get('holdout')!;
      if (currentScenario.kind !== 'composedSite') {
        return [];
      }
      return checkHoldoutStructuralFloor(reading, currentScenario, currentStart, {
        policy: HOLDOUT_GUARANTEE_POLICY,
        ...(recipes === undefined ? {} : { recipeIds: recipes }),
        ...(limits === undefined ? {} : { limits }),
        memo: reuse,
      }).issues;
    },
  );

  const poweredMachineIds = [...registry.furniture.values()]
    .filter((def) => def.workstation !== undefined && def.power !== undefined)
    .map((def) => def.id)
    .sort(byCodeUnit);
  const zeroBookIssues = reuse.run(
    registry,
    JSON.stringify(['holdoutZeroBook', scopeKey, poweredMachineIds, limits ?? null]),
    (reading) => {
      const currentStart = reading.starts.get('holdout')!;
      return checkHoldoutZeroBook(reading, currentStart, {
        policy: HOLDOUT_GUARANTEE_POLICY,
        ...(recipes === undefined ? {} : { recipeIds: recipes }),
        ...(limits === undefined ? {} : { limits }),
        memo: reuse,
        poweredMachineIds,
      }).issues;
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
    readonly limits?: ReachabilityScope['limits'] | undefined;
    readonly isNonDebugSelection?: boolean | undefined;
    readonly nonDebugBaseline?: (() => NonDebugBaseline | undefined) | undefined;
    readonly recordNonDebugBaseline?: ((baseline: NonDebugBaseline) => void) | undefined;
  },
): ContentIssue[] => {
  if (registry.starts.size === 0) {
    return [];
  }
  const ctx: ReachabilityRunContext = {
    registry,
    packs,
    write: options.write,
    described: options.described,
    reuse: options.reuse,
    limits: options.limits,
    isNonDebugSelection: options.isNonDebugSelection,
    nonDebugBaseline: options.nonDebugBaseline,
    recordNonDebugBaseline: options.recordNonDebugBaseline,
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
  readonly limits?: ReachabilityScope['limits'] | undefined;
}

/** Every CLI rule over one pack selection and the named fragments. */
const checkSelection = (
  root: string,
  { packs, fragments, write, described, shared, limits }: SelectionCheck,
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
      cleanRecipeDiags: new Set(),
      expectedOverridden: new Map(),
    };
    if (prodStarts.length > 0) {
      checkCatalogueLints(
        {
          registry: prodRegistry,
          packs: nonDebugAdmitted.packs,
          write: () => undefined,
          described: new Set(),
          reuse,
          limits,
          isNonDebugSelection: true,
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
      limits,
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
  options?: { readonly limits?: ReachabilityScope['limits'] | undefined },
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
    limits: options?.limits,
  });
  const status = reportDefaults(base, listDefaults, write);
  const chosen = optIns.filter(({ optIn }) => named.includes(optIn!));
  return checkOptIns(root, chosen, base, { fragments, write, shared, limits: options?.limits }) > 0 ? 1 : status;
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
  { fragments, write, shared, limits }: Pick<SelectionCheck, 'fragments' | 'write' | 'shared' | 'limits'>,
): number => {
  const known = new Set(defaults.failures);
  let added = 0;
  for (const { optIn, packs } of optIns) {
    const report = checkSelection(root, { packs, fragments, write, described: defaults.starts, shared, limits });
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
  let selections: PackSelection[];
  try {
    selections = readPackSelections(process.cwd(), stack);
  } catch {
    // The defaults' run reports why the packs cannot be read.
    return validate(args);
  }
  const [defaults, ...optIns] = selections;
  const ids = optIns.flatMap(({ optIn }) => (optIn === undefined ? [] : [optIn]));
  const defaultPack = defaults?.packs[0]?.manifest.id;
  if (ids.length === 0 || !defaultPack) {
    return validate(args);
  }
  const count = Math.min(availableParallelism(), MAX_OPT_IN_SHARDS, ids.length);
  const size = Math.ceil(ids.length / count);
  const shardGroups = Array.from({ length: count }, (_, shard) => ids.slice(shard * size, (shard + 1) * size));
  const running = shardGroups
    .slice(1)
    .map((shardIds) => runShard([...args, ...shardIds.flatMap((id) => ['--pack', id])]));
  // Shard 0 runs in this process beside defaults so defaults is not checked a fifth time on an extra process.
  const status = validate([...args, '--pack', defaultPack, ...shardGroups[0]!.flatMap((id) => ['--pack', id])]);
  const shards = await Promise.all(running);
  for (const { output } of shards) {
    process.stdout.write(output);
  }
  return Math.max(status, ...shards.map(({ status: shard }) => shard));
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await validateEverySelection(process.argv.slice(2));
}
