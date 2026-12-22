// biome-ignore-all lint/correctness/noNodejsModules: dev tool; launches headless Chromium and writes a screenshot
// biome-ignore-all lint/suspicious/noConsole: CLI report goes to stdout/stderr
//
// Headless render probe: see the game without a display, on the host's GPU when it has one.
//
//   node tools/render-probe.mjs <url> [--out shot.png] [--wait ms]
//                               [--scan cyan,magenta|none] [--window x,y,w,h] [--click selector]
//
// --click presses the element matching the given selector (for example the start control `#go`)
// once it is enabled, so a hash `cam` pose renders in the world instead of on the start screen.
//
// Opens <url> in Playwright Chromium, on SwiftShader (software WebGL) where there is no GPU, waits, screenshots,
// and scans the screenshot's pixels. It prints the WebGL renderer string, filtered console
// output, page errors, and scan results. Use it to verify shader/render changes and to
// reproduce a visual bug at an exact camera pose on a host with no GPU or display (headless
// Firefox cannot create a WebGL context there at all).
//
// Scans (only the page's first <canvas> area, so the debug UI panel is ignored):
//   cyan     hot-check family (hash `hotcheck:true`): b > r+40 && g > r+40. The hot check colours by
//            material; full/half/checker fill = NaN / Inf-or->8 / negative.
//   magenta  crack-check (hash `crackcheck:true`): r > 180 && g < 80 && b > 180 = background showing
//            through. Any hit is flagged.
//   Strongly saturated pure-colour counts are also printed (informational, never flagged).
//
// --window x,y,w,h dumps raw "r,g,b" pixels of that screenshot rectangle (max 4096 pixels).
//
// Exit codes: 0 ok; 1 page error, navigation failure, WebGL not initialised, missing
// browser, or a scan found flagged pixels; 2 usage error. Console errors are reported but
// do not fail the run (they include harmless noise such as 404s).
//
// Caveat: SwiftShader is a CPU rasteriser. A clean run there does not prove a real GPU/driver is
// clean (and vice versa); the renderer line says which one produced the pixels. It is slow,
// hence the long waits/timeouts.
//
// The <url> sets its debug toggles in the page hash, as in `#{debug:true,cam:[x,y,z,yaw,pitch,roll]}`;
// see `src/hashState.ts`, `HASH_KEYS`, `src/debug/lookUrl.ts`, `LOOK_KEYS`, and `src/debug/camUrl.ts`.
//
// One-time per host: `npx playwright install chromium`.

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { launchChromium } from '../test/browser/chromium.mjs';
import { browserStageUrl } from '../test/browser/stage-mode.mjs';
import { launchLookBrowser } from './lookBrowser.mjs';

const USAGE =
  'usage: node tools/render-probe.mjs <url> [--out shot.png] [--wait ms] [--scan cyan,magenta|none] [--window x,y,w,h] [--click selector]';
const NOISE = /Lit is in dev mode|MobActorMeshes|\[vite\] (connecting|connected)/;
/** @typedef {'cyan' | 'magenta'} ScanKind */
/** @typedef {[x: number, y: number, width: number, height: number]} PixelWindow */
/** @type {readonly ScanKind[]} */
const SCAN_KINDS = ['cyan', 'magenta'];
const MAX_WINDOW_PIXELS = 4096;
const SCREENSHOT_TIMEOUT_MS = 90_000;
const NAV_TIMEOUT_MS = 60_000;

/** @type {(message: string) => never} */
const usage = (message) => {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
};

/**
 * @param {string} kind
 * @returns {kind is ScanKind}
 */
const isScanKind = (kind) => SCAN_KINDS.some((known) => known === kind);

/**
 * @param {string} text
 * @param {number} count
 * @param {string} label
 */
const parseNumbers = (text, count, label) => {
  const parts = text.split(',').map(Number);
  if (parts.length !== count || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    usage(`${label} expects ${count} non-negative integers, got "${text}"`);
  }
  return parts;
};

/**
 * @typedef {object} ProbeOptions
 * @property {string | undefined} url
 * @property {string | undefined} out
 * @property {number} wait
 * @property {ScanKind[]} scan
 * @property {PixelWindow | undefined} window
 * @property {string | undefined} click
 */

