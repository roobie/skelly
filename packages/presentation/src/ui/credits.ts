// The credits page, drawn from the asset manifest (core/assets.ts). Every source is listed, CC0 too, with its
// title, author, where it came from, its licence and what we changed.

import { type AssetSource, LICENCES, type Manifest, type ScreenText } from '@skelly/engine/content';
import { fillText } from '@skelly/engine/text';
import { html, render, type TemplateResult } from 'lit-html';
import { fillHint } from './keyCap.ts';

interface CreditsLink {
  readonly url: string;
  readonly host: string;
}

interface CreditsEntryViewModel {
  readonly title: string;
  /** Every distinct page the source came from; it may hold several works, and packs crediting it may each link their own. */
  readonly links: readonly CreditsLink[];
  readonly author: string | null;
  readonly licenceName: string;
  readonly licenceUrl: string | null;
  readonly changes: string | null;
}

const entryViewModel = (source: AssetSource): CreditsEntryViewModel => {
  const licence = LICENCES[source.licence];
  return {
    title: source.title,
    links: [source.url, ...(source.alsoFrom ?? [])]
      .filter((url) => url !== null)
      .map((url) => ({ url, host: new URL(url).hostname })),
    author: source.author,
    licenceName: licence.name,
    licenceUrl: licence.url,
    changes: source.changes,
  };
};

export interface CreditsViewModel {
  readonly entries: readonly CreditsEntryViewModel[];
}

export const creditsViewModel = (manifest: Manifest): CreditsViewModel => {
  // Keyed by all an entry shows but its links, so entries that differ only there are one (`packages/deadvox/DESIGN.md`, "Assets and credits").
  const merged = new Map<string, CreditsEntryViewModel>();
  for (const entry of manifest.sources.map(entryViewModel)) {
    const { links, ...shown } = entry;
    const key = JSON.stringify(shown);
    const seen = merged.get(key);
    merged.set(
      key,
      seen
        ? {
            ...seen,
            links: [...seen.links, ...links.filter(({ url }) => !seen.links.some((link) => link.url === url))],
          }
        : entry,
    );
  }
  return { entries: [...merged.values()] };
};

type CreditsText = ScreenText['credits'];

const externalLink = (url: string, label: string): TemplateResult =>
  html`<a href=${url} target="_blank" rel="noopener">${label}</a>`;

const entryTemplate = ({ links, ...entry }: CreditsEntryViewModel, text: CreditsText): TemplateResult => html`
  <li>
    ${
      links.length === 1 ? externalLink(links[0]!.url, entry.title) : html`<strong>${entry.title}</strong>`
    }${entry.author === null ? '' : ` ${fillText(text.byAuthor, { author: entry.author })}`}${links.length === 1 ? `, ${fillText(text.fromHost, { host: links[0]!.host })}` : ''}
    ${links.length > 1 ? links.map(({ url }) => html`<br />${externalLink(url, url.slice('https://'.length))}`) : ''}
    <br />
    ${fillHint(text.licence, {
      licence:
        entry.licenceUrl === null
          ? entry.licenceName
          : html`<a href=${entry.licenceUrl} target="_blank" rel="noopener">${entry.licenceName}</a>`,
    })}${entry.changes === null ? '' : html`<br />${fillText(text.changes, { changes: entry.changes })}`}
  </li>
`;

const creditsTemplate = (vm: CreditsViewModel, text: CreditsText): TemplateResult => html`
  <p><a class="button-link" href="../">${text.back}</a></p>
  <h1>${text.heading}</h1>
  ${vm.entries.length === 0 ? html`<p>${text.none}</p>` : html`<ul class="credits">${vm.entries.map((entry) => entryTemplate(entry, text))}</ul>`}
`;

/** Draws the credits page, which the launcher links. */
export const mountCreditsPage = (root: HTMLElement, manifest: Manifest, text: CreditsText): void => {
  render(creditsTemplate(creditsViewModel(manifest), text), root);
};
