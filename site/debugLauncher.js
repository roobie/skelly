import { html } from 'https://cdn.jsdelivr.net/npm/lit-html@3.3.3/+esm';
import { PACK_GROUPS, pack, SEED_MAX, SEED_MIN, siteOffered, WEATHERING_STRENGTH_MAX } from './deadvoxLink.js';
import { launcherPage, linkRow } from './launcherUi.js';

/** @typedef {import('./launcherUi.js').PageState} PageState */
/** @typedef {import('./launcherUi.js').LauncherPage} LauncherPage */
/** @typedef {import('./deadvoxLink.js').Pack} Pack */

const SITES = [
  { site: '', name: 'Gauntlet', note: 'product default' },
  { site: 'holdout', name: 'Holdout', note: '' },
  { site: 'tutorial', name: 'Practice tutorial', note: 'not saved' },
  { site: 'city', name: 'Stress-test city', note: '' },
  { site: 'forest', name: 'Forest', note: 'trees, first look' },
  { site: 'testHouse', name: 'Test house', note: 'showroom' },
  { site: 'weatheringTest', name: 'Weathering comparison', note: '' },
];
const PLAYER_MODS = 'Player mods';
let search = '';
let group = PLAYER_MODS;

/**
 * @param {string} query
 * @param {{ id: string, name: string }} row
 */
const matches = (query, { id, name }) => {
  const q = query.trim().toLowerCase();
  return q === '' || id.toLowerCase().includes(q) || name.toLowerCase().includes(q);
};

/**
 * @param {PageState} state
 * @param {LauncherPage} page
 */
const packList = (state, page) => {
  const d = state.link;
  const players = state.catalogue.mods.map((mod) => ({ id: mod.id, name: mod.label, group: PLAYER_MODS }));
  const packs = state.catalogue.folderMods.map(pack);
  const starts = new Set(state.catalogue.startMods);
  const groups = [PLAYER_MODS, ...PACK_GROUPS.map(([name]) => name)].map((name) => ({
    name,
    count: (name === PLAYER_MODS ? players : packs.filter((row) => row.group === name)).length,
  }));
  const searching = search.trim() !== '';
  const shown = [...players, ...packs].filter((row) => (searching ? matches(search, row) : row.group === group));
  const chosen = packs.find(({ id }) => id === d.fixture);
  // Any pack can join the start; a pack with one start row of its own can also be the start, one at a time.
  /** @param {Pack} row */
  const packRow = (row) => html`<div class="row">
      <label class="pack"><input type="checkbox" data-url-param="mods" data-mod-id=${row.id} .checked=${d.mods.includes(row.id)} ?disabled=${page.disabled('mods')} />
        <b>${row.name}</b>${searching ? html`<span class="group-note">${row.group}</span>` : ''}<code>${row.id}</code></label>
      ${
        starts.has(row.id)
          ? html`<label class="start-here"><input type="radio" name="fixture" data-url-param="start-mod" data-state-key="fixture" value=${row.id} .checked=${d.fixture === row.id} ?disabled=${page.disabled('fixture')} />
            Start here</label>`
          : ''
      }
    </div>`;
  return html`<section class="card">
    <h2>Mods and look fixtures <span class="sub">tick a pack to add it to any start; “Start here” opens the run at the pack’s own start instead of the site above</span></h2>
    <input type="search" placeholder=${`Search ${players.length + packs.length} packs by name or id`} aria-label="Search packs"
      .value=${search} @input=${(/** @type {Event} */ e) => {
        e.stopPropagation();
        search = /** @type {HTMLInputElement} */ (e.currentTarget).value;
        page.refresh();
      }} />
    <p class="fixture-choice">
      ${
        chosen
          ? html`Start pack: <b>${chosen.name}</b> <code>${chosen.id}</code>
            <button type="button" @click=${() => page.set('fixture', '')}>Clear</button>`
          : 'No start pack: the run starts at the site above.'
      }
    </p>
    <div class="fixtures">
      <nav class="groups" aria-label="Pack groups">
        ${groups.map(
          (
            row,
          ) => html`<button type="button" class=${!searching && row.name === group ? 'on' : ''} ?disabled=${row.count === 0}
            @click=${() => {
              group = row.name;
              search = '';
              page.refresh();
            }}>${row.name} <span>${row.count}</span></button>`,
        )}
      </nav>
      <div class="flist">${shown.length > 0 ? shown.map(packRow) : html`<p class="muted">No pack matches.</p>`}</div>
    </div>
  </section>`;
};