// One handler per option; each validates its value and stores it on the parsed-options object.
// parseNumbers checks the count, so its result has the tuple length each handler asks for.
/** @type {Record<string, (target: ProbeOptions, value: string) => void>} */
const OPTION_HANDLERS = {
  '--out': (target, value) => {
    target.out = value;
  },
  '--wait': (target, value) => {
    [target.wait] = /** @type {[number]} */ (parseNumbers(value, 1, '--wait'));
  },
  '--scan': (target, value) => {
    target.scan = [];
    for (const kind of value === 'none' ? [] : value.split(',')) {
      if (!isScanKind(kind)) {
        usage(`--scan: unknown kind "${kind}"`);
      }
      target.scan.push(kind);
    }
  },
  '--window': (target, value) => {
    const pixelWindow = /** @type {PixelWindow} */ (parseNumbers(value, 4, '--window'));
    target.window = pixelWindow;
    const area = pixelWindow[2] * pixelWindow[3];
    if (area > MAX_WINDOW_PIXELS || area === 0) {
      usage(`--window must cover 1..${MAX_WINDOW_PIXELS} pixels`);
    }
  },
  '--click': (target, value) => {
    target.click = value;
  },
};

/**
 * @param {readonly string[]} argv
 * @returns {ProbeOptions & { url: string }}
 */
const parseArgs = (argv) => {
  /** @type {ProbeOptions} */
  const opts = {
    url: undefined,
    out: undefined,
    wait: 25_000,
    scan: [...SCAN_KINDS],
    window: undefined,
    click: undefined,
  };
  const rest = [...argv];
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (!arg.startsWith('--')) {
      if (opts.url !== undefined) {
        usage(`unexpected argument "${arg}"`);
      }
      opts.url = arg;
      continue;
    }
    const handler = OPTION_HANDLERS[arg];
    if (!handler) {
      usage(`unknown option ${arg}`);
    }
    const value = rest.shift();
    if (value === undefined) {
      usage(`${arg} needs a value`);
    }
    handler(opts, value);
  }
  if (opts.url === undefined) {
    usage('missing <url>');
  }
  return { ...opts, url: opts.url };
};

/** @typedef {{ x: number; y: number; width: number; height: number }} CanvasRect */
/** @typedef {{ count: number; first: number[][] }} ScanBucket */

/**
 * Runs inside the page: decodes the PNG on a 2D canvas (no Node image dependency) and scans.
 * @param {{ b64: string; rect: CanvasRect; scan: readonly ScanKind[]; window: PixelWindow | undefined }} request
 */
const scanInPage = async ({ b64, rect, scan, window: win }) => {
  const img = new Image();
  img.src = `data:image/png;base64,${b64}`;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d');
  if (!g) {
    throw new Error('A fresh canvas has no 2D context');
  }
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  /** @type {ScanBucket} */
  const cyan = { count: 0, first: [] };
  /** @type {ScanBucket} */
  const magenta = { count: 0, first: [] };
  /** @type {Record<string, number>} */
  const saturated = {};
  /**
   * @param {ScanBucket} bucket
   * @param {number[]} hit
   */
  const record = (bucket, hit) => {
    bucket.count += 1;
    if (bucket.first.length < 12) {
      bucket.first.push(hit);
    }
  };
  // Pure-colour class: every channel high (>=200) or low (<=55), mixed; e.g. "RB" = magenta.
  /**
   * @param {number} r
   * @param {number} gg
   * @param {number} b
   */
  const pureClass = (r, gg, b) => {
    const chans = [r, gg, b];
    const allHigh = chans.every((v) => v >= 200);
    const allLow = chans.every((v) => v <= 55);
    if (allHigh || allLow || !chans.every((v) => v >= 200 || v <= 55)) {
      return '';
    }
    return `${r >= 200 ? 'R' : ''}${gg >= 200 ? 'G' : ''}${b >= 200 ? 'B' : ''}`;
  };
  /**
   * @param {number} x
   * @param {number} y
   */
  const scanPixel = (x, y) => {
    const i = (y * c.width + x) * 4;
    const [r, gg, b] = /** @type {[number, number, number]} */ ([d[i], d[i + 1], d[i + 2]]);
    if (scan.includes('cyan') && b > r + 40 && gg > r + 40) {
      record(cyan, [x, y, r, gg, b]);
    }
    if (scan.includes('magenta') && r > 180 && gg < 80 && b > 180) {
      record(magenta, [x, y, r, gg, b]);
    }
    const key = pureClass(r, gg, b);
    if (key) {
      saturated[key] = (saturated[key] ?? 0) + 1;
    }
  };
  const x1 = Math.min(c.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(c.height, Math.ceil(rect.y + rect.height));
  for (let y = Math.max(0, Math.floor(rect.y)); y < y1; y += 1) {
    for (let x = Math.max(0, Math.floor(rect.x)); x < x1; x += 1) {
      scanPixel(x, y);
    }
  }
  /**
   * @param {number} wx
   * @param {number} ww
   * @param {number} y
   */
  const dumpRow = (wx, ww, y) => {
    const row = [];
    for (let x = wx; x < Math.min(wx + ww, c.width); x += 1) {
      const i = (y * c.width + x) * 4;
      row.push(`${d[i]},${d[i + 1]},${d[i + 2]}`);
    }
    return `${y}: ${row.join(' | ')}`;
  };
  const rows = [];
  if (win) {
    const [wx, wy, ww, wh] = win;
    for (let y = wy; y < Math.min(wy + wh, c.height); y += 1) {
      rows.push(dumpRow(wx, ww, y));
    }
  }
  return { size: [c.width, c.height], cyan, magenta, saturated, rows };
};

// Runs inside the page. Re-requesting the page's own context type returns that context.
const probeGl = () => {
  const cv = document.querySelector('canvas');
  if (!cv) {
    return { ok: false, renderer: 'no <canvas> on page', rect: undefined };
  }
  const ctx = cv.getContext('webgl2') ?? cv.getContext('webgl');
  const box = cv.getBoundingClientRect();
  const rect = { x: box.x, y: box.y, width: box.width, height: box.height };
  if (!ctx) {
    return { ok: false, renderer: 'no webgl context', rect };
  }
  const ext = ctx.getExtension('WEBGL_debug_renderer_info');
  return {
    ok: true,
    renderer: ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER),
    rect,
  };
};

