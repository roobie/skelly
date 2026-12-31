/** The controls page: a drawn keyboard, the action list and the chosen key, over the player's bindings. */

import type { ScreenText } from '@skelly/engine/content';
import type { Refusal } from '@skelly/engine/input';
import { fillText } from '@skelly/engine/text';
import { html, nothing, render, type TemplateResult } from 'lit-html';
import {
  CONTROL_GROUPS,
  CONTROL_TABS,
  type ControlGroup,
  type ControlRow,
  type ControlsPageAddress,
  type ControlTab,
  controlKeyUses,
  controlRows,
  type KeyUse,
  onControlTab,
  searchControlRows,
  sideLabel,
} from '../presentation/controls.ts';
import type { KeyboardInput } from '../presentation/inputBindings.ts';
import { factDetail } from './factDetail.ts';
import { refusalSentence } from './refusalSentence.ts';

type PageText = ScreenText['controlsPage'];

const GROUP_TEXT = {
  move: 'groupMove',
  use: 'groupUse',
  fight: 'groupFight',
  quickbar: 'groupQuickbar',
  inventory: 'groupInventory',
  drive: 'groupDrive',
  read: 'groupRead',
  menus: 'groupMenus',
  debug: 'groupDebug',
  browser: 'groupBrowser',
} as const satisfies Record<ControlGroup, keyof PageText>;
const TAB_TEXT = {
  foot: 'tabFoot',
  driving: 'tabDriving',
  menus: 'tabMenus',
  debug: 'tabDebug',
} as const satisfies Record<ControlTab, keyof PageText>;

/** A drawn key: its physical code and width in key units; an empty code is a gap. */
type Key = readonly [code: string, width: number];
const keys = (codes: readonly string[]): Key[] => codes.map((code) => [code, 1]);
const letters = (text: string): Key[] => keys([...text].map((letter) => `Key${letter}`));
const MAIN_ROWS: readonly (readonly Key[])[] = [
  [['Escape', 1], ['', 1], ...keys(Array.from({ length: 12 }, (_, i) => `F${i + 1}`)), ['', 1]],
  [
    ['Backquote', 1],
    ...keys(Array.from({ length: 10 }, (_, i) => `Digit${(i + 1) % 10}`)),
    ...keys(['Minus', 'Equal']),
    ['Backspace', 2],
  ],
  [['Tab', 1.5], ...letters('QWERTYUIOP'), ...keys(['BracketLeft', 'BracketRight']), ['Backslash', 1.5]],
  [['CapsLock', 1.75], ...letters('ASDFGHJKL'), ...keys(['Semicolon', 'Quote']), ['Enter', 2.25]],
  [['ShiftLeft', 2.25], ...letters('ZXCVBNM'), ...keys(['Comma', 'Period', 'Slash']), ['ShiftRight', 2.75]],
  [
    ['ControlLeft', 1.75],
    ['AltLeft', 1.75],
    ['Space', 8],
    ['AltRight', 1.75],
    ['ControlRight', 1.75],
  ],
];
const SIDE_ROWS: readonly (readonly Key[])[] = [
  [['', 3]],
  keys(['Insert', 'Home', 'PageUp']),
  keys(['Delete', 'End', 'PageDown']),
  [['', 3]],
  [
    ['', 1],
    ['ArrowUp', 1],
    ['', 1],
  ],
  keys(['ArrowLeft', 'ArrowDown', 'ArrowRight']),
];
const MOUSE_KEYS = ['Mouse0', 'Mouse1', 'Mouse2', 'Mouse3', 'Mouse4'];
const DRAWN = new Set(
  [...MAIN_ROWS, ...SIDE_ROWS]
    .flat()
    .map(([code]) => code)
    .concat(MOUSE_KEYS),
);
const FREE_CANDIDATES = MAIN_ROWS.slice(1, 5)
  .flat()
  .map(([code]) => code)
  .filter((code) => code.startsWith('Key') || code.startsWith('Digit'));
