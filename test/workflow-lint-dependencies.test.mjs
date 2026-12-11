import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKFLOWS = join(ROOT, '.github/workflows');
const WORKFLOW_FILE = /\.ya?ml$/;
const ROOT_CI_COMMAND = /\bnpm\s+run\s+ci(?:\s|$)/;
const CONTENT_CHECK_COMMAND = /\bnpm run content:check\b/;
const SHARED_CHECKS_COMMAND = /\bnpm run ci:checks\b/;
const PRE_PUSH_SHARED_CHECKS = /run_check 'npm run ci:checks' run ci:checks/;
const PINNED_DOWNLOADS_ACTION = '.github/actions/pinned-downloads';
const PINNED_DOWNLOADS_USES = `./${PINNED_DOWNLOADS_ACTION}`;
// `npm run setup` is the root script that runs every setup below, as developers and the browser shards do.
// `keyFiles` are every file whose change must miss the cache: the pin, a binary's setup script, and for the archives
// the mod manifests that choose which archives setup fetches.
/** @type {{ input: string, setup: RegExp, rootInstall?: true, path: string, keyFiles: string[] }[]} */
const PINNED_DOWNLOADS = [
  {
    input: 'jsonnet',
    setup: /\bjsonnet:setup\b|\bnpm run setup\b/,
    path: 'tools/jsonnet/bin',
    keyFiles: ['tools/jsonnet/runtime.json', 'tools/jsonnet/setup.mjs'],
  },
  {
    // The root postinstall installs the submodule's go-jsonnet, so every install of the repository root needs it.
    input: 'submodule-jsonnet',
    setup: /\bnpm run setup\b/,
    rootInstall: true,
    path: 'packages/skelly-assets/tools/jsonnet/bin',
    keyFiles: ['packages/skelly-assets/tools/jsonnet/runtime.json', 'packages/skelly-assets/tools/jsonnet/setup.mjs'],
  },
  {
    input: 'skelly-assets',
    setup: /\bassets:setup\b|\bnpm run setup\b/,
    path: 'tools/skelly-assets/archives',
    keyFiles: [
      'tools/skelly-assets/release.json',
      'packages/mods/*/pack/manifest.json',
      'packages/deadvox/mods/*/pack/manifest.json',
    ],
  },
  {
    input: 'workflow-linters',
    setup: /\bworkflows:(?:setup|lint)\b|\bnpm run setup\b/,
    path: 'tools/actionlint/bin',
    keyFiles: ['tools/actionlint/runtime.json', 'tools/actionlint/setup.mjs'],
  },
];
const TWIN_STORE_VARIABLE = /\bstore: process\.env\.(\w+)/;
const PREFIX_INSTALL = /\bnpm\s+ci\s+--prefix(?:=|\s+)([^\s\\]+)/g;
const CACHE_PATH_SEPARATOR = /\s+/;
const MARKDOWN_GLOB = /\.md$/;
const NPM_CI = /\bnpm\s+ci\b(?:\s+--prefix(?:=|\s+)([^\s\\]+))?/g;
/** @typedef {{ uses?: string, run?: string, 'working-directory'?: string, with?: Record<string, unknown> }} WorkflowStep */
/**
 * @typedef {{
 *   on?: Record<string, { paths?: string[], 'paths-ignore'?: string[] }>,
 *   jobs?: Record<string, { defaults?: { run?: { 'working-directory'?: string } }, steps?: WorkflowStep[] }>,
 * }} Workflow
 */

/** @param {string} path */
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
/**
 * @param {string} path
 * @returns {Workflow}
 */
const readWorkflow = (path) => parse(readFileSync(path, 'utf8'));
const workflowPaths = readdirSync(WORKFLOWS)
  .filter((file) => WORKFLOW_FILE.test(file))
  .map((file) => join(WORKFLOWS, file));
