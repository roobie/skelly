import { html } from 'https://cdn.jsdelivr.net/npm/lit-html@3.3.3/+esm';
import { SEED_MAX, SEED_MIN } from './deadvoxLink.js';
import { info, launcherPage, linkRow } from './launcherUi.js';

/** @typedef {import('./launcherUi.js').PageState} PageState */
/** @typedef {import('./launcherUi.js').LauncherPage} LauncherPage */

// The starts a player picks from; the debug launcher offers every site.
const STARTS = [
  { site: '', name: 'Gauntlet', detail: 'Cross a dead town on foot.', tags: ['Saved'] },
  { site: 'tutorial', name: 'Practice', detail: 'A short guided run through the controls.', tags: ['Not saved'] },
  { site: 'holdout', name: 'Holdout', detail: 'Hold a base against the dead.', tags: ['Saved', 'In development'] },
];
const TIMES = [
  { name: 'Dawn', time: '05:30' },
  { name: 'Morning', time: '10:00' },
  { name: 'Noon', time: '12:00' },
  { name: 'Dusk', time: '19:30' },
  { name: 'Night', time: '01:00' },
];
const VIEW_TIERS = [
  { name: 'Low', radius: '64' },
  { name: 'Medium', radius: '96' },
  { name: 'High', radius: '128' },
  { name: 'Ultra', radius: '256' },
];
// "Other" stays picked while its time input holds a named step's time.
let otherTime = false;

/** @param {PageState} state */
const summary = (state) => {
  const d = state.link;
  const start = STARTS.find(({ site }) => site === d.site) ?? STARTS[0];
  const timeName = otherTime ? d.time : TIMES.find(({ time }) => time === d.time)?.name;
  const tier = VIEW_TIERS.find(({ radius }) => radius === d.radius)?.name;
  return [start?.name, d.site === '' ? timeName : undefined, tier].filter(Boolean).join(' · ');
};

/**
 * @param {PageState} state
 * @param {LauncherPage} page
 */
const timeRow = (state, page) => {
  const d = state.link;
  const off = page.disabled('time');
  const named = !otherTime && TIMES.some(({ time }) => time === d.time);
  return html`<fieldset class="row" ?disabled=${off}>
    <legend>Time of day ${off ? info('Practice and Holdout start at their own time.') : ''}</legend>
    <div class="seg">
      ${TIMES.map(
        ({ name, time }) => html`<label class=${named && d.time === time ? 'on' : ''}>
          <input class="sr-only" type="radio" name="time" data-url-param="start-mod" data-state-key="time" value=${time}
            .checked=${named && d.time === time} @change=${() => {
              otherTime = false;
            }} />
          <b>${name}</b><span>${time}</span>
        </label>`,
      )}
      <label class=${named ? '' : 'on'}>
        <input class="sr-only" type="radio" name="time" .checked=${!named} @change=${() => {
          otherTime = true;
          page.refresh();
        }} />
        <b>Other</b>
        ${
          named
            ? html`<span>pick a time</span>`
            : html`<input class="time-other" type="time" required data-state-key="time" aria-label="Start time" .value=${d.time} />`
        }
      </label>
    </div>
  </fieldset>`;
};

/**
 * @param {PageState} state
 * @param {LauncherPage} page
 */
const view = (state, page) => {
  const d = state.link;
  const { mods } = state.catalogue;
  return html`<main class="launcher">
    <form id="launcher-form" @input=${page.onInput} @change=${page.onInput} @submit=${page.onSubmit}>
      <section class="hero">
        <img src="assets/deadvox-survival-logo.webp" alt="" />
        <div>
          <h1>deadvox</h1>
          <p>Singleplayer voxel survival in the browser. Early prototype.</p>
        </div>
        <div class="hero-play">
          <button class="primary play" type="submit" ?disabled=${!state.url}>Play</button>
          <p class="hint">${summary(state)}</p>
        </div>
      </section>

      <section class="card">
        <h2>Start</h2>
        <div class="starts">
          ${STARTS.map(
            (start) => html`<label class=${`start${d.site === start.site ? ' on' : ''}`}>
              <input class="sr-only" type="radio" name="site" data-url-param="mods" data-state-key="site" value=${start.site}
                .checked=${d.site === start.site} />
              <b>${start.name}</b>
              <span>${start.detail}</span>
              <span class="tags">${start.tags.map((tag) => html`<i class=${tag === 'In development' ? 'tag flag' : 'tag'}>${tag}</i>`)}</span>
            </label>`,
          )}
        </div>
        ${timeRow(state, page)}
        <fieldset class="row">
          <legend>View distance ${info('How far the world is drawn. A longer view draws more of the world every frame.')}</legend>
          <div class="seg">
            ${VIEW_TIERS.map(
              ({ name, radius }) => html`<label class=${d.radius === radius ? 'on' : ''}>
                <input class="sr-only" type="radio" name="radius" data-url-param="radius" data-state-key="radius" value=${radius}
                  .checked=${d.radius === radius} />
                <b>${name}</b><span>${radius} m</span>
              </label>`,
            )}
          </div>
        </fieldset>
        <div class="row">
          <label for="seed">World seed ${info('The number a world is built from. Another number builds another world.')}</label>
          <div class="seed">
            <input id="seed" name="seed" data-url-param="seed" data-state-key="seed" type="number" step="1" min=${SEED_MIN}
              max=${SEED_MAX} required .value=${d.seed} />
            <button type="button" @click=${() => page.set('seed', String(Math.floor(Math.random() * SEED_MAX) + 1))}>Random</button>
          </div>
        </div>
      </section>

      ${
        mods.length > 0
          ? html`<section class="card">
        <h2>Mods</h2>
        <div class="mods">
          ${mods.map(
            (mod) => html`<label class=${`mod${d.mods.includes(mod.id) ? ' on' : ''}`}>
              <input type="checkbox" data-url-param="mods" data-mod-id=${mod.id} .checked=${d.mods.includes(mod.id)} />
              <div><b>${mod.label}</b><p>${mod.detail}</p></div>
            </label>`,
          )}
        </div>
      </section>`
          : ''
      }

      <section class="card">
        <details>
          <summary>Link to this setup</summary>
          ${linkRow(state, page)}
        </details>
      </section>
    </form>

    <section class="card">
      <h2>Tools</h2>
      <div class="tools">
        <a class="tool" href="deadvox/map.html"><b>World map</b><span>A seed's whole map, without playing.</span></a>
        <a class="tool" href="deadvox/controls.html"><b>Controls</b><span>See and change the game's keys.</span></a>
        <a class="tool" href="deadvox/sounds.html"><b>Sounds</b><span>Every sound in the game.</span></a>
        <a class="tool" href="benchmarks.html"><b>Benchmarks</b><span>Measure how the game runs on this computer.</span></a>
        <a class="tool" href="https://roobie.github.io/skelly-assets/"><b>Asset library</b><span>Guns, things and vehicles, with their authoring tools.</span></a>
        <a class="tool" href="deadvox/credits.html"><b>Credits</b><span>Whose work the game uses, and under which licences.</span></a>
        <a class="tool" href="debug.html"><b>Debug launcher</b><span>Development tools, other sites and look fixtures.</span></a>
      </div>
      <h3>Playtests</h3>
      <ul class="links" aria-label="Playtests">
        <li><a href="deadvox/playtest/round1/">Round 1</a></li>
        <li><a href="https://deadvox-playtest-round2.surge.sh/">Round 2</a></li>
      </ul>
    </section>

    <footer>Source: <a href="https://github.com/roobie/skelly">github.com/roobie/skelly</a></footer>
  </main>`;
};

launcherPage(view);
