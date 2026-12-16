// The item search form, the link's requirements and the result beneath them; see `docs/review-map.md`, "Finding items".

import type { Destination } from './siteMapInspect.ts';
import type { SiteMapModel } from './siteMapModel.ts';
import { absenceLine, checkNeed, type Hit, hitLine, type Need, parseSearch, resultLines } from './siteMapSearch.ts';

/** What the panel asks of the page. */
export interface SearchHost {
  /** The shown map's model and destinations; none while no map stands. */
  current: () => { model: SiteMapModel; destinations: readonly Destination[] } | undefined;
  /** Highlights these destinations on the map, nearest first, or none. */
  highlight: (found: readonly Destination[]) => void;
  /** Zooms to a destination and pins its card. */
  open: (destination: Destination) => void;
}

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) =>
  Object.assign(document.createElement(tag), text === undefined ? {} : { textContent: text });

/** The search form and requirement buttons, built into the page's elements. */
export const searchPanel = (host: SearchHost) => {
  const form = document.querySelector<HTMLFormElement>('#find-form')!;
  const input = document.querySelector<HTMLInputElement>('#find-input')!;
  const clearButton = document.querySelector<HTMLButtonElement>('#find-clear')!;
  const needList = document.querySelector<HTMLElement>('#needs')!;
  const output = document.querySelector<HTMLElement>('#found')!;

  const clear = () => {
    for (const button of needList.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', 'false');
    }
    output.replaceChildren();
    delete output.dataset.met;
    host.highlight([]);
  };

  /** Checks a requirement against the shown map, which furnishes every destination in reach the first time. */
  const run = (need: Need | { refused: string }) => {
    clear();
    const current = host.current();
    const result =
      'refused' in need
        ? ({ kind: 'unavailable', reason: need.refused } as const)
        : current && checkNeed(current.model, current.destinations, need);
    if (!result) {
      return;
    }
    const { met, lines } = resultLines(result);
    output.dataset.met = met === undefined ? 'unavailable' : String(met);
    output.append(...lines.map((line, index) => element(index === 0 ? 'strong' : 'div', line)));
    if (result.kind === 'checked') {
      const within = 'refused' in need ? undefined : need.within;
      output.append(
        ...(result.hits.length === 0 ? [element('div', absenceLine(result, within))] : hitRows(result.hits)),
      );
      host.highlight(result.hits.map(({ destination }) => destination));
    }
  };

  const hitRows = (hits: readonly Hit[]) =>
    hits.map((hit, rank) => {
      const row = element('button', hitLine(hit, rank));
      row.type = 'button';
      row.className = 'destination';
      row.addEventListener('click', () => host.open(hit.destination));
      return row;
    });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (input.value.trim() !== '') {
      run(parseSearch(input.value));
    }
  });
  clearButton.addEventListener('click', () => {
    input.value = '';
    clear();
  });

  return {
    /** Offers the link's requirements for the map now shown, whose earlier result no longer holds. */
    shown: (needs: readonly (Need | { refused: string })[]) => {
      clear();
      needList.replaceChildren(
        ...needs.map((need) => {
          const button = element('button', 'refused' in need ? need.refused : need.name);
          button.type = 'button';
          button.className = 'need';
          button.setAttribute('aria-pressed', 'false');
          button.addEventListener('click', () => {
            run(need);
            button.setAttribute('aria-pressed', 'true');
          });
          return button;
        }),
      );
    },
  };
};
