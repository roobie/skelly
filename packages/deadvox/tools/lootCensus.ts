// biome-ignore-all lint/correctness/noNodejsModules: This command-line tool runs in Node.js.
// Builds a start's site for given seeds, as the game does, and writes a Markdown census of its loot points and what
// they roll. What it answers and when to run it: `docs/loot-census.md`.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildRegistry, type Registry } from '@skelly/engine/content';
import { LOOT_TIERS, lootPointStream, lootSpawnPoint, rollLoot } from '@skelly/engine/inventory';
import { admitPacks } from '@skelly/engine/packs';
import { makeConfig } from '@skelly/engine/session';
import { ScenarioCitySite } from '@skelly/engine/sim';
import { AuthoredSite, type BuildingOrigin, buildRunSite, footprint } from '@skelly/engine/world';
import { type CensusPoint, type CensusRoll, renderCensus, renderFocusedCensus } from './lootCensusReport.ts';
import { readBundledPacks } from './readBundledPacks.ts';

const STACK = 'skelly.deadvox';
const packageRoot = resolve(import.meta.dirname, '..');

type Content = ReturnType<typeof buildRegistry>;

const readContent = (): Content => {
  const content = buildRegistry(admitPacks(readBundledPacks(packageRoot, STACK)).sources);
  if (content.issues.length > 0) {
    throw new Error(content.issues.map(({ source, path, message }) => `${source} ${path}: ${message}`).join('\n'));
  }
  return content;
};

const originClass = (origin: BuildingOrigin | undefined): string => {
  switch (origin?.role) {
    case 'cell':
      return origin.pool;
    case 'ask':
      return origin.pool === undefined ? `ask ${origin.ask}` : `ask ${origin.ask} from ${origin.pool}`;
    case 'compound':
      return `compound ${origin.ask}`;
    case 'transition':
      return `link ${origin.link}`;
    default:
      return 'authored';
  }
};

const rollOf = (registry: Registry, item: string, count: number): CensusRoll => {
  const tiers = registry.itemEconomy.get(item)?.tiers ?? [];
  const first = LOOT_TIERS.find((tier) => tiers.includes(tier));
  return { item, count, tier: first ?? 'unranked', category: registry.items.get(item)?.category ?? 'unknown' };
};

/** Every loot point the start's site stocks for one seed, rolled as the game rolls it. */
const censusPoints = (content: Content, start: string, seed: number): { site: string; points: CensusPoint[] } => {
  const { registry } = content;
  // The view radius streams the world around the player; the site and its loot do not depend on it.
  const config = makeConfig(seed, 64, { ...content, defaultStart: start });
  const site = buildRunSite(config, registry);
  if (!(site instanceof AuthoredSite || site instanceof ScenarioCitySite)) {
    throw new Error(`Start "${start}" builds no site with placed buildings`);
  }
  const composition = site instanceof AuthoredSite ? site.composition : undefined;
  const points = site.placements.flatMap((placement, index) => {
    const [width, depth] = footprint(placement);
    const [x, , z] = placement.origin;
    const distance = Math.hypot(
      (x + width / 2) * config.scale.blockSize - site.spawn.pos[0],
      (z + depth / 2) * config.scale.blockSize - site.spawn.pos[2],
    );
    const declaredTier = placement.template.lootContext.tier;
    const declared = site.buildingLoot(index, placement.template.lootContext);
    const destinationClass = site instanceof AuthoredSite ? originClass(composition?.buildings[index]) : 'city';
    return site.buildingLoot(index).map((source, at): CensusPoint => {
      const point = lootSpawnPoint(source);
      return {
        seed,
        placement: index,
        distance,
        building: placement.template.id,
        destinationClass,
        channel: point.channel,
        at: point.destination,
        usage: point.context.usage,
        placedTier: point.context.tier,
        lowerTiers: point.context.lowerTiers === true,
        declaredTier: declared[at]?.context.tier ?? declaredTier,
        handedTier: placement.lootContext?.tier ?? declaredTier,
        supply: point.supply.kind,
        rolls: rollLoot(registry, point, lootPointStream(seed, point)).map(({ type, count }) =>
          rollOf(registry, type, count),
        ),
      };
    });
  });
  return { site: config.site, points };
};

const USAGE =
  'Usage: npm run census:loot -- --start <start-id> --seed <n> [--seed <n>...] [--item <id>...] [--out <file.md>]';

/** The run the arguments ask for; none when they name no start, no seed, a seed twice or a seed that is no integer. */
export const censusArgs = (
  args: readonly string[],
): { start: string; seeds: number[]; items: string[]; out: string | undefined } | undefined => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      start: { type: 'string' },
      seed: { type: 'string', multiple: true },
      item: { type: 'string', multiple: true },
      out: { type: 'string' },
    },
  });
  const seeds = (values.seed ?? []).map(Number);
  // A seed given twice would be built twice and counted twice under one section.
  const valid = seeds.length > 0 && new Set(seeds).size === seeds.length && seeds.every(Number.isInteger);
  return values.start !== undefined && valid
    ? { start: values.start, seeds, items: [...new Set(values.item)], out: values.out }
    : undefined;
};

const main = (args: readonly string[]): number => {
  const run = censusArgs(args);
  if (run === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  const content = readContent();
  for (const item of run.items) {
    if (!content.registry.items.has(item)) {
      process.stderr.write(`Unknown item: ${item}\n`);
      return 1;
    }
  }
  const runs = run.seeds.map((seed) => censusPoints(content, run.start, seed));
  const census = {
    start: run.start,
    site: runs[0]!.site,
    seeds: run.seeds,
    points: runs.flatMap(({ points }) => points),
  };
  const report = run.items.length > 0 ? renderFocusedCensus(census, run.items) : renderCensus(census);
  const { out } = run;
  if (out === undefined) {
    process.stdout.write(report);
  } else {
    // biome-ignore lint/style/noProcessEnv: npm runs the script in the package, so a relative path is taken from where npm was called.
    writeFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), out), report);
  }
  return 0;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