/**
 * @param {unknown} value
 * @param {(key: string, child: unknown) => void} visit
 */
const visitProperties = (value, visit) => {
  if (Array.isArray(value)) {
    for (const child of value) {
      visitProperties(child, visit);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      visit(key, child);
      visitProperties(child, visit);
    }
  }
};
/** @param {unknown} value */
const commandsIn = (value) => {
  /** @type {string[]} */
  const commands = [];
  visitProperties(value, (key, child) => {
    if (key === 'run' && typeof child === 'string') {
      commands.push(child);
    }
  });
  return commands;
};
/** @param {string[]} commands */
const installPrefixes = (commands) => {
  /** @type {Set<string>} */
  const prefixes = new Set();
  for (const command of commands) {
    for (const [, prefix] of command.matchAll(PREFIX_INSTALL)) {
      if (prefix) {
        prefixes.add(prefix);
      }
    }
  }
  return prefixes;
};
/** @param {Workflow} workflow */
const nodeCacheDependencyPathsIn = (workflow) =>
  Object.values(workflow.jobs ?? {}).flatMap((job) =>
    (job.steps ?? [])
      .filter(
        (step) =>
          typeof step.uses === 'string' &&
          step.uses.startsWith('actions/setup-node@') &&
          step.with?.['cache-dependency-path'] !== undefined,
      )
      .map((step) => {
        const path = step.with?.['cache-dependency-path'];
        return Array.isArray(path) ? path.join('\n') : String(path ?? '');
      }),
  );

const lintCommands = commandsIn(parse(read('.github/workflows/lint.yml')));
const requiredPrefixes = installPrefixes(lintCommands);
const packageScripts = JSON.parse(read('package.json')).scripts;

test('CI keeps the generated-content check while the pre-push hook runs the shared checks', () => {
  assert.match(packageScripts.ci, CONTENT_CHECK_COMMAND);
  assert.match(packageScripts.ci, SHARED_CHECKS_COMMAND);
  assert.match(read('.githooks/pre-push'), PRE_PUSH_SHARED_CHECKS);

  for (const commands of [lintCommands, commandsIn(parse(read('.github/workflows/pages.yml')))]) {
    assert.ok(
      commands.some((command) => ROOT_CI_COMMAND.test(command)),
      'CI workflow runs root CI',
    );
  }
});

test('every workflow running root CI installs lint workflow prefixes and caches their lockfiles', () => {
  assert.ok(requiredPrefixes.size > 0, 'lint workflow declares prefix installs');
  const runningRootCi = workflowPaths
    .map((path) => ({ path, workflow: readWorkflow(path) }))
    .filter(({ workflow }) => commandsIn(workflow).some((command) => ROOT_CI_COMMAND.test(command)));

  assert.ok(runningRootCi.length > 0, 'at least one workflow runs root CI');
  for (const { path, workflow } of runningRootCi) {
    const installed = installPrefixes(commandsIn(workflow));
    assert.deepEqual(
      [...requiredPrefixes].filter((prefix) => !installed.has(prefix)),
      [],
      `${path} must install all npm prefixes installed by lint.yml`,
    );

    for (const cachePaths of nodeCacheDependencyPathsIn(workflow)) {
      const entries = new Set(cachePaths.split(CACHE_PATH_SEPARATOR).filter(Boolean));
      const missing = [...requiredPrefixes].filter((prefix) => !entries.has(`${prefix}/package-lock.json`));
      assert.deepEqual(missing, [], `${path} cache-dependency-path must include every lint prefix lockfile`);
    }
  }
});

test('lint runs the root typecheck on every change but Markdown, so package jobs need not repeat it', () => {
  const triggers = readWorkflow(join(WORKFLOWS, 'lint.yml')).on ?? {};
  for (const trigger of ['push', 'pull_request']) {
    const filter = triggers[trigger];
    assert.ok(filter, `lint runs on ${trigger}`);
    assert.equal(filter.paths, undefined, `lint's ${trigger} trigger must not filter by paths`);
    assert.deepEqual(
      (filter['paths-ignore'] ?? []).filter((glob) => !MARKDOWN_GLOB.test(glob)),
      [],
      `lint's ${trigger} trigger may ignore only Markdown`,
    );
  }
});

