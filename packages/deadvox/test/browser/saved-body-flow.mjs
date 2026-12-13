// biome-ignore-all lint/suspicious/noMisplacedAssertion: shared browser flow uses Node assertions.
// biome-ignore-all lint/performance/noAwaitInLoops: one player traverses the fixture and aims before each observation.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import lookBodies from '../../mods/skelly.deadvox.scenario.test-house.saved-body-look/bodies.json' with {
  type: 'json',
};
import lookStarts from '../../mods/skelly.deadvox.scenario.test-house.saved-body-look/starts.json' with {
  type: 'json',
};
import { chooseHeldAction } from './action-menu.mjs';
import { gameUrl, minimumViewRadiusM, stageLookBaseline } from './gameUrl.mjs';
import { tapAction } from './input-actions.mjs';
import { lookTo } from './lookInput.mjs';
import { enterLoadedWorld, loadStartScreen, openStagePage } from './primaryActionPage.mjs';
import { waitForSimulation } from './simulation-wait.mjs';
import { browserStageUrl } from './stage-mode.mjs';

/** @import { Browser,Page } from 'playwright' */
/** @param {string} line */
const record = (line) => process.stdout.write(`SAVED_BODY ${line}\n`);
/** @param {Page} page */
const install = (page) =>
  page.evaluate(async () => {
    const { savedBodyProof } = await import('/test/browser/saved-body-proof.ts');
    Object.assign(globalThis, { savedBodies: await savedBodyProof(globalThis.skellyPlayTest) });
  });
/**
 * @param {Page} page
 * @param {[number,number,number]} point
 * @param {{ id: number, probe: 'reachable' | 'downedReachable' }} [goal] walks until that body is in reach
 */
const walk = async (page, point, goal) => {
  const from = await page.evaluate(() => {
    const p = globalThis.skellyPlayTest;
    return /** @type {[number,number,number]} */ (p.session.body.pos.map((v) => v * p.engine.config.scale.blockSize));
  });
  if (
    goal === undefined
      ? Math.hypot(point[0] - from[0], point[2] - from[2]) < 0.25
      : await page.evaluate(({ id, probe }) => globalThis.savedBodies[probe](id), goal)
  ) {
    return;
  }
  await lookTo(page, { yaw: Math.atan2(from[0] - point[0], from[2] - point[2]), pitch: 0 });
  await waitForSimulation(
    page,
    ({ destination, goal: target, origin }) => {
      const { session, engine } = globalThis.skellyPlayTest;
      const pos = /** @type {[number,number,number]} */ (
        session.body.pos.map((v) => v * engine.config.scale.blockSize)
      );
      const distance = Math.hypot(pos[0] - destination[0], pos[2] - destination[2]);
      return {
        time: session.sim.time,
        paused: session.sim.paused,
        reached:
          target === undefined
            ? distance < 0.25 ||
              (pos[0] - origin[0]) * (destination[0] - origin[0]) +
                (pos[2] - origin[2]) * (destination[2] - origin[2]) >=
                (destination[0] - origin[0]) ** 2 + (destination[2] - origin[2]) ** 2
            : globalThis.savedBodies[target.probe](target.id),
        position: pos,
        distance,
      };
    },
    { destination: point, goal, origin: from },
    { seconds: 12, label: 'walk to saved body', record, hold: 'movement.forward' },
  );
};
/** @param {Page} page @param {number} id @param {string} path */
const outerCheck = async (page, id, path) => {
  const voxel = await page.evaluate((bodyId) => globalThis.savedBodies.outer(bodyId), id);
  record(JSON.stringify({ id, voxel }));
  assert.ok(voxel.drawn, 'actor figure group is drawn');
  assert.ok(voxel.offset > voxel.uprightHalf, 'the selected torso voxel lies outside the upright movement footprint');
  await lookTo(page, voxel.look);
  const target = await page.evaluate(() => globalThis.skellyPlayTest.interactionTargetAt());
  record(JSON.stringify({ id, target }));
  assert.equal(target?.kind, 'deadBody');
  assert.equal(target?.id, id);
  await page.screenshot({ path });
  record(
    JSON.stringify({ id, voxel, target: await page.evaluate(() => globalThis.skellyPlayTest.interactionTargetAt()) }),
  );
};
/**
 * Downs a living subject, then plays the player's path on it: a tap searches it, its kit comes into reach, and the
 * hold ring's finish-off leaves a body that keeps the search.
 * @param {Page} page
 * @param {{ id: number, position: [number,number,number] }} subject
 * @param {number} front the clear line the walk crosses the room on
 */
