import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { saveControllerGroups } from '../packages/deadvox/test/browser/save-controller-groups.mjs';
import { FEASIBILITY_ENGINES } from '../packages/deadvox/test/browser/vehicle-feasibility-groups.mjs';
import { reserveDistinctPorts } from '../packages/deadvox/tools/browser-ports.mjs';
import {
  browserManifest,
  browserStagesOfScripts,
  describeStage,
  parseCommand,
  quarantinedScripts,
  repositoryManifest,
} from './browser-ci-manifest.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { scripts } = JSON.parse(readFileSync(join(ROOT, 'packages/deadvox/package.json'), 'utf8'));
const browserStages = browserStagesOfScripts(scripts);
const customChromiumSelection = /\b(?:executablePath|CHROME_BIN)\b|channel\s*:\s*(?!\s*['"]chromium['"])/;
const stageScriptPathPattern = /^node (\S+\.mjs)\b/;
const directChromiumLaunchPattern = /\bchromium\.launch\s*\(/;
const sharedChromiumLaunchPattern = /\blaunchChromium\s*\(/;
const helperChromiumLaunchPattern = /chromium\.launch\s*\(/;
const unhandledRejectionListenerPattern = /process\.(?:once|on)\(['"]unhandledRejection['"]/;
/** @param {string} body */
const expression = (body) => `\${{ ${body} }}`;
const browserStagePaths = [
  ...new Set(
    Object.values(browserStages)
      .flat()
      .map(({ command }) => {
        const scriptPath = command.match(stageScriptPathPattern)?.[1];
        if (!scriptPath) {
          throw new Error(`Browser stage command has no script path: ${command}`);
        }
        return scriptPath;
      }),
  ),
];
const covered = new Set(repositoryManifest(ROOT).full);
/** @param {import('./browser-ci-manifest.mjs').Stage[]} stages */
const uncovered = (stages) => stages.map(describeStage).filter((stage) => !covered.has(stage));

const missingCase = /enabled package-script cases/;
const duplicateCase = /exactly once/;
const unsupportedRoute = /unsupported browser route/;
const saveControllerSchedule = /schedule each save-controller group exactly once/;
const cyclicScriptAlias = /cyclic browser script alias/;
const saveControllerCommand = 'node test/browser/save-controller-regressions.mjs';
const playwrightInstallCommand = /\bnpx playwright install(?:\s|$)/;
const withDepsFlag = /--with-deps\b/;
const viteBuildCommand = /\bvite build\b/;
const validateCommand = /\bnpm run validate\b|\bsrc\/cli\/validate\.ts\b/;
const timeoutSeconds = /^timeout (?:-\S+(?: \d+)? )*(\d+) /;
const killingTimeout = /^timeout -k \d+ /;
const handPickedInstallCommand = /\bnpm (?:ci|install)\b|\b(?:jsonnet|assets|workflows):setup\b|\bsubmodule update\b/;

const partitionFixture = () => ({
  caller: {
    jobs: {
      browser: {
        uses: './.github/workflows/deadvox-browser.yml',
        strategy: { 'fail-fast': false, matrix: { shard: ['alpha', 'beta'] } },
        with: { shard: expression('matrix.shard') },
      },
    },
  },
  reusable: {
    jobs: {
      run: {
        steps: [
          {
            if: expression("inputs.shard == 'alpha'"),
            run: 'node test/browser/a.mjs',
          },
          {
            if: expression("inputs.shard == 'beta'"),
            run: 'node test/browser/b.mjs',
          },
        ],
      },
    },
  },
  scripts: { 'test:browser': 'node test/browser/a.mjs && node test/browser/b.mjs' },
});
/** @param {{ caller: unknown, reusable: unknown, scripts: Record<string, string> }} fixture */
const manifestOf = (fixture) =>
  browserManifest({ ...fixture, caller: stringify(fixture.caller), reusable: stringify(fixture.reusable) });

const saveControllerFixture = () => ({
  caller: {
    jobs: {
      browser: {
        uses: './.github/workflows/deadvox-browser.yml',
        strategy: { 'fail-fast': false, matrix: { shard: ['save-other'] } },
        with: { shard: expression('matrix.shard') },
      },
    },
  },
  reusable: {
    jobs: {
      run: {
        steps: saveControllerGroups.map((group) => ({
          name: `Save-controller ${group} browser regressions`,
          if: expression("inputs.shard == 'save-other'"),
          'timeout-minutes': 2,
          run: `${saveControllerCommand} ${group}`,
        })),
      },
    },
  },
  /** @type {Record<string, string>} */
  scripts: {
    'test:ui-browser': saveControllerGroups
      .map((group) => `timeout 120 ${saveControllerCommand} ${group}`)
      .join(' && '),
  },
});

describe('browser port reservation', () => {
  it('keeps the Vite port reserved while selecting a distinct Chrome port', async () => {
    const held = new Set();
    const reserve = () => {
      const port = held.has(36_483) ? 36_484 : 36_483;
      assert.equal(held.has(port), false);
      held.add(port);
      return Promise.resolve({
        port,
        close: () => {
          held.delete(port);
          return Promise.resolve();
        },
      });
    };
    const ports = await reserveDistinctPorts({ reserve });
    assert.deepEqual([ports.port, ports.cdpPort], [36_483, 36_484]);
    assert.deepEqual([...held].sort(), [36_483, 36_484]);
    await ports.release();
    assert.deepEqual([...held], []);
  });
});

describe('deadvox browser CI coverage', () => {
  it('installs browser shards through the root setup, not hand-picked install steps', () => {
    const { steps } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8')).jobs.run;
    /** @type {string[]} */
    const runs = steps.map(({ run = '' }) => run);

    assert.ok(runs.includes('npm run setup'), 'browser job installs with the root setup');
    assert.deepEqual(
      runs.filter((run) => handPickedInstallCommand.test(run)),
      [],
      'browser job repeats none of the setup pieces by hand',
    );
  });

  it('validates and builds the production bundle once per run, in the fast job', () => {
    const browserWorkflow = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8'));
    const deadvoxWorkflow = parse(readFileSync(join(ROOT, '.github/workflows/deadvox.yml'), 'utf8'));
    /** @param {{ run?: string }[]} steps */
    const runsOf = (steps) => steps.map(({ run = '' }) => run);
    const fastRuns = runsOf(deadvoxWorkflow.jobs.fast.steps);
    const browserRuns = runsOf(browserWorkflow.jobs.run.steps);
    const pagesRuns = runsOf(parse(readFileSync(join(ROOT, '.github/workflows/pages.yml'), 'utf8')).jobs.build.steps);

    assert.equal(fastRuns.filter((run) => viteBuildCommand.test(run)).length, 1, 'the fast job builds once');
    assert.deepEqual(
      [...fastRuns, ...browserRuns, ...pagesRuns].filter((run) => validateCommand.test(run)),
      [],
      'the bundle stamp is the only validate run',
    );
    assert.deepEqual(
      browserRuns.filter((run) => viteBuildCommand.test(run)),
      [],
      'browser shards serve the fast build',
    );
    assert.equal(deadvoxWorkflow.jobs.fast.outputs, undefined, 'no browser stage needs a production bundle');
    assert.deepEqual(
      browserWorkflow.jobs.run.steps.filter(({ uses = '' }) => uses.startsWith('actions/download-artifact')),
      [],
      'no browser shard downloads an unused production bundle',
    );
  });

  it('keeps Playwright installs apt-free and bounds Deadvox CI jobs', () => {
    const browserWorkflow = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8'));
    const deadvoxWorkflow = parse(readFileSync(join(ROOT, '.github/workflows/deadvox.yml'), 'utf8'));
    const installSteps = browserWorkflow.jobs.run.steps.filter(({ run = '' }) => playwrightInstallCommand.test(run));

    assert.ok(installSteps.length > 0, 'browser workflow declares Playwright browser installs');
    for (const step of installSteps) {
      assert.doesNotMatch(step.run, withDepsFlag, 'browser install must not run apt per shard');
      assert.ok(Object.hasOwn(step, 'timeout-minutes'), 'browser install has a finite step bound');
    }
    assert.ok(Object.hasOwn(browserWorkflow.jobs.run, 'timeout-minutes'), 'browser shards have a finite job bound');
    assert.ok(Object.hasOwn(deadvoxWorkflow.jobs.fast, 'timeout-minutes'), 'fast job has a finite job bound');
    assert.ok(Object.hasOwn(deadvoxWorkflow.jobs.check, 'timeout-minutes'), 'aggregate check has a finite job bound');
  });

  it('runs every unit shard 1/N to N/N once, so no slice of the unit suite is silently skipped', () => {
    const { unit } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox.yml'), 'utf8')).jobs;
    const shards = unit.strategy.matrix.shard;

    assert.ok(Array.isArray(shards) && shards.length > 0, 'unit matrix lists shards');
    const expected = Array.from(shards, (_, index) => `${index + 1}/${shards.length}`);
    assert.deepEqual([...shards].sort(), expected.sort(), 'unit matrix lists each shard of the suite exactly once');
    assert.ok(
      unit.steps.some(({ run = '' }) => run.includes(`--shard=${expression('matrix.shard')}`)),
      'unit step runs the matrix shard',
    );
  });

  it('runs each feasibility group and engine in its own bounded stages-shard step', () => {
    /** @type {{ steps: (import('./browser-ci-manifest.mjs').WorkflowStep & { 'timeout-minutes'?: number })[] }} */
    const { steps } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8')).jobs.run;
    const groups = browserStages['test:browser:feasibility'];
    assert.ok(groups && groups.length > 1, 'the local default expands into separate CI groups');
    for (const { command } of groups) {
      const matching = steps.filter(({ run = '' }) => parseCommand(run).command === command);
      assert.equal(matching.length, 1, `${command} has a step of its own`);
      const [step] = matching;
      assert.ok(step);
      assert.equal(step.if, expression("inputs.shard == 'stages'"));
      assert.ok((step['timeout-minutes'] ?? 0) > 0, 'each group has a finite bound');
    }
  });

  it('launches one browser engine per feasibility step, so a stalled engine cannot spend the bound of another', () => {
    /** @type {{ steps: import('./browser-ci-manifest.mjs').WorkflowStep[] }} */
    const { steps } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8')).jobs.run;
    const feasibilityCommands = steps
      .map(({ run = '' }) => parseCommand(run).command)
      .filter((command) => command.startsWith('node test/browser/vehicle-feasibility.mjs'));
    assert.ok(feasibilityCommands.length > 0, 'the workflow runs the feasibility stage');
    for (const command of feasibilityCommands) {
      const engines = command.split(' ').filter((word) => FEASIBILITY_ENGINES.includes(word));
      assert.equal(engines.length, 1, `${command} names exactly one browser engine`);
    }
  });

  it('normalizes a leading ./ and stage wrappers', () => {
    assert.deepEqual(parseCommand('SAVE_AUTOSAVE_ONLY=1 xvfb-run -a timeout 300 node ./test/browser/x.mjs'), {
      env: { SAVE_AUTOSAVE_ONLY: '1' },
      command: 'node test/browser/x.mjs',
    });
    assert.deepEqual(parseCommand('timeout -k 2 18 node test/browser/x.mjs a b'), {
      env: {},
      command: 'node test/browser/x.mjs a b',
    });
  });

  it('kills a browser step whose timeout wrapper is tighter than its step limit, once a short grace runs out', () => {
    /** @type {{ steps: (import('./browser-ci-manifest.mjs').WorkflowStep & { 'timeout-minutes'?: number })[] }} */
    const { steps } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8')).jobs.run;
    const tighter = steps.filter(({ run = '', 'timeout-minutes': minutes = 0 }) => {
      const [, seconds] = run.match(timeoutSeconds) ?? [];
      return seconds !== undefined && Number(seconds) < minutes * 60;
    });
    assert.ok(tighter.length > 0, 'the workflow has steps bounded below their minutes');
    for (const { name, run = '' } of tighter) {
      assert.match(run, killingTimeout, `${name} escalates to a kill`);
    }
  });

  it('selects stages from actual browser command content', () => {
    assert.deepEqual(
      browserStagesOfScripts({
        misleadingName: 'node test/browser/a.mjs && npm run lint && CHECK=1 node test/browser/b.mjs',
        'test:browser:not-actually-browser': 'node tools/unit.mjs',
      }),
      {
        misleadingName: [
          { env: {}, command: 'node test/browser/a.mjs' },
          { env: { CHECK: '1' }, command: 'node test/browser/b.mjs' },
        ],
      },
    );
  });

  it('routes browser stages through the managed Chromium helper without system selection', () => {
    const sources = browserStagePaths.map((path) => ({
      path,
      source: readFileSync(join(ROOT, 'packages/deadvox', path), 'utf8'),
    }));
    for (const { path, source } of sources) {
      assert.doesNotMatch(source, customChromiumSelection, `${path} must not select a system browser`);
      assert.doesNotMatch(source, directChromiumLaunchPattern, `${path} must use launchChromium`);
      assert.match(source, sharedChromiumLaunchPattern, `${path} must use launchChromium`);
    }
    const helper = readFileSync(join(ROOT, 'packages/deadvox/test/browser/chromium.mjs'), 'utf8');
    assert.match(helper, helperChromiumLaunchPattern, 'the shared helper owns Chromium launch');
    assert.doesNotMatch(helper, unhandledRejectionListenerPattern, 'the helper must not swallow floating rejections');
  });

  it('installs and caches Playwright Chromium on every browser shard', () => {
    /** @type {{ jobs: { run: { steps: import('./browser-ci-manifest.mjs').WorkflowStep[] } } }} */
    const {
      jobs: {
        run: { steps },
      },
    } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8'));
    const cache = steps.find(({ name }) => name === 'Cache Playwright Chromium');
    const install = steps.find(({ run }) => run === 'npx playwright install chromium');
    assert.ok(cache && install, 'the managed browser has both cache and install steps');
    assert.equal(cache.if, undefined);
    assert.equal(install.if, undefined, 'all browser shards install the Chromium they cache');
  });

  it('preserves shard coverage for noncancelled diagnostics without accepting a widened route', () => {
    const fixture = partitionFixture();
    const expected = manifestOf(fixture);
    const [, betaStep] = fixture.reusable.jobs.run.steps;
    assert.ok(betaStep);
    betaStep.if = expression("!cancelled() && (inputs.shard == 'beta')");
    assert.deepEqual(manifestOf(fixture), expected);
    betaStep.if = expression("!cancelled() || (inputs.shard == 'beta')");
    assert.throws(() => manifestOf(fixture), unsupportedRoute);
  });

  it('rejects a missing case or a case executed in duplicate shards', () => {
    const fixture = partitionFixture();
    const plan = manifestOf(fixture);
    assert.deepEqual(Object.values(plan.partition).flat().sort(), plan.full.slice().sort());
    fixture.reusable.jobs.run.steps.pop();
    assert.throws(() => manifestOf(fixture), missingCase);
    const duplicate = partitionFixture();
    duplicate.caller.jobs.browser.strategy.matrix.shard.push('alpha');
    assert.throws(() => manifestOf(duplicate), duplicateCase);
  });

  it('runs each save-controller group in its own bounded save-other step and once in test:ui-browser', () => {
    /** @type {{ steps: (import('./browser-ci-manifest.mjs').WorkflowStep & { 'timeout-minutes'?: number })[] }} */
    const { steps } = parse(readFileSync(join(ROOT, '.github/workflows/deadvox-browser.yml'), 'utf8')).jobs.run;
    assert.ok(saveControllerGroups.length > 1, 'save-controller regressions split into multiple bounded groups');
    /** @type {string[]} */
    const stepNames = [];
    for (const group of saveControllerGroups) {
      const command = `${saveControllerCommand} ${group}`;
      const matching = steps.filter(({ run }) => run === command);
      assert.equal(matching.length, 1, `${command} has a step of its own`);
      const [step] = matching;
      assert.ok(step);
      assert.equal(step.if, expression("inputs.shard == 'save-other'"));
      assert.ok((step['timeout-minutes'] ?? 0) > 0, 'each group has a finite bound');
      assert.ok(step.name, 'each group step has a name for step-time accounting');
      stepNames.push(step.name);
    }
    assert.equal(
      new Set(stepNames).size,
      saveControllerGroups.length,
      'each save-controller step has a distinct name for stepLimits',
    );
    const localCommands = (browserStages['test:ui-browser'] ?? [])
      .map(describeStage)
      .filter((stage) => stage === saveControllerCommand || stage.startsWith(`${saveControllerCommand} `));
    assert.deepEqual(
      localCommands,
      saveControllerGroups.map((group) => `${saveControllerCommand} ${group}`),
      'test:ui-browser schedules each save-controller group once in shared order',
    );
  });

  it('expands npm script aliases in browser stage discovery and rejects cycles', () => {
    assert.deepEqual(
      browserStagesOfScripts({
        leaf: 'INNER=1 timeout 120 node test/browser/a.mjs',
        forward: 'timeout 120 node test/browser/b.mjs',
        middle: 'OUTER=1 npm run leaf && npm run forward -- group-one',
        entry: 'npm run --silent middle && npm run unmapped',
      }).entry,
      [
        { env: { OUTER: '1', INNER: '1' }, command: 'node test/browser/a.mjs' },
        { env: {}, command: 'node test/browser/b.mjs group-one' },
      ],
    );
    assert.throws(
      () =>
        browserStagesOfScripts({
          alpha: 'npm run beta',
          beta: 'npm run alpha',
        }),
      cyclicScriptAlias,
    );
  });

  it('rejects missing, duplicate, or ungrouped save-controller scheduling in test:ui-browser and workflow', () => {
    const valid = saveControllerFixture();
    const plan = manifestOf(valid);
    assert.deepEqual(Object.values(plan.partition).flat().sort(), plan.full.slice().sort());

    const aliased = saveControllerFixture();
    aliased.scripts = {
      ...Object.fromEntries(
        saveControllerGroups.map((group) => [`save:${group}`, `timeout 120 ${saveControllerCommand} ${group}`]),
      ),
      'save-all': saveControllerGroups.map((group) => `npm run save:${group}`).join(' && '),
      'test:ui-browser': 'npm run save-all',
    };
    assert.deepEqual(manifestOf(aliased), plan);

    const [firstGroup, ...remainingGroups] = saveControllerGroups;
    assert.ok(firstGroup);

    const missingLocal = saveControllerFixture();
    missingLocal.scripts = {
      'test:ui-browser': remainingGroups.map((group) => `timeout 120 ${saveControllerCommand} ${group}`).join(' && '),
      'test:browser:other': `timeout 120 ${saveControllerCommand} ${firstGroup}`,
    };
    assert.throws(() => manifestOf(missingLocal), saveControllerSchedule);

    const duplicateLocal = saveControllerFixture();
    duplicateLocal.scripts['test:ui-browser'] =
      `${duplicateLocal.scripts['test:ui-browser']} && timeout 120 ${saveControllerCommand} ${firstGroup}`;
    assert.throws(() => manifestOf(duplicateLocal), saveControllerSchedule);

    const duplicateAlias = saveControllerFixture();
    duplicateAlias.scripts = {
      'save-all': saveControllerGroups.map((group) => `timeout 120 ${saveControllerCommand} ${group}`).join(' && '),
      'test:ui-browser': `npm run save-all && timeout 120 ${saveControllerCommand} ${firstGroup}`,
    };
    assert.throws(() => manifestOf(duplicateAlias), saveControllerSchedule);

    const ungroupedLocal = saveControllerFixture();
    ungroupedLocal.scripts['test:ui-browser'] = `timeout 300 ${saveControllerCommand}`;
    assert.throws(() => manifestOf(ungroupedLocal), saveControllerSchedule);

    const missingWorkflow = saveControllerFixture();
    missingWorkflow.reusable.jobs.run.steps.pop();
    assert.throws(() => manifestOf(missingWorkflow), saveControllerSchedule);

    const duplicateWorkflow = saveControllerFixture();
    const [firstStep] = duplicateWorkflow.reusable.jobs.run.steps;
    assert.ok(firstStep);
    duplicateWorkflow.reusable.jobs.run.steps.push({ ...firstStep });
    assert.throws(() => manifestOf(duplicateWorkflow), saveControllerSchedule);

    const duplicateShard = saveControllerFixture();
    duplicateShard.caller.jobs.browser.strategy.matrix.shard.push('save-other');
    assert.throws(() => manifestOf(duplicateShard), duplicateCase);
  });

  it('quarantines only scripts that exist and have no executed cases', () => {
    for (const [name, reason] of Object.entries(quarantinedScripts)) {
      assert.ok(name in scripts, `${name} is gone: drop the quarantine (${reason})`);
      const stages = browserStages[name];
      assert.ok(stages, `${name} runs no browser stage: drop the quarantine (${reason})`);
      assert.equal(uncovered(stages).length, stages.length, `${name} was reinstated without resolving its quarantine`);
    }
  });
});