/** What a drawn key is marked with where the registry's label is too long for it, or says nothing of its own. */
const GLYPHS: ReadonlyMap<string, string> = new Map([
  ['Escape', 'Esc'],
  ['CapsLock', 'Caps'],
  ['ShiftLeft', 'Shift'],
  ['ShiftRight', 'Shift'],
  ['ControlLeft', 'Ctrl'],
  ['ControlRight', 'Ctrl'],
  ['AltLeft', 'Alt'],
  ['AltRight', 'Alt'],
  ['Backspace', '⌫'],
  ['Insert', 'Ins'],
  ['Delete', 'Del'],
  ['PageUp', 'PgUp'],
  ['PageDown', 'PgDn'],
  ['Mouse0', 'L mouse'],
  ['Mouse1', 'M mouse'],
  ['Mouse2', 'R mouse'],
  ['Mouse3', 'Mouse 4'],
  ['Mouse4', 'Mouse 5'],
  ['NumpadDecimal', 'Num .'],
  ['NumpadDivide', 'Num /'],
  ['NumpadMultiply', 'Num *'],
  ['NumpadSubtract', 'Num −'],
  ['NumpadAdd', 'Num +'],
  ['NumpadEnter', 'Num ⏎'],
]);

interface Alternative {
  readonly id: string;
  readonly alternative: number;
}
interface Notice {
  /** The row it is said beside; the page's own notices have none. */
  readonly id?: string;
  readonly said: string;
  readonly refused: boolean;
}

export interface ControlsPageOptions {
  readonly root: HTMLElement;
  readonly text: PageText;
  readonly keyboard: KeyboardInput;
  readonly address: ControlsPageAddress;
}

