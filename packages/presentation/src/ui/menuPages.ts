// The pages of the pause and title card. The card shows one view at a time: every part of it names the views
// it belongs to in `data-menu-view`, and `menu-open` buttons swap them (`packages/deadvox/INTERFACE.md`,
// "Pause and title card").

import type { ScreenText } from '@skelly/engine/content';
import { render } from 'lit-html';

const PAGES = ['settings', 'storage', 'feedback'] as const;
type Page = (typeof PAGES)[number];
type MenuText = ScreenText['menu'];

/** Dispatched on the overlay when a problem arrives that the first view shows, so no page covers it. */
export const MENU_PROBLEM_EVENT = 'menu-problem';

const isPage = (name: string | undefined): name is Page => PAGES.includes(name as Page);

export const mountMenuPages = (overlay: HTMLElement, text: MenuText): void => {
  const card = overlay.querySelector<HTMLElement>('.card')!;
  const views = [...overlay.querySelectorAll<HTMLElement>('[data-menu-view]')];
  const back = overlay.querySelector<HTMLElement>('[data-menu-back]')!;
  const heading = overlay.querySelector<HTMLElement>('#menu-page-title')!;
  const problem = overlay.querySelector<HTMLElement>('[data-menu-problem]')!;
  let page: Page | undefined;
  /** Where Back returns to: the control that opened the page and the first view's scroll. */
  let origin: { opener: HTMLElement; scroll: number } | undefined;
  const show = (next: Page | undefined): void => {
    page = next;
    if (next) {
      overlay.dataset.page = next;
    } else {
      delete overlay.dataset.page;
    }
    for (const view of views) {
      view.hidden = !view.dataset.menuView!.split(' ').includes(next ?? 'main');
    }
    render(next ? text[next] : '', heading);
  };
  const goBack = (): void => {
    show(undefined);
    card.scrollTop = origin?.scroll ?? 0;
    origin?.opener.focus({ preventScroll: true });
    origin = undefined;
  };
  for (const element of overlay.querySelectorAll<HTMLElement>('[data-menu-text]')) {
    render(text[element.dataset.menuText as keyof MenuText], element);
  }
  overlay.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : undefined;
    const opener = target?.closest<HTMLElement>('[data-menu-open]');
    if (opener && isPage(opener.dataset.menuOpen)) {
      origin = { opener, scroll: card.scrollTop };
      show(opener.dataset.menuOpen);
      card.scrollTop = 0;
      back.focus({ preventScroll: true });
    } else if (target?.closest('[data-menu-back]')) {
      goBack();
    }
  });
  overlay.addEventListener(MENU_PROBLEM_EVENT, () => {
    if (page) {
      show(undefined);
      origin = undefined;
      card.scrollTop = 0;
      // The link that opened the page can be out of sight, and Enter on it would cover the problem again.
      problem.focus({ preventScroll: true });
      // A long world list can stand above the problem, and focus alone does not scroll to what already holds it.
      problem.scrollIntoView({ block: 'nearest' });
    }
  });
  // A click beside the card starts or resumes play, which a page must not do; this runs ahead of both owners.
  document.addEventListener(
    'click',
    (event) => {
      if (page && event.target === overlay) {
        event.stopPropagation();
      }
    },
    true,
  );
  // Registered before the game's keyboard input, so Escape on a page goes back one page and no further.
  globalThis.addEventListener(
    'keydown',
    (event) => {
      if (event.code !== 'Escape' || !page || overlay.hidden) {
        return;
      }
      // An open choice list takes its own Escape first.
      if (event.target instanceof Element && event.target.matches('[role="combobox"][aria-expanded="true"]')) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) {
        goBack();
      }
    },
    true,
  );
  // Closing the menu forgets the page, so it reopens on the first view.
  new MutationObserver(() => {
    if (overlay.hidden && page) {
      show(undefined);
      origin = undefined;
    }
  }).observe(overlay, { attributes: true, attributeFilter: ['hidden'] });
  show(undefined);
};
