import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { saveControllerGroups } from '../packages/deadvox/test/browser/save-controller-groups.mjs';
import { defaultGroups } from '../packages/deadvox/test/browser/vehicle-feasibility-groups.mjs';
import { compareCodeUnits } from '../packages/engine/src/core/codeUnitOrder.ts';

/** @typedef {{ env: Record<string, string>, command: string }} Stage */
/** @typedef {{ name?: string, if?: string, run?: string, env?: Record<string, string> }} WorkflowStep */
/**
 * @typedef {{
 *   uses: string,
 *   with: { shard: string },
 *   strategy: { 'fail-fast': boolean, matrix: { shard: string[] } },
 * }} BrowserMatrixJob
 */

/**
 * @param {unknown} condition
 * @param {string} [message]
 * @returns {asserts condition}
 */
function requireValue(condition, message = 'Invalid browser CI definition') {
  if (!condition) {
    throw new Error(message);
  }
}
/**
 * @param {unknown} value
 * @param {unknown} expected
 * @param {string} [message]
 */
const requireEqual = (value, expected, message) => requireValue(isDeepStrictEqual(value, expected), message);

export const quarantinedScripts = {
  'test:browser:chromium:opfs-continue': 'Intermittent production reload timeout after pagehide checkpoint; #1721.',
  'test:browser:chromium:full-auto': 'Outruns its one-minute CI step budget; #1781.',
  'test:browser:chromium:gauntlet-save': 'Intermittent readiness stall after death and reload; #2112.',
  'test:browser:chromium:mod-selection': 'Intermittent stall as the mod selection page loads; #2677.',
  'test:browser:optic-pixel': 'Intermittent scope-zoom and fixed-sight pixel contract step timeouts; #1812.',
  'test:browser:chromium:navigation': 'Intermittent bfcache navigation stage timeout; #706.',
  'test:browser:feasibility:driving-firefox': 'Unexplained Firefox stall in the vehicle driving comparison; #2670.',
};

const whitespace = /\s+/;
const assignment = /^[A-Z][A-Z0-9_]*=/;
const relativeNode = /^node \.\//;
/** @param {string} body */
const expression = (body) => `\${{ ${body} }}`;

/**
 * Removes a leading `timeout`, its options and its duration.
 * @param {string[]} words
 */
function dropTimeout(words) {
  words.shift();
  while (words[0]?.startsWith('-')) {
    // `-k` and `-s` take a value; long options carry theirs after `=`.
    if (['-k', '-s'].includes(words.shift() ?? '')) {
      words.shift();
    }
  }
  words.shift();
}

/**
 * @param {string} text
 * @returns {Stage}
 */
export function parseCommand(text) {
  const words = text.trim().split(whitespace);
  /** @type {Record<string, string>} */
  const env = {};
  for (let [word] = words; word !== undefined; [word] = words) {
    if (assignment.test(word)) {
      words.shift();
      const separator = word.indexOf('=');
      env[word.slice(0, separator)] = word.slice(separator + 1);
    } else if (word === 'timeout') {
      dropTimeout(words);
    } else if (word === 'xvfb-run') {
      words.splice(0, words[1] === '-a' ? 2 : 1);
    } else {
      break;
    }
  }
  return { env, command: words.join(' ').replace(relativeNode, 'node ') };
}

/** @param {Stage} stage */
export const describeStage = ({ env, command }) =>
  [
    ...Object.entries(env)
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([key, value]) => `${key}=${value}`),
    command,
  ].join(' ');
/** @param {string} script */
export const stagesOf = (script) => script.split('&&').map(parseCommand);
/** @param {Stage} stage */
const isBrowser = ({ command }) => command.startsWith('node test/browser/');
/** @param {WorkflowStep} step */
const stepStages = (step) =>
  stagesOf(step.run ?? '')
    .map((stage) => ({ ...stage, env: { ...step.env, ...stage.env } }))
    .filter(isBrowser);
/** @type {Readonly<Record<string, readonly string[]>>} */
const groupedCommands = {
  'node test/browser/vehicle-feasibility.mjs': defaultGroups,
};
const saveControllerScript = 'node test/browser/save-controller-regressions.mjs';
const expectedSaveControllerStages = saveControllerGroups
  .map((group) => `${saveControllerScript} ${group}`)
  .sort(compareCodeUnits);
const npmScriptAlias =
  /^npm(?:\s+(?:-s|--silent))*\s+(?:run|run-script)(?:\s+(?:-s|--silent))*\s+(\S+)(?:\s+--\s+(.+))?$/;

/** @param {string} command */
const isSaveControllerCommand = (command) =>
  command === saveControllerScript || command.startsWith(`${saveControllerScript} `);

/**
 * @param {string} script
 * @param {Record<string, string>} scripts
 * @param {ReadonlySet<string>} seen
 * @returns {Stage[]}
 */
function expandScriptStages(script, scripts, seen) {
  return stagesOf(script).flatMap((stage) => {
    const [, target, extraArgs] = stage.command.match(npmScriptAlias) ?? [];
    if (!(target && Object.hasOwn(scripts, target))) {
      return [stage];
    }
    requireValue(!seen.has(target), `cyclic browser script alias: ${target}`);
    const targetScript = scripts[target];
    if (targetScript === undefined) {
      return [stage];
    }
    const nextSeen = new Set(seen);
    nextSeen.add(target);
    const expanded = expandScriptStages(
      extraArgs === undefined ? targetScript : `${targetScript} ${extraArgs}`,
      scripts,
      nextSeen,
    );
    return expanded.map((child) => ({ ...child, env: { ...stage.env, ...child.env } }));
  });
}