const searchDowned = async (page, { id }, front) => {
  await page.evaluate((actorId) => globalThis.savedBodies.down(actorId), id);
  const at = await page.evaluate((actorId) => globalThis.savedBodies.downedPosition(actorId), id);
  const here = await page.evaluate(() => {
    const p = globalThis.skellyPlayTest;
    return /** @type {[number,number,number]} */ (p.session.body.pos.map((v) => v * p.engine.config.scale.blockSize));
  });
  await walk(page, [here[0], here[1], front]);
  await walk(page, [at[0], here[1], front]);
  await walk(page, at, { id, probe: 'downedReachable' });
  await lookTo(page, await page.evaluate((actorId) => globalThis.savedBodies.downedLook(actorId), id));
  const target = await page.evaluate(() => globalThis.skellyPlayTest.interactionTargetAt());
  record(JSON.stringify({ downed: id, target }));
  assert.deepEqual(target?.kind === 'body' ? { kind: target.kind, id: target.id } : target, { kind: 'body', id });
  assert.equal(await page.evaluate((actorId) => globalThis.savedBodies.downedKitInReach(actorId), id), false);
  await tapAction(page, 'world.interact');
  await waitForSimulation(
    page,
    (actorId) => {
      const { session } = globalThis.skellyPlayTest;
      return {
        time: session.sim.time,
        paused: session.sim.paused,
        reached: globalThis.savedBodies.downedSearched(actorId),
      };
    },
    id,
    { seconds: 10, label: 'downed actor search', record },
  );
  assert.equal(await page.evaluate((actorId) => globalThis.savedBodies.downedKitInReach(actorId), id), true);
  await chooseHeldAction(page, 'finish-off', 'world.interact');
  await waitForSimulation(
    page,
    (actorId) => {
      const { session } = globalThis.skellyPlayTest;
      return {
        time: session.sim.time,
        paused: session.sim.paused,
        reached: globalThis.savedBodies.finishedBody(actorId) !== undefined,
      };
    },
    id,
    { seconds: 10, label: 'finish off the downed actor', record },
  );
  return await page.evaluate((actorId) => globalThis.savedBodies.finishedBody(actorId), id);
};
/**
 * Boots the saved-body fixture with its proof installed, runs `check` on it, and keeps a failure screenshot.
 * @param {{ browser: Browser, port: number, root: string, createPage: typeof openStagePage }} stage
 * @param {(page: Page, pageErrors: string[], artifacts: string) => Promise<void>} check
 */
const onFixture = async ({ browser, port, root, createPage }, check) => {
  // World picking and drawn-voxel witnesses need no review-sized software-rendered canvas.
  const { page, pageErrors } = await createPage(browser, { width: 320, height: 240 });
  const artifacts = resolve(root, 'test-results/saved-bodies');
  await mkdir(artifacts, { recursive: true });
  page.on('dialog', (dialog) => dialog.accept());
  page.on('console', (message) => {
    if (message.type() === 'error') {
      record(message.text());
    }
  });
  try {
    const url = browserStageUrl(
      'primary-action-pixel',
      gameUrl(`http://127.0.0.1:${port}`, {
        mods: ['skelly.deadvox.scenario.test-house.saved-body-look'],
        // Persistence traversal must outlive the short rot look without changing the BR fixture.
        startMod: JSON.stringify({
          id: 'saved-body-persistence-proof',
          version: '1',
          tier: 'scenario',
          product: false,
          debugOnly: true,
          dependencies: ['skelly.deadvox.scenario.test-house.saved-body-look'],
          starts: [{ ...lookStarts.starts[0], id: 'saved_body_persistence_start' }],
          overrides: [
            { pack: 'skelly.inventory', entry: 'inventory:player' },
            { pack: 'skelly.deadvox.scenario.test-house.saved-body-look', entry: 'inventory:player' },
          ],
          inventory: lookBodies.inventory.map((tuning) => ({
            ...tuning,
            deadBodies: { ...tuning.deadBodies, rotSimSeconds: 3600 },
          })),
        }),
        harness: { 'play-test': 1, 'save-test': 1, 'save-backend': 'indexeddb' },
        hash: {
          radius: minimumViewRadiusM,
          debug: true,
          save: true,
          actors: 'detailed',
          post: false,
          sunshadow: false,
          torchshadow: false,
          ...stageLookBaseline,
        },
      }),
    );
    await loadStartScreen(page, url);
    await enterLoadedWorld(page);
    record(
      await page.evaluate(() => {
        const gl = globalThis.skellyPlayTest.engine.renderer?.getContext();
        if (!gl) {
          throw new Error('Saved body fixture is not rendered');
        }
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      }),
    );
    await install(page);
    await check(page, pageErrors, artifacts);
  } catch (error) {
    record(JSON.stringify({ errors: pageErrors, screen: await page.locator('#errors').textContent() }));
    await page.screenshot({ path: resolve(artifacts, 'failure.png') });
    throw error;
  } finally {
    await page.close();
  }
};
/**
 * The fixture's subjects split by support: `raised` stand on the arena's pieces, `floor` on the ground.
 * @param {Page} page
 */
