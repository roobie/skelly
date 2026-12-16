// biome-ignore-all lint/correctness/noNodejsModules: standalone mutation runner edits and restores its isolated checkout
// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone runner asserts subprocess outcomes
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const deadvox = fileURLToPath(new URL('../', import.meta.url));
const engine = fileURLToPath(new URL('../../engine/', import.meta.url));
const layer = fileURLToPath(new URL('../src/vehicleImpact/impactLayer.ts', import.meta.url));
const proxies = fileURLToPath(new URL('../src/vehicleImpact/impactProxies.ts', import.meta.url));
const strikes = fileURLToPath(new URL('../../engine/src/core/vehicleImpactStrikes.ts', import.meta.url));
const reach = fileURLToPath(new URL('../../engine/src/core/vehicleImpactReach.ts', import.meta.url));
const pressure = fileURLToPath(new URL('../../engine/src/core/vehicleImpactPressure.ts', import.meta.url));

const bench = { cwd: deadvox, file: 'test/vehicleImpactBench.test.ts' };
const reachBench = { cwd: deadvox, file: 'test/vehicleImpactReachBench.test.ts' };
const episodes = { cwd: engine, file: 'test/vehicleImpactStrikes.test.ts' };
const reaching = { cwd: engine, file: 'test/vehicleImpactReach.test.ts' };
const pressing = { cwd: engine, file: 'test/vehicleImpactPressure.test.ts' };

/**
 * One row per rule the vehicle impact design says a mutant must break: the source it edits, the one line it replaces,
 * and the case that has to fail. Every `from` occurs exactly once so a row cannot silently stop mutating.
 */
const MUTANTS = [
  {
    name: 'kinematic proxies',
    source: proxies,
    from: 'api.RigidBodyDesc.dynamic()',
    to: 'api.RigidBodyDesc.kinematicVelocityBased()',
    run: bench,
    caught: 'lets mass decide',
  },
  {
    name: 'contact impulse summed past the window',
    source: strikes,
    from: 'const closes = !closing || window.steps >= IMPACT_BOUNDS.windowSteps;',
    to: 'const closes = false;',
    run: bench,
    caught: 'sums nothing past its window',
  },
  {
    name: 'records in callback order',
    source: strikes,
    from: '[...observations].sort(byIdentity)',
    to: '[...observations]',
    run: bench,
    caught: 'whatever order the solver enumerates',
  },
  {
    name: 'full coarse interval moved after demotion',
    source: layer,
    from: 'participant.clock.movedUntil = step + 1;',
    to: '',
    run: bench,
    caught: 'moves a handed-back participant',
  },
  {
    name: 'episode identity from the start tick alone',
    source: strikes,
    from: 'const id = this.nextEpisode;',
    to: 'const id = step;',
    run: episodes,
    caught: 'on the step it left',
  },
  {
    name: "the build's solved pose kept after a participant's correction",
    source: layer,
    from: 'this.setState(this.builds.get(id)!.body, this.captured.get(id)!);',
    to: '',
    run: bench,
    caught: 'holds the build where it was',
  },
  {
    name: 'no speed hold',
    source: layer,
    from: '    this.holdSpeed();\n',
    to: '',
    run: reachBench,
    caught: 'holds a build near a person to the build bound',
  },
  {
    name: 'reach from linear speed alone',
    source: reach,
    from: 'Math.sqrt(angular[0] * angular[0] + angular[1] * angular[1] + angular[2] * angular[2]) * radius;',
    to: '0;',
    run: reaching,
    caught: 'counts rotation as speed at the build radius',
  },
  {
    name: 'reach without the in-step half of the ceiling',
    source: reach,
    from: '2 * TRAVEL_CEILING * stepSimSeconds + releaseMetres',
    to: 'TRAVEL_CEILING * stepSimSeconds + releaseMetres',
    run: reaching,
    caught: 'reaches two steps of the ceiling beyond the release distance',
  },
  {
    name: 'acceptance without the ceiling check',
    source: reach,
    from: 'speed > TRAVEL_CEILING || pathMetres > TRAVEL_CEILING * stepSimSeconds;',
    to: 'false;',
    run: reaching,
    caught: 'rejects a body past the ceiling',
  },
  {
    name: 'components without a participant activated',
    source: reach,
    from: "if (keysOf('participant').length > 0) {",
    to: 'if (true) {',
    run: reaching,
    caught: 'activates nothing for a component of builds alone',
  },
  {
    name: "participants' reactions counted as sources",
    source: pressure,
    from: 'if (source === PARTICIPANT_SOURCE) {',
    to: 'if (false) {',
    run: pressing,
    caught: 'for another participant pushing',
  },
  {
    name: 'reactions not summed per source',
    source: pressure,
    from: 'const sum = sums.get(source) ?? { x: 0, z: 0 };',
    to: 'const sum = { x: 0, z: 0 };',
    run: pressing,
    caught: 'sums the points of one source before it opposes another',
  },
  {
    name: 'compression as half the summed lengths less the length of the sum',
    source: pressure,
    from: 'Math.min(length(a), length(b)) * (-toward / lengths)',
    to: '(length(a) + length(b) - length({ x: a.x + b.x, z: a.z + b.z })) / 2',
    run: pressing,
    caught: 'changes smoothly as two pushes turn from opposed',
  },
  {
    name: 'groups refused on the summed reading alone',
    source: pressure,
    from: 'group.some(({ reactions }) => compressionOf(reactions) > 0) || compressionOf(summed) > 0',
    to: 'compressionOf(summed) > 0',
    run: pressing,
    caught: 'refuses where only a member reads compression',
  },
  {
    name: 'groups refused on the members reading alone',
    source: pressure,
    from: 'group.some(({ reactions }) => compressionOf(reactions) > 0) || compressionOf(summed) > 0',
    to: 'group.some(({ reactions }) => compressionOf(reactions) > 0)',
    run: pressing,
    caught: 'refuses where only the group summed reads compression',
  },
  {
    name: 'groups read per member instead of refused',
    source: pressure,
    from: 'refused.push(...group.map(({ id }) => id));',
    to: 'refused.push(...group.filter(({ reactions }) => compressionOf(reactions) > 0).map(({ id }) => id));',
    run: pressing,
    caught: 'refuses a free person touching a trapped one',
  },
  {
    name: 'a period with no window left waiting',
    source: pressure,
    from: 'if (windows.length === 0) {',
    to: 'if (false) {',
    run: pressing,
    caught: 'decides a trapped person met with no strike window open at once',
  },
  {
    name: 'no succession at the deadline',
    source: pressure,
    from: 'if (!released && stillOpen.length > 0) {',
    to: 'if (false) {',
    run: pressing,
    caught: 'then passes it to a successor that releases once',
  },
  {
    name: 'succession after a release',
    source: pressure,
    from: 'if (!released && stillOpen.length > 0) {',
    to: 'if (stillOpen.length > 0) {',
    run: pressing,
    caught: 'opens no successor after a release at the deadline',
  },
];