/**
 * @param {string[]} stages
 * @param {string} label
 */
function requireSaveControllerGroupsOnce(stages, label) {
  const scheduled = stages
    .filter((stage) => isSaveControllerCommand(parseCommand(stage).command))
    .sort(compareCodeUnits);
  requireEqual(
    scheduled,
    expectedSaveControllerStages,
    `${label} must schedule each save-controller group exactly once`,
  );
}

/**
 * @param {Record<string, string>} scripts
 * @returns {Record<string, Stage[]>}
 */
export function browserStagesOfScripts(scripts) {
  /** @type {Record<string, Stage[]>} */
  const declared = {};
  for (const [name, script] of Object.entries(scripts)) {
    const stages = expandScriptStages(script, scripts, new Set([name]))
      .filter(isBrowser)
      .flatMap((stage) => {
        const groups = groupedCommands[stage.command];
        return groups ? groups.map((group) => ({ ...stage, command: `${stage.command} ${group}` })) : [stage];
      });
    if (stages.length > 0) {
      declared[name] = stages;
    }
  }
  return declared;
}

const routePattern = /^\$\{\{ inputs\.shard == '([\w-]+)' \}\}$/;
const diagnosticRoutePattern = /^\$\{\{ !cancelled\(\) && \(inputs\.shard == '([\w-]+)'\) \}\}$/;
const reusablePath = './.github/workflows/deadvox-browser.yml';

/** @param {{ browser: BrowserMatrixJob }} jobs */
const matrixShards = (jobs) => {
  requireEqual(jobs.browser.uses, reusablePath, 'matrix must execute the checked reusable workflow');
  requireEqual(jobs.browser.with.shard, expression('matrix.shard'));
  requireValue(!('if' in jobs.browser), 'matrix must not be draft-gated');
  requireEqual(jobs.browser.strategy['fail-fast'], false, 'a failed shard must not cancel its siblings');
  const shards = jobs.browser.strategy.matrix.shard;
  requireValue(Array.isArray(shards) && shards.length > 0, 'empty shard matrix');
  return shards;
};

/**
 * @param {string} reusable
 * @param {string[]} shards
 */
const partitionSteps = (reusable, shards) => {
  /** @type {WorkflowStep[]} */
  const steps = Object.values(parse(reusable).jobs).flatMap((job) => {
    requireValue(
      !('if' in job || 'continue-on-error' in job || 'env' in job),
      'reusable job cannot silently alter coverage',
    );
    return job.steps;
  });
  /** @type {string[]} */
  const full = [];
  /** @type {Record<string, string[]>} */
  const partition = Object.fromEntries(shards.map((name) => [name, []]));
  for (const step of steps) {
    const stages = stepStages(step);
    if (stages.length === 0) {
      continue;
    }
    requireValue(!('continue-on-error' in step), 'browser failures cannot be optional');
    const [, route] = step.if?.match(routePattern) ?? step.if?.match(diagnosticRoutePattern) ?? [];
    const shard = route && Object.hasOwn(partition, route) ? partition[route] : undefined;
    requireValue(shard, `unsupported browser route: ${step.if}`);
    for (const stage of stages) {
      const key = describeStage(stage);
      full.push(key);
      shard.push(key);
    }
  }
  return { full, partition };
};

/**
 * @param {{ caller: string, reusable: string, scripts: Record<string, string> }} sources
 */
export function browserManifest({ caller, reusable, scripts }) {
  const shards = matrixShards(parse(caller).jobs);
  const { full, partition } = partitionSteps(reusable, shards);
  const declared = browserStagesOfScripts(scripts);
  const hasLocalUiBrowser = Object.hasOwn(scripts, 'test:ui-browser');
  const checksSaveController =
    hasLocalUiBrowser ||
    full.some((stage) => isSaveControllerCommand(parseCommand(stage).command)) ||
    Object.values(declared)
      .flat()
      .some(({ command }) => isSaveControllerCommand(command));
  if (checksSaveController) {
    requireValue(hasLocalUiBrowser, 'test:ui-browser must declare the local browser path');
    requireSaveControllerGroupsOnce((declared['test:ui-browser'] ?? []).map(describeStage), 'test:ui-browser');
    requireSaveControllerGroupsOnce(full, 'full workflow');
  }
  const expected = new Set(
    Object.entries(declared)
      .filter(([name]) => !Object.hasOwn(quarantinedScripts, name))
      .flatMap(([, stages]) => stages.map(describeStage)),
  );
  requireValue(expected.size > 0 && full.length > 0, 'no browser cases observed');
  requireEqual(
    [...new Set(full)].sort(),
    [...expected].sort(),
    'full workflow differs from enabled package-script cases',
  );
  requireEqual(full.length, new Set(full).size, 'full workflow runs a case twice');
  const union = shards.flatMap((name) => partition[name] ?? []);
  requireEqual([...union].sort(), [...full].sort(), 'shard union must run every full-suite case exactly once');
  requireValue(
    shards.every((name) => (partition[name]?.length ?? 0) > 0),
    'empty shard',
  );
  return { full, partition };
}

export function repositoryManifest(root = dirname(dirname(fileURLToPath(import.meta.url)))) {
  /** @param {string} path */
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const { scripts } = JSON.parse(read('packages/deadvox/package.json'));
  requireValue(Object.hasOwn(scripts, 'test:ui-browser'), 'test:ui-browser must declare the local browser path');
  return browserManifest({
    caller: read('.github/workflows/deadvox.yml'),
    reusable: read('.github/workflows/deadvox-browser.yml'),
    scripts,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${JSON.stringify(repositoryManifest(), null, 2)}\n`);
}