/**
 * @param {PageState} state
 * @param {LauncherPage} page
 */
const view = (state, page) => {
  const d = state.link;
  return html`<main class="launcher">
    <form id="debug-form" @input=${page.onInput} @change=${page.onInput} @submit=${page.onSubmit}>
      <section class="hero compact">
        <div>
          <h1>deadvox · debug launcher</h1>
          <p>For developing and reviewing the game.</p>
        </div>
        <div class="hero-play">
          <a href="./">← Launcher</a>
          <button class="primary" type="submit" ?disabled=${!state.url}>Launch</button>
        </div>
      </section>

      <div class="two">
        <section class="card">
          <h2>Site</h2>
          <fieldset class="sitelist" ?disabled=${page.disabled('site')}>
            <legend class="sr-only">Site</legend>
            ${SITES.map(
              (row) => html`<label class=${d.site === row.site ? 'on' : ''}>
                <input type="radio" name="site" data-url-param="start-mod" data-state-key="site" value=${row.site}
                  .checked=${d.site === row.site} ?disabled=${!siteOffered(d, row.site)} />
                <b>${row.name}</b>${row.note ? html`<span>${row.note}</span>` : ''}
              </label>`,
            )}
          </fieldset>
          <div class="row"><label for="time">Start time</label>
            <input id="time" type="time" required data-url-param="start-mod" data-state-key="time" .value=${d.time} ?disabled=${page.disabled('time')} /></div>
          <div class="row"><label for="seed">Seed</label>
            <input id="seed" type="number" step="1" min=${SEED_MIN} max=${SEED_MAX} required data-url-param="seed" data-state-key="seed" .value=${d.seed} /></div>
          <div class="row"><label for="radius">View radius (m)</label>
            <input id="radius" type="number" min="32" max="256" step="1" required data-url-param="radius" data-state-key="radius" .value=${d.radius} /></div>
        </section>

        <section class="card">
          <h2>Development tools</h2>
          <label class="check"><input type="checkbox" data-url-param="debug" data-state-key="debug" .checked=${d.debug} />
            Development tools on <code>#{debug:true}</code></label>
          <div class="row"><label for="at">Start position (m)</label>
            <input id="at" type="text" placeholder="x, z, yaw°" autocomplete="off" data-url-param="at" data-state-key="at" .value=${d.at} ?disabled=${page.disabled('at')} /></div>
          <div class="row"><label for="focus">Showroom focus</label>
            <input id="focus" type="text" placeholder="furniture id (test house)" autocomplete="off" spellcheck="false" data-url-param="focus" data-state-key="focus" .value=${d.focus} ?disabled=${page.disabled('focus')} /></div>
          <div class="row"><label for="wobbleFlat">Wobble ratio</label>
            <input id="wobbleFlat" type="number" min="0" max="1" step="any" placeholder="content default" data-url-param="wobbleFlat" data-state-key="wobbleFlat" .value=${d.wobbleFlat} ?disabled=${page.disabled('wobbleFlat')} /></div>
          <div class="row"><label for="weathering">Weathering</label>
            <input id="weathering" type="number" min="0" max=${WEATHERING_STRENGTH_MAX} step="any" placeholder="content default" data-url-param="weathering" data-state-key="weathering" .value=${d.weathering} ?disabled=${page.disabled('weathering')} /></div>
          <div class="row"><label for="weatheringVariation">Weathering variation</label>
            <input id="weatheringVariation" type="number" min="0" max="1" step="any" placeholder="content default" data-url-param="weatheringVariation" data-state-key="weatheringVariation" .value=${d.weatheringVariation} ?disabled=${page.disabled('weatheringVariation')} /></div>
          <div class="row"><label for="weatheringSplit">Weathering split (x m)</label>
            <input id="weatheringSplit" type="number" min="-256" max="256" step="any" placeholder="site default" data-url-param="weatheringSplit" data-state-key="weatheringSplit" .value=${d.weatheringSplit} ?disabled=${page.disabled('weatheringSplit')} /></div>
          <div class="row"><label for="actors">Zombie models</label>
            <select id="actors" data-url-param="actors" data-state-key="actors" .value=${d.actors}>
              <option value="">Detailed</option>
              <option value="boxes">Boxes</option>
            </select></div>
        </section>
      </div>

      ${packList(state, page)}

      <section class="card">
        <h2>Direct link</h2>
        ${linkRow(state, page)}
      </section>
    </form>
  </main>`;
};

launcherPage(view, { debug: true });