export const mountControlsPage = ({ root, text, keyboard, address }: ControlsPageOptions): void => {
  const { registry } = keyboard;
  const { debug, fromGame } = address;
  let tab: ControlTab = 'foot';
  let query = '';
  let topic: readonly string[] = address.actions;
  let selected: string | undefined;
  let capture: Alternative | undefined;
  let release: (() => void) | undefined;
  let notice: Notice | undefined;
  /** A row just changed stays listed, so focus has somewhere to stay when the search no longer finds it. */
  let pinned: string | undefined;
  let confirming = false;
  /** The page's own change of keys is being made, which ends nothing. */
  let committing = false;
  /** The captured action's keys as the capture began. */
  let capturedKeys = '';
  /** The key or button that just made a chord, whose release must not act on the page. */
  let spent: string | undefined;

  const groupTitle = (group: ControlGroup): string => text[GROUP_TEXT[group]];
  const rows = (): ControlRow[] => controlRows(registry, text.browserCap, debug);
  const glyph = (code: string): string => {
    const named = registry.keyLabel(code);
    const label = GLYPHS.get(code) ?? (named.startsWith('Numpad') ? `Num ${named.slice('Numpad'.length)}` : named);
    return label.length === 1 ? label.toUpperCase() : label;
  };

  const stop = () => {
    capture = undefined;
    keyboard.capture = undefined;
    release?.();
    release = undefined;
    draw();
  };
  /** Says why a key was not taken. The capture stays only while the keys it is changing are still the same. */
  const refuse = (id: string, refusal: Refusal) => {
    notice = { id, said: refusalSentence(refusal, text, rows()), refused: true };
    // An edit first takes in the store, so it can find another page's change to these keys before the event does.
    if (JSON.stringify(registry.chords(id)) === capturedKeys) {
      draw();
    } else {
      stop();
    }
  };
  const tabFor = (row: ControlRow): ControlTab =>
    onControlTab(row, tab) ? tab : (CONTROL_TABS.find((candidate) => onControlTab(row, candidate)) ?? tab);
  const start = (id: string, alternative: number) => {
    stop();
    confirming = false;
    notice = undefined;
    const row = rows().find((candidate) => candidate.id === id)!;
    selected = registry.chords(id)[alternative]!.code;
    tab = tabFor(row);
    capture = { id, alternative };
    capturedKeys = JSON.stringify(registry.chords(id));
    release = keyboard.install();
    keyboard.capture = (chord) => {
      if (!capture) {
        return;
      }
      if (!chord) {
        stop();
        return;
      }
      if ('why' in chord) {
        refuse(id, chord);
        return;
      }
      spent = chord.code;
      committing = true;
      const issue = registry.rebindAlternative(id, alternative, chord, debug);
      committing = false;
      if (issue) {
        refuse(id, issue);
        return;
      }
      notice = { id, said: text.saved, refused: false };
      pinned = id;
      selected = chord.code;
      stop();
      root.querySelector<HTMLElement>(`[data-input-action="${id}"] [data-alternative="${alternative}"]`)?.focus();
    };
    draw();
    root.querySelector(`[data-input-action="${id}"]`)?.scrollIntoView?.({ block: 'nearest' });
  };

  const chooseKey = (code: string) => {
    stop();
    notice = undefined;
    selected = code;
    const editable = (controlKeyUses(registry, rows(), tab).get(code) ?? []).filter(({ row }) => row.editable);
    const [only] = editable;
    if (only && editable.length === 1) {
      start(only.row.id, only.alternative);
    } else {
      draw();
    }
  };
  const chooseTab = (next: ControlTab) => {
    tab = next;
    selected = undefined;
    stop();
  };
  const search = (value: string) => {
    query = value;
    topic = [];
    pinned = undefined;
    draw();
  };
  const reset = () => {
    confirming = false;
    committing = true;
    const issue = registry.reset();
    committing = false;
    notice = { said: issue ? refusalSentence(issue, text, rows()) : text.restored, refused: issue !== undefined };
    draw();
  };

  const listed = (all: readonly ControlRow[]): readonly ControlRow[] => {
    const found =
      topic.length > 0 ? all.filter(({ id }) => topic.includes(id)) : searchControlRows(all, query, groupTitle);
    return all.filter((row) => found.includes(row) || row.id === pinned);
  };

  const keyTemplate = (code: string, width: number, uses: ReadonlyMap<string, readonly KeyUse[]>) => {
    if (code === '') {
      return html`<span class="key-gap" style=${`--width:${width}`}></span>`;
    }
    const here = uses.get(code) ?? [];
    const [first] = here;
    return html`<button type="button" class=${`key${selected === code ? ' chosen' : ''}`} style=${`--width:${width}`}
      data-code=${code} data-group=${first?.row.group ?? nothing} aria-pressed=${selected === code}
      title=${here.map(({ row }) => row.name).join(' · ')} @click=${() => chooseKey(code)}>
      <span class="key-glyph">${glyph(code)}</span>
      <span class="key-cap">${first && first.row.group !== 'browser' && first.row.group !== 'debug' ? first.row.cap : ''}</span>
      ${here.length > 1 ? html`<span class="key-more">${fillText(text.more, { count: String(here.length - 1) })}</span>` : ''}
    </button>`;
  };

  const keyboardTemplate = (all: readonly ControlRow[]) => {
    const uses = controlKeyUses(registry, all, tab);
    const block = (side: readonly (readonly Key[])[]) =>
      side.map((row) => html`<div class="key-row">${row.map(([code, width]) => keyTemplate(code, width, uses))}</div>`);
    const extra = [...uses.keys()].filter((code) => !DRAWN.has(code));
    const groups = CONTROL_GROUPS.filter(
      (group) => group !== 'browser' && [...uses.values()].some(([first]) => first?.row.group === group),
    );
    return html`
      <section class="controls-card">
        <div class="control-tabs">
          ${CONTROL_TABS.filter((candidate) => debug || candidate !== 'debug').map(
            (candidate) => html`<button type="button" data-tab=${candidate} aria-pressed=${tab === candidate}
              @click=${() => chooseTab(candidate)}>${text[TAB_TEXT[candidate]]}</button>`,
          )}
        </div>
        <div class="keyboard">
          <div>${block(MAIN_ROWS)}</div>
          <div>${block(SIDE_ROWS)}</div>
          <div class="key-row keyboard-extra">${MOUSE_KEYS.map((code) => keyTemplate(code, 1.4, uses))}
            ${extra.map((code) => keyTemplate(code, 1.4, uses))}</div>
        </div>
        <ul class="control-legend">
          ${groups.map((group) => html`<li data-group=${group}>${groupTitle(group)}</li>`)}
        </ul>
      </section>`;
  };

  const noticeTemplate = (id: string | undefined) =>
    notice && notice.id === id
      ? html`<p class=${`control-notice${notice.refused ? ' refused' : ''}`} role="status">${notice.said}</p>`
      : '';

  const rowTemplate = (row: ControlRow) => html`
    <div class=${`control-row${capture?.id === row.id ? ' capturing' : ''}`} data-input-action=${row.id}>
      <span class="control-name">
        ${row.name}
        ${row.detail === row.name ? '' : factDetail('ⓘ', row.detail)}
        ${row.gesture ? html`<small>${row.gesture}</small>` : ''}
      </span>
      <span class="control-keys">
        ${row.keys.map((label, alternative) =>
          row.editable
            ? html`<button type="button" data-alternative=${alternative}
                aria-pressed=${capture?.id === row.id && capture.alternative === alternative}
                @click=${() => start(row.id, alternative)}>${label}</button>`
            : html`<span class="control-fixed">${label}</span>`,
        )}
      </span>
      ${noticeTemplate(row.id)}
    </div>`;

  const listTemplate = (all: readonly ControlRow[]) => {
    const shown = listed(all);
    return html`
      <section class="controls-card control-list">
        <label for="controls-search">${text.search}</label>
        <input id="controls-search" type="search" autocomplete="off" spellcheck="false" .value=${query}
          @focus=${() => {
            if (capture) {
              stop();
            }
          }}
          @input=${(event: Event) => search((event.target as HTMLInputElement).value)}>
        ${
          topic.length > 0
            ? html`<p class="control-topic">${text.topic} <button type="button" data-show-all @click=${() => search('')}>${text.showAll}</button></p>`
            : ''
        }
        ${shown.length === 0 ? html`<p>${text.noMatches}</p>` : ''}
        ${CONTROL_GROUPS.map((group) => {
          const inGroup = shown.filter((row) => row.group === group);
          return inGroup.length === 0
            ? ''
            : html`<section data-control-group=${group}><h2>${groupTitle(group)}</h2>${inGroup.map(rowTemplate)}</section>`;
        })}
        <p class="control-facts">
          ${factDetail(text.browserControlsLabel, text.nativeEditing)}
          ${factDetail(text.storageLabel, text.storage)}
          ${factDetail(text.keyboardLabel, text.keyboardNote)}
        </p>
      </section>`;
  };

  const useTemplate = (row: ControlRow, alternative: number): TemplateResult => {
    const chord = registry.chords(row.id)[alternative];
    const tabs = CONTROL_TABS.filter((candidate) => onControlTab(row, candidate)).map(
      (candidate) => text[TAB_TEXT[candidate]],
    );
    const active = capture?.id === row.id && capture.alternative === alternative;
    return html`
      <div class="control-use">
        <p><strong>${row.name}</strong> · ${tabs.join(', ')}
          ${chord?.modifier ? html` · ${sideLabel(chord, registry.alternativeLabel(row.id, alternative))}` : ''}</p>
        ${
          active
            ? html`<div class="control-capture" data-capture-target>
                ${fillText(text.capture, { action: row.name })}
                <button type="button" data-cancel @click=${stop}>${text.cancel}</button>
              </div>
              ${noticeTemplate(row.id)}`
            : html`<button type="button" data-change=${row.id} @click=${() => start(row.id, alternative)}>
                ${fillText(text.change, { action: row.name })}</button>`
        }
      </div>`;
  };

  const panelTemplate = (all: readonly ControlRow[]) => {
    if (selected === undefined) {
      return html`<aside class="controls-card control-panel"><p>${text.noKey}</p></aside>`;
    }
    const code = selected;
    const uses = all.flatMap((row) =>
      row.editable
        ? registry.chords(row.id).flatMap((chord, alternative) => (chord.code === code ? [{ row, alternative }] : []))
        : [],
    );
    const fixed = (controlKeyUses(registry, all, tab).get(code) ?? []).filter(({ row }) => !row.editable);
    const onTab = controlKeyUses(registry, all, tab);
    return html`
      <aside class="controls-card control-panel" data-panel-code=${code}>
        <h2>${glyph(code)}</h2>
        ${uses.map(({ row, alternative }) => useTemplate(row, alternative))}
        ${fixed.map(({ row }) => html`<p><strong>${row.name}</strong> · ${text.fixed}</p>`)}
        ${uses.length + fixed.length === 0 ? html`<p>${text.nothingBound}</p>` : ''}
        <p class="control-free">${fillText(text.freeKeys, {
          keys: FREE_CANDIDATES.filter((candidate) => !onTab.has(candidate))
            .map(glyph)
            .join(', '),
        })}</p>
      </aside>`;
  };

  const draw = () => {
    const all = rows();
    render(
      html`
      <header class="controls-card controls-header">
        <div>
          <h1>${text.heading}</h1>
          <p>${text.storedNote}</p>
          ${fromGame ? html`<p data-game-open>${text.gameOpen}</p>` : ''}
          ${registry.diagnostics.map((diagnostic) => html`<p class="control-notice refused">${refusalSentence(diagnostic, text, all)}</p>`)}
          ${noticeTemplate(undefined)}
        </div>
        <div class="controls-header-actions">
          ${
            confirming
              ? html`<span>${text.resetConfirm}</span>
                  <button type="button" data-reset-confirm @click=${reset}>${text.resetAll}</button>
                  <button type="button" @click=${() => {
                    confirming = false;
                    draw();
                  }}>${text.cancel}</button>`
              : html`<button type="button" data-reset @click=${() => {
                  confirming = true;
                  notice = undefined;
                  stop();
                }}>${text.resetAll}</button>`
          }
          ${fromGame ? '' : html`<a class="button-link" href="../">${text.backToLauncher}</a>`}
        </div>
      </header>
      ${keyboardTemplate(all)}
      <div class="controls-columns">${listTemplate(all)}${panelTemplate(all)}</div>`,
      root,
    );
  };

  // A left press is a chord only on the capture box: elsewhere it is a click on the page, its scroll bar included.
  const captures = keyboard.capturesPointer;
  keyboard.capturesPointer = (event) => {
    const taken =
      captures(event) &&
      (event.button !== 0 ||
        (event.target instanceof Element && event.target.closest('[data-capture-target]') !== null));
    spent = taken ? `Mouse${event.button}` : undefined;
    return taken;
  };
  addEventListener(
    'keyup',
    (event) => {
      // Some browsers click a focused button on the release of a Space or Enter that just became its chord.
      if (event.code === spent) {
        spent = undefined;
        event.preventDefault();
      }
    },
    true,
  );
  addEventListener('contextmenu', (event) => {
    if (capture || spent === 'Mouse2') {
      event.preventDefault();
    }
  });
  const leave = () => {
    if (capture) {
      stop();
    }
  };
  addEventListener('blur', leave);
  addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      leave();
    }
  });
  registry.subscribe((bindingsChanged) => {
    // Keys changed elsewhere outdate what the page said, and a capture of an action whose keys they changed.
    if (bindingsChanged && !committing) {
      notice = undefined;
      if (capture && JSON.stringify(registry.chords(capture.id)) !== capturedKeys) {
        stop();
        return;
      }
    }
    draw();
  });
  draw();
  if (topic.length > 0) {
    root.querySelector<HTMLInputElement>('#controls-search')!.focus({ preventScroll: true });
  }
};