const opts = parseArgs(process.argv.slice(2));
const out = opts.out ?? join(await mkdtemp(join(tmpdir(), 'render-probe-')), 'shot.png');

let browser;
try {
  browser = await launchLookBrowser((args) => launchChromium('render-probe', { args }));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`could not launch Chromium: ${message.split('\n')[0]}`);
  if (/Executable doesn't exist|playwright install/.test(message)) {
    console.error('hint: run `npx playwright install chromium` once on this host');
  }
  process.exit(1);
}

let failed = false;
/** @type {{ type: string; text: string }[]} */
const logs = [];
/** @type {string[]} */
const pageErrors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  page.on('console', (m) => logs.push({ type: m.type(), text: m.text() }));
  page.on('pageerror', (e) => pageErrors.push(e.message));
  try {
    await page.goto(browserStageUrl('render-probe', opts.url), { timeout: NAV_TIMEOUT_MS });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`navigation failed: ${message.split('\n')[0]}`);
    process.exit(1);
  }
  if (opts.click) {
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.getAttribute('aria-disabled') !== 'true',
      opts.click,
      {
        timeout: NAV_TIMEOUT_MS,
      },
    );
    await page.click(opts.click);
  }
  await page.waitForTimeout(opts.wait);
  const png = await page.screenshot({ path: out, timeout: SCREENSHOT_TIMEOUT_MS });
  const gl = await page.evaluate(probeGl);
  const scan = await page.evaluate(scanInPage, {
    b64: png.toString('base64'),
    rect: gl.rect ?? { x: 0, y: 0, width: 1360, height: 920 },
    scan: opts.scan,
    window: opts.window,
  });

  console.log(`screenshot: ${out} (${scan.size[0]}x${scan.size[1]})`);
  console.log(`renderer: ${gl.renderer}`);
  if (!gl.ok) {
    console.log('FAIL: WebGL did not initialise');
    failed = true;
  }

  const shown = logs.filter((l) => !NOISE.test(l.text) && ['error', 'warning'].includes(l.type));
  console.log(`console errors/warnings (${shown.length}):`);
  for (const l of shown.slice(0, 20)) {
    console.log(`  ${l.type}: ${l.text.slice(0, 400)}`);
  }
  console.log(`page errors (${pageErrors.length}):`);
  for (const e of pageErrors.slice(0, 20)) {
    console.log(`  ${e.slice(0, 400)}`);
  }
  if (pageErrors.length > 0) {
    failed = true;
  }

  for (const kind of opts.scan) {
    const r = scan[kind];
    console.log(`scan ${kind}: ${r.count} pixels${r.count ? ' FLAGGED' : ''}`);
    for (const p of r.first) {
      console.log(`  x=${p[0]} y=${p[1]} rgb=${p.slice(2).join(',')}`);
    }
    if (r.count > 0) {
      failed = true;
    }
  }
  if (opts.scan.length > 0) {
    console.log(`saturated pure colours (info): ${JSON.stringify(scan.saturated)}`);
  }
  if (opts.window) {
    console.log(`window ${opts.window.join(',')} (r,g,b):`);
    for (const row of scan.rows) {
      console.log(`  ${row}`);
    }
  }
} finally {
  await browser.close();
}
console.log(failed ? 'RESULT: FAIL' : 'RESULT: ok');
process.exit(failed ? 1 : 0);
