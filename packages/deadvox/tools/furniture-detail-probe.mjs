// biome-ignore-all lint/correctness/noNodejsModules: dev tool starts Vite and writes a screenshot
// biome-ignore-all lint/suspicious/noConsole: CLI evidence goes to stdout
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { launchChromium } from '../test/browser/chromium.mjs';
import { createStageServer, listeningPort } from '../test/browser/stageServer.mjs';
import { launchLookBrowser } from './lookBrowser.mjs';

/**
 * @import { FurnitureDef } from '@skelly/engine/content'
 * @import * as EngineContent from '@skelly/engine/content'
 * @import { Vec3 } from '@skelly/engine/world'
 * @import * as EngineWorld from '@skelly/engine/world'
 * @import * as FurnitureRender from '@skelly/presentation/internal/render/furniture.ts'
 * @import * as ThreeModule from 'three'
 */
/**
 * The mod content sections this probe reads; the registry it builds validates them.
 * @typedef {{ furniture?: FurnitureDef[] } & Partial<Record<PassedSection, unknown[]>>} ProbeContent
 */
/** @typedef {'sounds' | 'soundFamilies' | 'damageKinds' | 'furnitureMaterials' | 'liquids' | 'powerDevices'} PassedSection */

const [out, ...rest] = process.argv.slice(2);
const compare = rest[0] === '--compare';
const only = compare ? rest.slice(1) : rest;
if (!out || (rest.includes('--compare') && !compare)) {
  throw new Error('usage: node tools/furniture-detail-probe.mjs <screenshot.png> [--compare] [furniture id ...]');
}
// Hoisting puts three outside this project, so the page loads it by absolute path through Vite.
const threeFile = createRequire(import.meta.url)
  .resolve('three')
  .replace(/three\.cjs$/, 'three.module.js');
const threeUrl = `/@fs${threeFile}`;
// Every mod's content file may hold detailed fixtures or what they select; the page function is serialised, so the
// list is made here.
const modRoots = ['../mods/', '../../mods/'].map((root) => fileURLToPath(new URL(root, import.meta.url)));
const contentFiles = (
  await Promise.all(
    modRoots.map(async (root) =>
      (
        await Promise.all(
          (
            await readdir(root, { withFileTypes: true })
          )
            .filter((entry) => entry.isDirectory())
            .map(async ({ name }) =>
              (
                await readdir(join(root, name))
              )
                .filter((file) => file.endsWith('.json'))
                .map((file) => `/@fs${join(root, name, file)}`),
            ),
        )
      ).flat(),
    ),
  )
)
  .flat()
  .sort();
