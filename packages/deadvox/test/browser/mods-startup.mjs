// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone Node browser contract
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writeHash } from '../../src/hashState.ts';
import { minimumViewRadiusM } from './gameUrl.mjs';

/** @import { Page } from 'playwright' */
/**
 * The parts of `test/fixtures/mods/browser-mod.json` the stage reads.
 * @typedef {{ id: string; items: { id: string; name: string }[]; actors: { id: string; speed: unknown }[] }} FixtureMod
 */

/**
 * Runs in the page, so it closes over nothing.
 * @param {(HTMLElement | SVGElement)[]} rows
 */
const modSelection = (rows) =>
  rows.map((row) => {
    const enabled = row.querySelector('input');
    if (!enabled) {
      throw new Error('a mod row has its enable checkbox');
    }
    return { source: row.dataset.modSource, enabled: enabled.checked };
  });

/**
 * @param {Page} page
 * @returns {Promise<FixtureMod>}
 */
export const selectFixtureMods = async (page) => {
  const path = fileURLToPath(new URL('../fixtures/mods/browser-mod.json', import.meta.url));
  /** @type {FixtureMod} */
  const fixture = JSON.parse(readFileSync(path, 'utf8'));
  const [firstItem] = fixture.items;
  assert(firstItem, 'the fixture mod adds an item');
  await page.locator('#mods-start').waitFor();
  assert.equal(await page.locator('#view canvas').count(), 0, 'mod selection precedes engine creation');
  await page.locator('#mods-screen input[type=file]').setInputFiles(path);
  await page.locator('[data-mod-source="mod-1/browser-mod.json"]').waitFor();
  /** @param {string} data */
  const paste = async (data) => {
    await page.getByRole('textbox', { name: 'Mod JSON or URL' }).fill(data);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
  };
  await paste(
    JSON.stringify({
      id: 'earlier-mod',
      version: '1',
      tier: 'theme',
      product: false,
      dependencies: [],
      overrides: [],
      items: [{ ...firstItem, id: `${firstItem.id}_earlier`, name: 'Earlier addition' }],
    }),
  );
  await paste('{');
  assert.equal(await page.locator('#mods-start').isDisabled(), true, 'enabled broken JSON blocks startup');
  const invalid = page.locator('[data-mod-source="mod-3/pasted.json"]');
  assert.notEqual(
    ((await invalid.locator('pre').textContent()) ?? '').trim(),
    '',
    'broken file has validator feedback',
  );
  await invalid.getByRole('checkbox').uncheck();
  await page.getByRole('button', { name: 'Move mod-2/pasted.json up', exact: true }).click();
  assert.deepEqual(
    await page.locator('[data-mod-source]').evaluateAll((rows) => rows.map((row) => row.dataset.modSource)),
    ['mod-2/pasted.json', 'mod-1/browser-mod.json', 'mod-3/pasted.json'],
  );
  const url = new URL('/test/fixtures/mods/browser-mod.json', page.url()).href;
  await paste(url);
  const duplicate = page.locator(`[data-mod-source="mod-4/${url}"]`);
  await duplicate.waitFor();
  assert.equal(await page.locator('#mods-start').isDisabled(), true, 'duplicate mod id blocks startup');
  assert.ok(
    ((await duplicate.locator('pre').textContent()) ?? '').includes(fixture.id),
    'duplicate feedback names the mod id',
  );
  await page.locator('[data-mod-source="mod-1/browser-mod.json"]').getByRole('checkbox').uncheck();
  await page.waitForFunction(() => {
    const start = document.querySelector('#mods-start');
    return start instanceof HTMLButtonElement && !start.disabled;
  });
  const selected = await page.locator('[data-mod-source]').evaluateAll(modSelection);
  await page.reload();
  await page.locator('#mods-start').waitFor();
  assert.deepEqual(
    await page.locator('[data-mod-source]').evaluateAll(modSelection),
    selected,
    'reload retains the complete ordered selection and enabled states',
  );
  assert.equal(await page.locator('#mods-start').isDisabled(), false, 'disabled files cannot block startup');
  await page.locator('#mods-start').click();
  return fixture;
};

const OPT_IN_MOD = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../mods/skelly.deadvox.scenario.test-house.debug/pack/manifest.json', import.meta.url)),
    'utf8',
  ),
).id;

/**
 * @param {Page} page
 * @param {string} url
 */
const startupContentPacks = async (page, url) => {
  await page.goto(url);
  await page.waitForFunction(() => globalThis.skellySaveTest?.identity !== undefined, null, { timeout: 30_000 });
  return page.evaluate(async () => {
    const identity = globalThis.skellySaveTest.identity();
    if (!identity) {
      throw new Error('a save-test page has a save version identity');
    }
    return (await identity).components.contentPacks.map(({ id }) => id);
  });
};

/**
 * `src/main.ts` must hand the admitted opt-in packs to the save controller, which no helper test sees.
 * @param {Page} page
 * @param {(queryAndHash: string) => string} urlFor
 */
export const assertOptInModIdentity = async (page, urlFor) => {
  const hash = { seed: 1, radius: minimumViewRadiusM, post: false, sunshadow: false, torchshadow: false };
  const selected = await startupContentPacks(
    page,
    urlFor(`mods=${OPT_IN_MOD}&save-test=1#${writeHash({ ...hash, debug: true, save: true })}`),
  );
  assert.equal(selected.filter((id) => id === OPT_IN_MOD).length, 1, 'a selected opt-in pack is in the identity once');
  const normal = await startupContentPacks(page, urlFor(`save-test=1#${writeHash(hash)}`));
  assert.equal(normal.includes(OPT_IN_MOD), false, 'a normal startup identity names no opt-in pack');
};

/**
 * @param {Page} page
 * @param {FixtureMod} fixture
 */
export const assertFixtureMods = async (page, fixture) => {
  const [item] = fixture.items;
  const [actor] = fixture.actors;
  assert(item && actor, 'the fixture mod adds an item and an actor');
  const actual = await page.evaluate(
    ({ itemId, actorId }) => {
      const { registry } = globalThis.skellyPlayTest.engine;
      return { item: registry.items.get(itemId), speed: registry.actors.get(actorId)?.speed };
    },
    { itemId: item.id, actorId: actor.id },
  );
  assert.equal(actual.item?.name, item.name, 'the URL definition reaches the running registry');
  assert.deepEqual(actual.speed, actor.speed, 'the selected mod reaches the running world');
};