/** @param {{ cwd: string, file: string }} run */
const test = ({ cwd, file }) => {
  const result = spawnSync('npx', ['vitest', 'run', file], { cwd, encoding: 'utf8' });
  assert.equal(result.signal, null, 'the test process must complete, not be killed');
  return result;
};

const [, , only] = process.argv;
const chosen = MUTANTS.filter(({ name }) => !only || name.includes(only));
assert.ok(chosen.length > 0, `no mutant matches ${only}`);
for (const mutant of new Set(chosen.map(({ run }) => run))) {
  assert.equal(test(mutant).status, 0, `the unmodified ${mutant.file} must pass`);
}
const FAILED_LINE = /(×|FAIL)/;
for (const { name, source, from, to, run, caught } of chosen) {
  // Mutants share the source tree, so each is applied, run and undone before the next.
  // biome-ignore lint/performance/noAwaitInLoops: one mutated file at a time.
  const original = await readFile(source, 'utf8');
  assert.equal(original.split(from).length, 2, `${name}: mutate exactly one place`);
  try {
    await writeFile(source, original.replace(from, to));
    const result = test(run);
    assert.equal(result.status, 1, `${name}: the mutant must fail ${run.file}`);
    const failed = `${result.stdout}${result.stderr}`.split('\n').filter((line) => FAILED_LINE.test(line));
    assert.ok(
      failed.some((line) => line.includes(caught)),
      `${name}: the case "${caught}" must be the one that fails, not ${failed.join(' | ')}`,
    );
    process.stdout.write(`VEHICLE_IMPACT_MUTANT caught: ${name} -> ${caught}\n`);
  } finally {
    await writeFile(source, original);
  }
}