const server = await createStageServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, open: false, fs: { allow: [dirname(threeFile), ...modRoots] } },
});
let browser;
try {
  await server.listen();
  const url = `http://127.0.0.1:${listeningPort(server)}/`;
  browser = await launchLookBrowser((args) => launchChromium('render-probe', { headless: true, args }));
  const page = await browser.newPage({ viewport: { width: 1200, height: 600 } });
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><link rel="icon" href="data:,"></head><body style="margin:0"></body></html>',
    }),
  );
  await page.goto(url);
  const cost = await page.evaluate(
    async ({ threeModule, contentNames, ids, withPlain }) => {
      // The page imports by URL, which TypeScript cannot resolve, so each module names its source.
      const Three = /** @type {typeof ThreeModule} */ (await import(new URL(threeModule, location.href).href));
      const { buildRegistry } = /** @type {typeof EngineContent} */ (
        await import(new URL('/@stage/@skelly/engine/content', location.href).href)
      );
      const { BlockEntities } = /** @type {typeof EngineWorld} */ (
        await import(new URL('/@stage/@skelly/engine/world', location.href).href)
      );
      const { FurnitureMeshes } = /** @type {typeof FurnitureRender} */ (
        await import(new URL('/@stage/@skelly/presentation/internal/render/furniture.ts', location.href).href)
      );
      const files = await Promise.all(
        contentNames.map(
          async (file) => /** @type {ProbeContent} */ ((await import(new URL(file, location.href).href)).default),
        ),
      );
      /** @param {PassedSection} key */
      const gather = (key) => files.flatMap((file) => file[key] ?? []);
      // Rows run away from the camera, so the short pieces stand in front where tall ones cannot hide them.
      const definitions = files
        .flatMap((file) => file.furniture ?? [])
        .filter(
          (definition) =>
            (definition.appearance || definition.door?.detail) && (ids.length === 0 || ids.includes(definition.id)),
        )
        // Forcing methods and salvage yields name skills, tools and items the look registry lacks, and draw nothing.
        .map(({ takeApart, ...definition }) =>
          definition.door ? { ...definition, door: { ...definition.door, methods: {} } } : definition,
        )
        .sort((a, b) => a.size[1] - b.size[1]);
      if (definitions.length === 0) {
        throw new Error('no detailed fixtures to inspect');
      }
      // A compare run stands the plain block or leaf each fixture drew before its detail at the head of its row.
      const plain = withPlain
        ? definitions.map(({ appearance, door, ...definition }) => {
            const id = `${definition.id}_plain`;
            if (!door) {
              return { ...definition, id };
            }
            const { detail, ...plainDoor } = door;
            return { ...definition, door: plainDoor, id };
          })
        : [];
      const { registry, issues } = buildRegistry([
        {
          source: 'look.json',
          data: {
            sounds: gather('sounds'),
            // A material's drop sounds name sound families.
            soundFamilies: gather('soundFamilies'),
            // Materials name a resistance for every damage kind, so they need the kinds.
            damageKinds: gather('damageKinds'),
            furnitureMaterials: gather('furnitureMaterials'),
            // A generator's tank names its fuel.
            liquids: gather('liquids'),
            powerDevices: gather('powerDevices'),
            furniture: [...plain, ...definitions],
          },
        },
      ]);
      if (issues.length > 0) {
        throw new Error(JSON.stringify(issues));
      }
      // Each fixture stands intact at the left of its row, then once at the start of each of its material's damage steps,
      // and a door once more open, so its detail is seen to swing with it; the camera looks along +z, so a row runs
      // toward -x to read left to right.
      const entities = new BlockEntities(registry);
      const damage = new Map();
      const opened = new Set();
      /**
       * @param {FurnitureDef} definition
       * @param {Vec3} pos
       */
      const place = (definition, pos) => {
        const piece = entities.add({ type: definition.id, size: definition.size, pos, facing: 'n' });
        if (!piece) {
          throw new Error(`could not place ${definition.id}`);
        }
        return piece;
      };
      /**
       * @param {FurnitureDef} definition
       * @param {FurnitureDef | undefined} before
       * @param {number} row
       */
      const placeRow = (definition, before, row) => {
        const steps = registry.furnitureMaterials.get(definition.material)?.damaged ?? [];
        let x = 0;
        if (before) {
          place(before, [x, 0, row]);
          x -= before.size[0] + 2;
        }
        for (const fraction of [0, ...steps.map((step) => step.from)]) {
          const piece = place(definition, [x, 0, row]);
          if (fraction > 0) {
            damage.set(piece.uid, fraction * definition.breach.durability);
          }
          x -= definition.size[0] + 1;
        }
        if (definition.door) {
          opened.add(place(definition, [x, 0, row]).uid);
        }
      };
      let z = 0;
      for (const [index, definition] of definitions.entries()) {
        placeRow(definition, plain[index], z);
        z += definition.size[2] + 3;
      }
      const state = entities.snapshotState();
      entities.restoreState({
        ...state,
        entities: state.entities.map((saved) => ({
          ...saved,
          ...(damage.has(saved.uid) ? { damage: damage.get(saved.uid) } : {}),
          ...(opened.has(saved.uid) ? { open: true } : {}),
        })),
      });
      const furniture = new FurnitureMeshes(0.5);
      furniture.sync(entities);
      const scene = new Three.Scene();
      scene.background = new Three.Color('#323e49');
      scene.add(furniture.group, new Three.HemisphereLight('#ffffff', '#696052', 2));
      const sun = new Three.DirectionalLight('#fff1d4', 2);
      sun.position.set(-2, 5, -3);
      scene.add(sun);
      const bounds = new Three.Box3().setFromObject(furniture.group);
      const center = bounds.getCenter(new Three.Vector3());
      const size = bounds.getSize(new Three.Vector3());
      const halfFov = Math.tan(Three.MathUtils.degToRad(38 / 2));
      const distance = (Math.max(size.x / 4, size.y / 2) / halfFov + size.z) * 1.1;
      const camera = new Three.PerspectiveCamera(38, 2, 0.1, distance * 4);
      camera.position.copy(center).add(new Three.Vector3(0.1, 0.6, -1).setLength(distance));
      camera.lookAt(center);
      const renderer = new Three.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setSize(1200, 600);
      renderer.render(scene, camera);
      document.body.replaceChildren(renderer.domElement);
      return {
        fixtures: definitions.map((definition) => definition.id),
        calls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
      };
    },
    { threeModule: threeUrl, contentNames: contentFiles, ids: only, withPlain: compare },
  );
  await page.screenshot({ path: out });
  console.log(JSON.stringify({ out, cost, errors }));
  if (errors.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser?.close();
  await server.close();
}