const fixtureSubjects = async (page) => {
  const subjects = await page.evaluate(() => globalThis.savedBodies.subjects());
  const ground = Math.min(...subjects.map((subject) => subject.position[1]));
  const isRaised = (/** @type {{ position: [number,number,number] }} */ { position }) => position[1] > ground;
  const raised = subjects.filter(isRaised).sort((a, b) => a.position[0] - b.position[0]);
  assert.ok(raised.length > 0, 'the fixture has raised subjects');
  // The walks cross the room on a clear line in front of the raised pieces.
  const front = Math.min(...raised.map((subject) => subject.position[2])) - 2;
  return { raised, floor: subjects.filter((subject) => !isRaised(subject)), front };
};
/**
 * Searching a downed actor and finishing it off is its own step: it joined this fixture's flow and pushed the
 * saved-body step past its bound on a slow runner (#2575). The nearest floor subject keeps the walk short.
 * @param {Browser} browser
 * @param {number} port
 * @param {string} root
 * @param {typeof openStagePage} createPage
 */
export const downedActorFlow = (browser, port, root, createPage) =>
  onFixture({ browser, port, root, createPage }, async (page, pageErrors) => {
    const { floor, front } = await fixtureSubjects(page);
    const here = await page.evaluate(() => {
      const p = globalThis.skellyPlayTest;
      return /** @type {[number,number,number]} */ (p.session.body.pos.map((v) => v * p.engine.config.scale.blockSize));
    });
    const away = (/** @type {{ position: [number,number,number] }} */ { position }) =>
      Math.hypot(position[0] - here[0], position[2] - here[2]);
    const [downed] = floor.sort((a, b) => away(a) - away(b));
    assert.ok(downed !== undefined, 'the fixture keeps a living subject to down');
    const finished = await searchDowned(page, downed, front);
    assert.equal(finished?.searched, true, 'finishing a searched downed actor leaves a searched body');
    assert.deepEqual(pageErrors, []);
    record(JSON.stringify({ downed: downed.id, finished, errors: pageErrors }));
  });
/**
 * @param {Browser} browser
 * @param {number} port
 * @param {string} root
 * @param {typeof openStagePage} createPage
 */
