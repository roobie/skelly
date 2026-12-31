import { html, type TemplateResult } from 'lit-html';
import { listenForFactDetailPlacement } from './factDetailPlacement.ts';

/** A button that carries its own fact: shown on its hover or focus, and read as its description. */
export const factDetailButton = (label: string, fact: string, factId: string, press: () => void): TemplateResult => {
  listenForFactDetailPlacement();
  return html`
  <button type="button" class="inv-option fact-detail" aria-label=${label} aria-describedby=${factId} @click=${press}>${label}<span id=${factId} class="fact-detail-copy" role="tooltip">${fact}</span></button>
`;
};

export const factDetail = (label: string, fact: string): TemplateResult => {
  listenForFactDetailPlacement();
  return html`
  <span class="fact-detail" tabindex="0">${label}<span class="fact-detail-copy" role="tooltip">${fact}</span></span>
`;
};
