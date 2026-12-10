import { html, render } from 'https://cdn.jsdelivr.net/npm/lit-html@3.3.3/+esm';
import {
  fieldEnabled,
  linkDefaults,
  loadBundledMods,
  makeDeadvox,
  tickMod,
  updateLink,
  validLink,
} from './deadvoxLink.js';

/** @typedef {import('./deadvoxLink.js').LinkState} LinkState */
/** @typedef {import('./deadvoxLink.js').ModCatalogue} ModCatalogue */
/** @typedef {{ link: LinkState, url: string, copied: boolean, catalogue: ModCatalogue }} PageState */
/**
 * @typedef {{
 *   state: PageState,
 *   refresh: () => void,
 *   set: (key: string, value: string | boolean) => void,
 *   onInput: (e: Event) => void,
 *   onSubmit: (e: SubmitEvent) => void,
 *   onCopy: () => Promise<void>,
 *   disabled: (key: keyof LinkState) => boolean,
 * }} LauncherPage
 */

/**
 * Mounts a launcher page: its state, its render and the handlers every page's controls share.
 * @param {(state: PageState, page: LauncherPage) => import('lit-html').TemplateResult} view
 * @param {Partial<LinkState>} [start] the page's own defaults
 */
export const launcherPage = (view, start = {}) => {
  const root = document.body.firstElementChild;
  if (!(root instanceof HTMLElement)) {
    throw new Error('The launcher page has no element to render into');
  }
  /** @type {PageState} */
  const state = {
    link: { ...linkDefaults(), ...start },
    url: '',
    copied: false,
    catalogue: { mods: [], folderMods: [], startMods: [] },
  };
  /** @type {LauncherPage} */
  const page = {
    state,
    refresh: () => {
      state.url = validLink(state.link) ? makeDeadvox(state.link, location.href).href : '';
      render(view(state, page), root);
    },
    set: (key, value) => {
      updateLink(state.link, key, value);
      page.refresh();
    },
    // A control names its link setting in `data-state-key`, or the mod it ticks in `data-mod-id`; checkbox and radio
    // inputs read `checked`.
    onInput: (e) => {
      const t = /** @type {HTMLInputElement} */ (e.target);
      const mod = t.dataset.modId;
      if (mod) {
        tickMod(state.link, mod, t.checked);
        page.refresh();
        return;
      }
      const key = t.dataset.stateKey;
      if (!key || (t.type === 'radio' && !t.checked)) {
        return;
      }
      page.set(key, t.type === 'checkbox' ? t.checked : t.value);
    },
    onSubmit: (e) => {
      e.preventDefault();
      if (state.url && /** @type {HTMLFormElement} */ (e.currentTarget).reportValidity()) {
        location.assign(state.url);
      }
    },
    onCopy: async () => {
      if (!state.url) {
        return;
      }
      try {
        await navigator.clipboard.writeText(state.url);
        state.copied = true;
        page.refresh();
        setTimeout(() => {
          state.copied = false;
          page.refresh();
        }, 1200);
      } catch {
        state.copied = false;
      }
    },
    disabled: (key) => !fieldEnabled(key, state.link),
  };
  page.refresh();
  void loadBundledMods(fetch, new URL('deadvox/bundled-mods.json', location.href)).then((catalogue) => {
    state.catalogue = catalogue;
    page.refresh();
  });
  return page;
};

/**
 * The composed link with its copy button.
 * @param {PageState} state
 * @param {LauncherPage} page
 */
export const linkRow = (state, page) => html`<div class="url-row">
    <input id="deadvox-url" .value=${state.url} type="text" readonly aria-label="Game link" />
    <button type="button" @click=${page.onCopy} ?disabled=${!state.url}>${state.copied ? 'Copied' : 'Copy link'}</button>
  </div>
  <p class="status" role="status" aria-live="polite">${state.url ? '' : 'Correct the highlighted values to make a link.'}</p>`;

/**
 * A detail shown on hover and keyboard focus: one or two sentences of plain fact.
 * @param {string} text
 */
export const info = (text) =>
  html`<span class="info" tabindex="0" role="note" aria-label=${text} data-tip=${text}>i</span>`;
