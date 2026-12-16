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
const impactBench = fileURLToPath(new URL('../src/debug/driveSpike/impactBench.ts', import.meta.url));
const proxies = fileURLToPath(new URL('../src/vehicleImpact/impactProxies.ts', import.meta.url));
const strikes = fileURLToPath(new URL('../../engine/src/core/vehicleImpactStrikes.ts', import.meta.url));
const reach = fileURLToPath(new URL('../../engine/src/core/vehicleImpactReach.ts', import.meta.url));
const pressure = fileURLToPath(new URL('../../engine/src/core/vehicleImpactPressure.ts', import.meta.url));

const bench = { cwd: deadvox, file: 'test/vehicleImpactBench.test.ts' };
const reachBench = { cwd: deadvox, file: 'test/vehicleImpactReachBench.test.ts' };
const carryBench = { cwd: deadvox, file: 'test/vehicleImpactCarryBench.test.ts' };
const envelope = { cwd: deadvox, file: 'test/vehicleImpactEnvelope.test.ts' };
const refusal = { cwd: deadvox, file: 'test/vehicleImpactRefusal.test.ts' };
const fallback = { cwd: deadvox, file: 'test/vehicleImpactFallback.test.ts' };
const continuation = { cwd: deadvox, file: 'test/vehicleImpactContinuation.test.ts' };
const models = { cwd: deadvox, file: 'test/vehicleImpactModels.test.ts' };
const carImpact = fileURLToPath(new URL('../src/debug/driveSpike/carImpact.ts', import.meta.url));
const swept = { cwd: deadvox, file: 'test/sweptPenetration.test.ts' };
const sweptSource = fileURLToPath(new URL('../test/sweptPenetration.ts', import.meta.url));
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
    from: 'this.setState(build.body, this.captured.get(id)!);',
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
    name: 'a save that forgets the pressure rows still waiting',
    source: pressure,
    from: '      records: this.records.map((record) => ({ ...record, rows: [...record.rows] })),\n    };',
    to: '      records: [],\n    };',
    run: pressing,
    caught: 'a weak second window holds the trap and applies the anchor share, whichever step it is saved after',
  },
  {
    name: 'every strike window closed on the step that opens it',
    source: strikes,
    from: 'const closes = !closing || window.steps >= IMPACT_BOUNDS.windowSteps;',
    to: 'const closes = true;',
    run: continuation,
    caught: 'holds both strike windows open under one period whose pressure rows wait and grow with the squeeze',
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
  {
    name: 'no soft CCD on the build',
    source: layer,
    from: 'build.body.setSoftCcdPrediction(soft ? SOFT_CCD_PREDICTION_METRES : 0);',
    to: 'build.body.setSoftCcdPrediction(0);',
    run: envelope,
    caught: 'never lets the build through the body past the solver allowance',
  },
  {
    name: 'no soft CCD on the proxy',
    source: proxies,
    from: '.setSoftCcdPrediction(SOFT_CCD_PREDICTION_METRES)',
    to: '.setSoftCcdPrediction(0)',
    run: carryBench,
    caught: 'meets a standing bystander without overlapping it',
  },
  {
    name: 'participant speed cap dropped',
    source: reach,
    from: 'speed > TRAVEL_CEILING || pathMetres > TRAVEL_CEILING * stepSimSeconds;',
    to: 'pathMetres > TRAVEL_CEILING * stepSimSeconds;',
    run: reaching,
    caught: 'rejects a body past the ceiling by its speed or by its path',
  },
  {
    name: 'sliding participants do not seed',
    source: layer,
    from: 'seed: participant.carried !== undefined,',
    to: 'seed: false,',
    run: reachBench,
    caught: 'stays in the solve until rest and meets a bystander',
  },
  {
    name: 'swept check at fixed spacing',
    source: sweptSource,
    from: 'if (value - (bound * (to - from)) / 2 >= -limit) {',
    to: 'if (to - from <= 0.25) {',
    run: swept,
    caught: 'flags a clip shorter than any fixed spacing would sample',
  },
  {
    name: 'reach recomputed on re-solve',
    source: layer,
    from: 'if (this.decision?.step === step) {',
    to: 'if (false) {',
    run: reachBench,
    caught: 'admits a person the build is about to reach',
  },
  {
    name: 'contact velocity reset each step',
    source: layer,
    from: '    if (!carried) {\n      participant.intent = walked;',
    to: '    if (true) {\n      participant.intent = walked;',
    run: carryBench,
    caught: 'slows a build by the momentum it gives a person',
  },
  {
    name: 'contact velocity taken from the step displacement',
    source: layer,
    from: 'solved ? participant.proxy!.body.linvel() : undefined',
    to: 'solved ? { x: participant.launch.velocity[0] + (participant.proxy!.body.translation().x - centreMetres(participant.intent, this.options.blockSize)[0]) / this.options.stepSimSeconds, y: 0, z: participant.launch.velocity[2] + (participant.proxy!.body.translation().z - centreMetres(participant.intent, this.options.blockSize)[2]) / this.options.stepSimSeconds } : undefined',
    run: carryBench,
    caught: 'slows a build by the momentum it gives a person',
  },
  {
    name: 'contact velocity in the launch but not the intent',
    edits: [
      {
        source: layer,
        from: '    if (!carried) {\n      participant.intent = walked;',
        to: '    if (true) {\n      participant.intent = walked;',
      },
      {
        source: layer,
        from: 'const velocity: Vec3 = [away[0] / stepSimSeconds, away[1] / stepSimSeconds, away[2] / stepSimSeconds];',
        to: 'const velocity: Vec3 = [\n      away[0] / stepSimSeconds + (participant.carried?.[0] ?? 0),\n      away[1] / stepSimSeconds,\n      away[2] / stepSimSeconds + (participant.carried?.[2] ?? 0),\n    ];',
      },
    ],
    run: carryBench,
    caught: 'carries a small crowd at road speed',
  },
  {
    name: 'contact velocity dropped at release',
    source: layer,
    from: 'participant.carried = this.carryAfter(participant, solved ? participant.proxy!.body.linvel() : undefined);',
    to: 'participant.carried = this.episodes.state().episodes.some(({ participantId }) => participantId === participant.id)\n        ? this.carryAfter(participant, solved ? participant.proxy!.body.linvel() : undefined)\n        : undefined;',
    run: reachBench,
    caught: 'stays in the solve until rest and meets a bystander',
  },
  {
    name: 'contact velocity kept only while a build touches',
    source: layer,
    from: 'participant.carried = this.carryAfter(participant, solved ? participant.proxy!.body.linvel() : undefined);',
    to: 'participant.carried = readings.get(participant.id)?.pairs.length\n        ? this.carryAfter(participant, solved ? participant.proxy!.body.linvel() : undefined)\n        : undefined;',
    run: carryBench,
    caught: 'carries a small crowd at road speed',
  },
  {
    name: 'compression along the net axis',
    source: pressure,
    from: 'return toward < 0 && lengths > 0 ? Math.min(length(a), length(b)) * (-toward / lengths) : 0;',
    to: 'if (!(toward < 0 && lengths > 0)) {\n    return 0;\n  }\n  const net = { x: a.x - b.x, z: a.z - b.z };\n  return Math.min(Math.abs(a.x * net.x + a.z * net.z), Math.abs(b.x * net.x + b.z * net.z)) / length(net);',
    run: pressing,
    caught: 'scales the smaller push by the cosine of the angle between the pushes',
  },
  {
    name: 'no sink check on the accepted places',
    source: layer,
    from: '      ...sunk.keys(),\n',
    to: '',
    run: fallback,
    caught: 'keeps every part of the build out of the person, whole path included',
  },
  {
    name: 'fittings left where the rejected solve put them',
    source: layer,
    from: '      this.builds.holdFittings(build);\n',
    to: '',
    run: fallback,
    caught: 'keeps every part of the build out of the person, whole path included',
  },
  {
    name: 'a moved fitting does not seed the reach decision',
    source: layer,
    from: ' ||\n            this.builds.hasMovedFittings(build),',
    to: ',',
    run: fallback,
    caught: 'keeps every part of the build out of the person, whole path included',
  },
  {
    name: 'a frozen build does not block the engine',
    source: layer,
    from: 'const frozen = [...this.frozenBuilds].flatMap((id) => this.builds.piecesOf(this.builds.get(id)!));',
    to: 'const frozen: never[] = [];',
    run: fallback,
    caught: 'blocks a person the engine walks into it',
  },
  {
    name: 'a save that forgets the frozen builds',
    source: layer,
    from: 'frozenBuilds: [...this.frozenBuilds].sort((a, b) => a - b),',
    to: 'frozenBuilds: [],',
    run: fallback,
    caught: 'blocks it after a resume in a fresh harness too',
  },
  {
    name: 'a restored world whose terrain has no body of its own',
    source: impactBench,
    from: 'const terrain = this.world.createRigidBody(api.RigidBodyDesc.fixed());',
    to: 'const terrain = undefined;',
    run: continuation,
    caught: 'carries three rolling builds through as one',
  },
  {
    name: 'a restored layer that makes its proxies again beside the ones the world holds',
    source: layer,
    from: 'this.participants.get(id)!.proxy = proxyFrom(this.options.world, binding);',
    to: 'void binding;',
    run: continuation,
    caught: 'carries two heavy builds through as one',
  },
  {
    name: 'a body compressed past its tolerance counted as sunk',
    source: layer,
    from: '          !crushedAtOnce(participant) &&\n',
    to: '',
    run: bench,
    caught: 'presses and crushes against a wall only the engine knows',
  },
  {
    name: 'running gear never in the solve',
    source: carImpact,
    from: 'if (!gearInSolve) {',
    to: 'if (true) {',
    run: models,
    caught: 'strikes a crawler under the hull',
  },
  {
    name: 'groups formed by contact alone',
    source: layer,
    from: 'contact.distance <= this.options.releaseMetres : false;',
    to: 'contact.distance <= 0 : false;',
    run: refusal,
    caught: 'refuses a person pressed against a wall as a group',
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
for (const { name, edits, source, from, to, run, caught } of chosen) {
  // Mutants share the source tree, so each is applied, run and undone before the next.
  const changes = edits ?? [{ source, from, to }];
  const sources = [...new Set(changes.map((change) => change.source))];
  // biome-ignore lint/performance/noAwaitInLoops: one mutated file at a time.
  const texts = await Promise.all(sources.map((path) => readFile(path, 'utf8')));
  const originals = new Map(sources.map((path, index) => [path, texts[index] ?? '']));
  const mutated = new Map(originals);
  for (const change of changes) {
    const text = mutated.get(change.source) ?? '';
    assert.equal(text.split(change.from).length, 2, `${name}: mutate exactly one place`);
    mutated.set(
      change.source,
      text.replace(change.from, () => change.to),
    );
  }
  try {
    await Promise.all([...mutated].map(([path, text]) => writeFile(path, text)));
    const result = test(run);
    assert.equal(result.status, 1, `${name}: the mutant must fail ${run.file}`);
    const failed = `${result.stdout}${result.stderr}`.split('\n').filter((line) => FAILED_LINE.test(line));
    assert.ok(
      failed.some((line) => line.includes(caught)),
      `${name}: the case "${caught}" must be the one that fails, not ${failed.join(' | ')}`,
    );
    process.stdout.write(`VEHICLE_IMPACT_MUTANT caught: ${name} -> ${caught}\n`);
  } finally {
    await Promise.all([...originals].map(([path, text]) => writeFile(path, text)));
  }
}