export const savedBodyFlow = (browser, port, root, createPage) =>
  onFixture({ browser, port, root, createPage }, async (page, pageErrors, artifacts) => {
    const { raised, front } = await fixtureSubjects(page);
    const ids = await page.evaluate((actors) => actors.map(({ id }) => globalThis.savedBodies.kill(id)), raised);
    // Picking needs supported, drawn outer torso voxels, not the full presentation tumble budget.
    await waitForSimulation(
      page,
      (bodies) => {
        const { session } = globalThis.skellyPlayTest;
        const supported = bodies.every((id) => session.inventory.deadBodies.get(id)?.body.onGround);
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached:
            supported &&
            bodies.every((id) => {
              const voxel = globalThis.savedBodies.outer(id);
              return voxel.drawn && voxel.offset > voxel.uprightHalf;
            }),
        };
      },
      ids,
      { seconds: 10, label: 'engine-supported drawn bodies', record },
    );
    for (const [index, id] of ids.entries()) {
      const at = await page.evaluate((bodyId) => globalThis.savedBodies.position(bodyId), id);
      const here = await page.evaluate(() => {
        const p = globalThis.skellyPlayTest;
        return /** @type {[number,number,number]} */ (
          p.session.body.pos.map((v) => v * p.engine.config.scale.blockSize)
        );
      });
      await walk(page, [here[0], here[1], front]);
      await walk(page, [at[0], here[1], front]);
      await walk(page, at, { id, probe: 'reachable' });
      await outerCheck(page, id, resolve(artifacts, `raised-${index}.png`));
    }
    const kept = ids.at(-1);
    assert.ok(kept !== undefined);
    assert.equal(await page.evaluate((id) => globalThis.savedBodies.search(id), kept), undefined);
    await waitForSimulation(
      page,
      (id) => {
        const { session } = globalThis.skellyPlayTest;
        return { time: session.sim.time, paused: session.sim.paused, reached: globalThis.savedBodies.searched(id) };
      },
      kept,
      { seconds: 10, label: 'saved body search', record },
    );
    const coat = await page.evaluate((id) => globalThis.savedBodies.takeGarment(id), kept);
    await waitForSimulation(
      page,
      (uid) => {
        const { session } = globalThis.skellyPlayTest;
        const item = session.inventory.itemByUid(uid);
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: item !== undefined && session.inventory.locate(item)?.kind === 'hand',
        };
      },
      coat,
      { seconds: 10, label: 'take owned garment', record },
    );
    const before = await page.evaluate((bodies) => bodies.map((id) => globalThis.savedBodies.stock(id)), ids);
    await page.waitForFunction(() => globalThis.skellySaveTest.saveState().ready);
    assert.equal(await page.evaluate(() => globalThis.skellySaveTest.saveState().savingEnabled), true);
    const generation = await page.evaluate(() => {
      const generationBefore = globalThis.skellySaveTest.saveState().savedGeneration;
      globalThis.skellySaveTest.triggerPeriodicCheckpoint();
      return generationBefore;
    });
    await page.waitForFunction((previous) => {
      const s = globalThis.skellySaveTest.saveState();
      if (s.failure) {
        throw new Error(s.failure);
      }
      return s.savedGeneration > previous && !s.writing && !s.queued;
    }, generation);
    await page.reload();
    await page.locator('#continue').click();
    await page.waitForFunction(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false');
    await enterLoadedWorld(page);
    await install(page);
    const after = await page.evaluate((bodies) => bodies.map((id) => globalThis.savedBodies.stock(id)), ids);
    assert.deepEqual(after, before, 'reload retains engine placement, appearance and the exact remaining trees');
    await outerCheck(page, kept, resolve(artifacts, 'reloaded.png'));
    const carried = await page.evaluate(({ id, uid }) => globalThis.savedBodies.takeCarry(id, uid), {
      id: kept,
      uid: coat,
    });
    await waitForSimulation(
      page,
      (uid) => {
        const { session } = globalThis.skellyPlayTest;
        const item = session.inventory.itemByUid(uid);
        return {
          time: session.sim.time,
          paused: session.sim.paused,
          reached: item !== undefined && session.inventory.locate(item)?.kind === 'pocket',
        };
      },
      carried,
      { seconds: 10, label: 'take saved loose stock', record },
    );
    const [evicted] = ids;
    assert.ok(evicted !== undefined);
    const lost = await page.evaluate((id) => {
      const p = globalThis.skellyPlayTest;
      return [...p.session.inventory.items()]
        .filter(({ location }) => {
          const at = p.session.inventory.placeOf(location);
          return at?.kind === 'deadBody' && at.body.id === id;
        })
        .map(({ item }) => item.uid);
    }, evicted);
    assert.ok(lost.length > 0, 'the eviction witness still owns kit');
    const reserves = await page.evaluate(() => globalThis.savedBodies.subjects());
    await page.evaluate((actors) => {
      for (const actor of actors) {
        globalThis.savedBodies.kill(actor.id);
      }
    }, reserves);
    await waitForSimulation(
      page,
      (id) => {
        const { session } = globalThis.skellyPlayTest;
        return { time: session.sim.time, paused: session.sim.paused, reached: !session.inventory.deadBodies.has(id) };
      },
      evicted,
      { seconds: 10, label: 'evicted body rots', record },
    );
    const eviction = await page.evaluate(
      ({ uids, keptUid }) => {
        const { inventory } = globalThis.skellyPlayTest.session;
        return {
          grounded: uids.every((uid) => {
            const item = inventory.itemByUid(uid);
            const location = item && inventory.locate(item);
            return location !== undefined && inventory.placeOf(location)?.kind === 'pile';
          }),
          taken: inventory.itemByUid(keptUid) !== undefined,
        };
      },
      { uids: lost, keptUid: coat },
    );
    assert.deepEqual(
      eviction,
      { grounded: true, taken: true },
      'budget eviction rots one owner and drops its remaining kit on the ground, not taken equipment',
    );
    assert.deepEqual(pageErrors, []);
    record(JSON.stringify({ reloaded: ids, carried, eviction, errors: pageErrors }));
  });
