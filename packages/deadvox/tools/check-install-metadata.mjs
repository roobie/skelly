// biome-ignore-all lint/correctness/noNodejsModules: Node-only check runs after the Vite build.
import { readFileSync } from 'node:fs';

const icon = /<link rel="icon" type="image\/svg\+xml" href="\.\/favicon\.svg" \/>/;
const manifestLink = /<link rel="manifest" href="\.\/manifest\.webmanifest" \/>/;
for (const page of ['index.html', 'sounds.html', 'controls.html', 'credits.html']) {
  if (!icon.test(readFileSync(page, 'utf8'))) {
    throw new Error(`${page} must link the SVG favicon`);
  }
  if (!icon.test(readFileSync(`dist/${page}`, 'utf8'))) {
    throw new Error(`dist/${page} must retain the SVG favicon link`);
  }
}
for (const page of ['index.html', 'dist/index.html']) {
  if (!manifestLink.test(readFileSync(page, 'utf8'))) {
    throw new Error(`${page} must link the web app manifest beside the game page`);
  }
}
const source = readFileSync('public/favicon.svg');
if (source.byteLength >= 1024) {
  throw new Error('public/favicon.svg must stay under 1 KB');
}
if (!readFileSync('dist/favicon.svg').equals(source)) {
  throw new Error('the build must include the public favicon unchanged');
}

const manifestBytes = readFileSync('public/manifest.webmanifest');
if (!readFileSync('dist/manifest.webmanifest').equals(manifestBytes)) {
  throw new Error('the build must include the public manifest unchanged');
}
/** @type {{ display?: string; scope: string; start_url: string; icons?: { src: string; sizes: string }[] }} */
const manifest = JSON.parse(manifestBytes.toString('utf8'));
if (manifest.display !== 'standalone') {
  throw new Error('the manifest must open the game in a standalone window');
}
if ('id' in manifest) {
  throw new Error(
    'the manifest must not set id: it resolves against the origin and would merge every copy of the game',
  );
}
if (!manifest.icons?.some((entry) => entry.src === './favicon.svg' && entry.sizes === 'any')) {
  throw new Error('the manifest must offer the SVG favicon at any size');
}

// A game served at the origin (preview) and one under a subfolder (Pages, frozen playtests) must both
// resolve to their own folder, and the subfolder's parent (the site launcher) must stay outside the scope.
for (const folder of [
  'https://example.test/',
  'https://example.test/skelly/deadvox/',
  'https://example.test/playtest/7/play/',
]) {
  const manifestUrl = new URL('./manifest.webmanifest', `${folder}index.html`);
  const scope = new URL(manifest.scope, manifestUrl).href;
  const start = new URL(manifest.start_url, manifestUrl).href;
  if (scope !== folder || start !== folder) {
    throw new Error(
      `the manifest start_url and scope must resolve to the game's folder (${folder}): ${start}, ${scope}`,
    );
  }
  const parent = new URL('../', folder).href;
  if (parent !== folder && parent.startsWith(scope)) {
    throw new Error(`the manifest scope must not cover the site launcher above ${folder}`);
  }
}
