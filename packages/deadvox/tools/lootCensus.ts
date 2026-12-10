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
import { AuthoredSite, type BuildingOrigin, buildRunSite } from '@skelly/engine/world';
import { type CensusPoint, type CensusRoll, renderCensus } from './lootCensusReport.ts';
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
    const declaredTier = placement.template.lootContext.tier;
    const declared = site.buildingLoot(index, placement.template.lootContext);
    const destinationClass = site instanceof AuthoredSite ? originClass(composition?.buildings[index]) : 'city';
    return site.buildingLoot(index).map((source, at): CensusPoint => {
      const point = lootSpawnPoint(source);
      return {
        seed,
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

const USAGE = 'Usage: npm run census:loot -- --start <start-id> --seed <n> [--seed <n>...] [--out <file.md>]';

const main = (args: readonly string[]): number => {
  const { values } = parseArgs({
    args: [...args],
    options: { start: { type: 'string' }, seed: { type: 'string', multiple: true }, out: { type: 'string' } },
  });
  const seeds = (values.seed ?? []).map(Number);
  if (values.start === undefined || seeds.length === 0 || seeds.some((seed) => !Number.isInteger(seed))) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  const content = readContent();
  const runs = seeds.map((seed) => censusPoints(content, values.start!, seed));
  const report = renderCensus({
    start: values.start,
    site: runs[0]!.site,
    seeds,
    points: runs.flatMap(({ points }) => points),
  });
  if (values.out === undefined) {
    process.stdout.write(report);
  } else {
    // biome-ignore lint/style/noProcessEnv: npm runs the script in the package, so a relative path is taken from where npm was called.
    writeFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), values.out), report);
  }
  return 0;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