for (const download of PINNED_DOWNLOADS) {
  test(`every ${download.input} setup follows a cache of its pinned download that lets setup skip it`, () => {
    // A GitHub releases outage must not fail CI, so a job that runs a setup restores its downloads first.
    const action = parse(read(`${PINNED_DOWNLOADS_ACTION}/action.yml`));
    const cacheStep = action.runs.steps.find((/** @type {WorkflowStep} */ step) => step.with?.path === download.path);
    assert.ok(cacheStep, `the action caches ${download.path}`);
    assert.equal(
      cacheStep.if,
      `\${{ inputs.${download.input} == 'true' }}`,
      `the ${download.path} cache is gated on its own ${download.input} input`,
    );
    for (const file of download.keyFiles) {
      assert.ok(
        String(cacheStep.with?.key).includes(`'${file}'`),
        `the ${download.path} cache key hashes ${file}, so a change to it downloads fresh`,
      );
    }

    let installs = 0;
    for (const path of workflowPaths) {
      for (const [jobId, job] of Object.entries(readWorkflow(path).jobs ?? {})) {
        const steps = job.steps ?? [];
        steps.forEach((step, index) => {
          if (typeof step.run !== 'string') {
            return;
          }
          const directory = step['working-directory'] ?? job.defaults?.run?.['working-directory'] ?? '.';
          const installsRoot =
            download.rootInstall &&
            [...step.run.matchAll(NPM_CI)].some(
              ([, prefix]) => resolve(ROOT, directory, prefix ?? '.') === resolve(ROOT),
            );
          if (!(installsRoot || download.setup.test(step.run))) {
            return;
          }
          installs += 1;
          const restored = steps
            .slice(0, index)
            .some(
              (earlier) =>
                earlier.uses === PINNED_DOWNLOADS_USES &&
                String(earlier.with?.[download.input] ?? action.inputs[download.input].default) === 'true',
            );
          assert.ok(restored, `${path} ${jobId}: setup needs a preceding ${download.input} cache restore`);
        });
      }
    }
    assert.ok(installs > 0, `at least one workflow runs the ${download.input} setup`);
  });
}

test('every root install restores the Jsonnet twin store its postinstall reads', () => {
  // A cold twin compile filled the install step's bound (#2543); the root installs are those the submodule-jsonnet
  // test above finds, so the store rides on that input. See `docs/browser-ci.md`, "Jsonnet twin store".
  const variable = TWIN_STORE_VARIABLE.exec(read('packages/skelly-assets/tools/sources.mjs'))?.[1];
  assert.ok(variable, 'sources.mjs reads its store folder from the environment');
  const action = parse(read(`${PINNED_DOWNLOADS_ACTION}/action.yml`));
  const steps = /** @type {(WorkflowStep & { if?: string })[]} */ (action.runs.steps);
  const gate = `\${{ inputs.submodule-jsonnet == 'true' }}`;
  const exported = new RegExp(`\\b${variable}=\\$RUNNER_TEMP/([^"\\s]+)`);
  const exportIndex = steps.findIndex((step) => step.if === gate && exported.test(step.run ?? ''));
  assert.ok(exportIndex >= 0, `the action exports ${variable} under the submodule-jsonnet input`);
  const folder = exported.exec(steps[exportIndex]?.run ?? '')?.[1];
  const cached = steps
    .slice(exportIndex + 1)
    .some((step) => step.if === gate && step.with?.path === `\${{ runner.temp }}/${folder}`);
  assert.ok(cached, `the action then restores ${folder}, the folder ${variable} names`);
});
