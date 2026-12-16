import { html } from 'https://cdn.jsdelivr.net/npm/lit-html@3.3.3/+esm';
import { SEED_MAX, SEED_MIN, siteOffered } from './deadvoxLink.js';
import { launcherPage, linkRow } from './launcherUi.js';

/** @typedef {import('./launcherUi.js').PageState} PageState */
/** @typedef {import('./launcherUi.js').LauncherPage} LauncherPage */

const BENCHES = [
  {
    bench: '1',
    name: 'World benchmark',
    detail: 'Loads and streams the world at each plan entry and records frame times.',
  },
  { bench: 'shamblers', name: 'Shambler benchmark', detail: 'Runs each count of shamblers in the forest at night.' },
  { bench: 'report', name: 'Benchmark report', detail: 'The results this browser has kept.' },
];
// The sites a benchmark can run in; without one each benchmark keeps its own workload.
const SITES = [
  { site: '', name: 'Benchmark default' },
  { site: 'city', name: 'Stress-test city' },
  { site: 'forest', name: 'Forest' },
];

/**
 * @param {PageState} state
 * @param {LauncherPage} page
 */
const view = (state, page) => {
  const d = state.link;
  return html`<main class="launcher">
    <form id="bench-form" @input=${page.onInput} @change=${page.onInput} @submit=${page.onSubmit}>
      <section class="hero compact">
        <div>
          <h1>deadvox · benchmarks</h1>
          <p>Measure how the game runs on this computer.</p>
        </div>
        <div class="hero-play">
          <a href="./">← Launcher</a>
          <button class="primary" type="submit" ?disabled=${!state.url}>Run</button>
        </div>
      </section>

      <section class="card">
        <h2>Benchmark</h2>
        <div class="starts">
          ${BENCHES.map(
            (row) => html`<label class=${`start${d.bench === row.bench ? ' on' : ''}`}>
              <input class="sr-only" type="radio" name="bench" data-url-param="bench" data-state-key="bench" value=${row.bench}
                .checked=${d.bench === row.bench} />
              <b>${row.name}</b><span>${row.detail}</span>
            </label>`,
          )}
        </div>
        <div class="row" ?hidden=${page.disabled('seed')}><label for="seed">Seed</label>
          <input id="seed" type="number" step="1" min=${SEED_MIN} max=${SEED_MAX} required data-url-param="seed" data-state-key="seed" .value=${d.seed} ?disabled=${page.disabled('seed')} /></div>
        <div class="row" ?hidden=${page.disabled('site')}><label for="site">Site</label>
          <select id="site" data-url-param="start-mod" data-state-key="site" .value=${d.site} ?disabled=${page.disabled('site')}>
            ${SITES.filter((row) => siteOffered(d, row.site)).map((row) => html`<option value=${row.site}>${row.name}</option>`)}
          </select></div>
        <div class="row" ?hidden=${page.disabled('time')}><label for="time">Start time</label>
          <input id="time" type="time" required data-url-param="start-mod" data-state-key="time" .value=${d.time} ?disabled=${page.disabled('time')} /></div>
      </section>

      <section class="card" ?hidden=${d.bench !== '1'}>
        <h2>World benchmark</h2>
        <div class="row"><label for="plan">Plan (block size:radius m, comma-separated)</label>
          <input id="plan" type="text" autocomplete="off" required data-url-param="plan" data-state-key="plan" .value=${d.plan} ?disabled=${page.disabled('plan')} /></div>
        <div class="row"><label for="worldIndex">Start at plan entry</label>
          <input id="worldIndex" type="number" min="0" step="1" required data-url-param="i" data-state-key="worldIndex" .value=${d.worldIndex} ?disabled=${page.disabled('worldIndex')} /></div>
        <div class="row"><label for="renderScales">Render scales (comma-separated, such as 1,0.75,0.5; each is a run, drawn with post-processing)</label>
          <input id="renderScales" type="text" autocomplete="off" placeholder="the content's scale" data-url-param="renderScale" data-state-key="renderScales" .value=${d.renderScales} ?disabled=${page.disabled('renderScales')} /></div>
        <div class="row"><label for="shamblers">Detailed shamblers (0 disables them)</label>
          <input id="shamblers" type="number" min="0" max="500" step="1" required data-url-param="shamblers" data-state-key="shamblers" .value=${d.shamblers} ?disabled=${page.disabled('shamblers')} /></div>
        <label class="check"><input type="checkbox" data-url-param="quick" data-state-key="quick" .checked=${d.quick} ?disabled=${page.disabled('quick')} />
          Quick check (short, not a result)</label>
        <p class="muted">Plan block sizes: 0.25, 0.5 or 1 m; radius: 16–512 m per entry.</p>
      </section>

      <section class="card" ?hidden=${d.bench !== 'shamblers'}>
        <h2>Shambler benchmark</h2>
        <div class="row"><label for="n">Shambler counts (unique integers, 1–500)</label>
          <input id="n" type="text" inputmode="numeric" autocomplete="off" required data-url-param="shamblers" data-state-key="n" .value=${d.n} ?disabled=${page.disabled('n')} /></div>
        <div class="row"><label for="shamblerIndex">Start at count entry</label>
          <input id="shamblerIndex" type="number" min="0" step="1" required data-url-param="i" data-state-key="shamblerIndex" .value=${d.shamblerIndex} ?disabled=${page.disabled('shamblerIndex')} /></div>
        <p class="muted">The forest site and view radius are fixed by this benchmark.</p>
      </section>

      <section class="card">
        <h2>Direct link</h2>
        ${linkRow(state, page)}
      </section>
    </form>
  </main>`;
};

launcherPage(view, { bench: '1', time: '12:00' });
