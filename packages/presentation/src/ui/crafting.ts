// Lit view of completed projections. Commands and preferences arrive as explicit callbacks.
import type { ScreenText } from '@skelly/engine/content';
import type { ConditionBand } from '@skelly/engine/inventory';
import { countText, fillText, microlitresText, refusalText } from '@skelly/engine/text';
import { html, nothing, render, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { conditionMark } from './conditionMark.ts';
import type { CatalogueEntry, CataloguePage, CraftCatalogueState } from './craftCatalogue.ts';
import type { CraftRow } from './craftReadout.ts';
import { factDetail } from './factDetail.ts';
import { findField } from './findField.ts';
import { type FloorPlanActions, type FloorPlanView, floorPlanTemplate } from './floorPlan.ts';
import { fillHint } from './keyCap.ts';
import type { WorkSite } from './workSite.ts';

type CraftingText = ScreenText['crafting'];
export interface CraftPanelActions {
  start: (id: string) => void;
  prefer: (id: string, group: number, item: string) => void;
  source: (id: string, group: number, uid: number | undefined) => void;
  browse?: (change: Partial<CraftCatalogueState>) => void;
  openGroup?: (group: number) => void;
  closeGroup?: () => void;
  /** Turns the pinned world target's view by one step; it never selects another target. */
  turn?: (step: 1 | -1) => void;
  /** Shows a housing slot's section, from its list row or its socket on the model; only an explicit press selects. */
  selectSlot?: (slot: string) => void;
  /** Chooses the shown slot's service the commitment strip commits, such as which spare a fit puts in. */
  select?: (id: string) => void;
  /** Opens or shuts the group of sites without work. */
  toggleOthers?: () => void;
  /** Opens the ordinary details of the shown site's part. */
  details?: (itemUid: number) => void;
  /** Enters spot picking for a placement recipe: its review keeps its choices until picking returns. */
  pickSpot?: (id: string) => void;
  /** Marks out a space on the shown floor plan. */
  plan?: FloorPlanActions;
}
/** The pinned world piece: its review heading, and whether a model view sits beside the rows. */
export interface CraftWorldView {
  heading: string;
  depicted: boolean;
  /** Render-free furniture keeps observable turn controls; a cell has no pose to turn. */
  turnable: boolean;
}
/**
 * A parts review: the model's sites with work, the rest, the one shown, and its service the commitment strip commits,
 * which a site without work has none of.
 */
export interface CraftPartsView {
  /** The model's lines about itself, in order; none says nothing. */
  status: readonly string[];
  workable: readonly WorkSite[];
  others: readonly WorkSite[];
  othersOpen: boolean;
  slot: WorkSite;
  service: CraftRow | undefined;
  /** The floor plan of a service the player marks out. */
  plan?: FloorPlanView | undefined;
}
export interface CraftCatalogueView {
  state: CraftCatalogueState;
  results: CataloguePage<CatalogueEntry>;
  categories: CataloguePage<CatalogueEntry>;
  tags: CataloguePage<CatalogueEntry>;
  categoryName: string;
  activeTags: CatalogueEntry[];
}
const alternativeLabel = (
  alternative: CraftRow['components'][number]['alternatives'][number],
  text: CraftingText,
): string => {
  const liquid = alternative.kind === 'liquid';
  const amount = liquid ? microlitresText : countText;
  return fillText(liquid ? text.liquidFound : text.found, {
    item: alternative.name,
    found: amount(alternative.found),
    needed: amount(alternative.needed),
  });
};
const pageControls = (
  page: CataloguePage<CatalogueEntry>,
  text: CraftingText,
  change: (page: number) => void,
) => html`<nav class="craft-pages">
  <button type="button" ?disabled=${!page.previous} @click=${() => change(page.page - 1)}>${text.previousPage}</button>
  <span>${fillText(text.pagePosition, { first: countText(page.first), last: countText(page.last), total: countText(page.total) })}</span>
  <button type="button" ?disabled=${!page.next} @click=${() => change(page.page + 1)}>${text.nextPage}</button>
</nav>`;
const catalogueTemplate = (view: CraftCatalogueView, actions: CraftPanelActions, text: CraftingText) => {
  const { state } = view;
  const browse = (change: Partial<CraftCatalogueState>) => actions.browse!(change);
  return html`<aside class="craft-facets" ?hidden=${state.allKnown}>
    <h3>${text.categories}</h3>
    <button type="button" @click=${() => browse({ category: '', page: 0 })}>${text.all}</button>
    <div class="craft-active-category">${view.categoryName}</div>
    <input type="search" aria-label=${text.categoryFind} placeholder=${text.categoryFind} .value=${live(state.categoryQuery)}
      @input=${(event: Event) => browse({ categoryQuery: (event.target as HTMLInputElement).value, categoryPage: 0 })}>
    <div class="craft-category-options">${repeat(
      view.categories.entries,
      (entry) => entry.id,
      (entry) =>
        html`<button type="button" aria-pressed=${state.category === entry.id} @click=${() => browse({ category: entry.id, page: 0 })}>${entry.name}</button>`,
    )}</div>
    ${view.categories.total ? nothing : html`<p>${text.noMatches}</p>`}
    ${pageControls(view.categories, text, (categoryPage) => browse({ categoryPage }))}
    <h3>${text.tags}</h3>
    <div class="craft-active-tags">${view.activeTags.map((tag) => html`<button type="button" aria-label=${fillText(text.removeTag, { tag: tag.name })} @click=${() => browse({ tags: state.tags.filter((id) => id !== tag.id), page: 0 })}>${tag.name} ×</button>`)}</div>
    <input type="search" aria-label=${text.tagFind} placeholder=${text.tagFind} .value=${live(state.tagQuery)}
      @input=${(event: Event) => browse({ tagQuery: (event.target as HTMLInputElement).value, tagPage: 0 })}>
    <div class="craft-tag-options">${repeat(
      view.tags.entries,
      (entry) => entry.id,
      (entry) =>
        html`<button type="button" aria-pressed=${state.tags.includes(entry.id)} @click=${() => browse({ tags: state.tags.includes(entry.id) ? state.tags.filter((id) => id !== entry.id) : [...state.tags, entry.id], page: 0 })}>${entry.name}</button>`,
    )}</div>
    ${view.tags.total ? nothing : html`<p>${text.noMatches}</p>`}
    ${pageControls(view.tags, text, (tagPage) => browse({ tagPage }))}
  </aside><section class="craft-catalogue">
    <label>${text.find}${findField({
      query: state.query,
      change: (query) => browse({ query, page: 0 }),
      label: text.find,
      className: 'craft-query',
    })}</label>
    <button type="button" @click=${() => browse({ query: '', page: 0 })}>${text.clearFind}</button>
    <label><input type="checkbox" .checked=${state.makeable} ?disabled=${state.allKnown} @change=${(event: Event) => browse({ makeable: (event.target as HTMLInputElement).checked, page: 0 })}>${text.makeable}</label>
    <label><input class="craft-all-known" type="checkbox" .checked=${state.allKnown} @change=${(event: Event) => browse({ allKnown: (event.target as HTMLInputElement).checked, page: 0 })}>${text.allKnown}</label>
    <div class="craft-results">${repeat(
      view.results.entries,
      (entry) => entry.id,
      (entry) =>
        html`<button type="button" data-craft-result=${entry.id} aria-pressed=${state.selected === entry.id} @click=${() => browse({ selected: entry.id })}>${entry.name}</button>`,
    )}</div>
    ${view.results.total ? nothing : html`<p class="craft-empty">${text.noMatches}</p>`}
    ${pageControls(view.results, text, (page) => browse({ page }))}
  </section>`;
};
/** A site's number, its place in the list, so its pick on the model and its list row read alike. */
const siteNumber = (index: number) => countText(index + 1);
/**
 * Each anchored workable slot's numbered pick over the model; the panel owner places them where the drawn view puts
 * them.
 */
const socketPicks = (parts: CraftPartsView, actions: CraftPanelActions) =>
  repeat(
    parts.workable.flatMap((slot, index) => (slot.anchor ? [{ slot, number: siteNumber(index) }] : [])),
    ({ slot }) => slot.id,
    ({ slot, number }) =>
      html`<button type="button" class="craft-socket" data-craft-socket=${slot.id} aria-label=${slot.name} aria-pressed=${slot.id === parts.slot.id}
        @click=${() => actions.selectSlot?.(slot.id)}>${number}</button>`,
  );
const targetTemplate = (
  world: CraftWorldView,
  actions: CraftPanelActions,
  text: CraftingText,
  parts?: CraftPartsView,
) =>
  world.turnable
    ? html`<figure class="craft-target">
    ${world.depicted ? html`<div class="craft-target-stage"><canvas class="craft-target-canvas" aria-hidden="true"></canvas>${parts ? socketPicks(parts, actions) : nothing}</div>` : nothing}
    <div class="craft-target-turn">
      <button type="button" data-craft-turn="-1" @click=${() => actions.turn?.(-1)}>${text.turnLeft}</button>
      <button type="button" data-craft-turn="1" @click=${() => actions.turn?.(1)}>${text.turnRight}</button>
    </div>
  </figure>`
    : nothing;
/** The Start button's verb for this review's kind; content owns each label. */
const startVerb = (text: CraftingText, kind: CraftRow['kind']) => {
  switch (kind) {
    case 'craft':
      return text.craft;
    case 'repair':
      return text.repair;
    case 'take_apart':
      return text.takeApart;
    case 'remove_part':
      return text.removePart;
    case 'fit_part':
      return text.fitPart;
    case 'continue':
      return text.continueWork;
    default:
      throw new Error('Unknown review kind');
  }
};
const commitLabel = (row: CraftRow, text: CraftingText) => {
  if (row.commit !== undefined) {
    return row.commit;
  }
  return row.placement && !row.placement.pinned && row.placement.order === 'spot-first'
    ? fillText(text.pickSpot, { item: row.itemName.toLowerCase() })
    : fillText(startVerb(text, row.kind), { item: row.itemName.toLowerCase() });
};
// A part shows its condition as the band's blip alone (`packages/deadvox/INTERFACE.md`, "Condition").
const partLine = (text: CraftingText, item: string | TemplateResult, condition: ConditionBand | undefined) =>
  condition ? fillHint(text.slotPart, { condition: conditionMark(condition), item }) : item;
/**
 * The model's sites by name, each with its part or its emptiness; the pressed one is shown. Those with work are
 * numbered; the rest follow in one group of their own.
 */
const slotList = (parts: CraftPartsView, actions: CraftPanelActions, text: CraftingText) => {
  const list = (slots: readonly WorkSite[], label: string, numbered: boolean) =>
    html`<ol class="craft-slots" aria-label=${label}>${repeat(
      slots,
      (slot) => slot.id,
      (slot, index) =>
        html`<li><button type="button" data-craft-slot=${slot.id} aria-pressed=${slot.id === parts.slot.id} @click=${() => actions.selectSlot?.(slot.id)}>
        <span class="craft-slot-number">${numbered ? siteNumber(index) : nothing}</span><span class="craft-slot-name">${slot.name}</span>
        <span class="craft-slot-part">${slot.part ? partLine(text, slot.part.name, slot.part.condition) : text.emptySlot}</span>${slot.fault ? html`<span class="craft-gap craft-slot-fault" role="img" aria-label=${slot.fault.label}>${text.slotFault}</span>` : nothing}
        ${slot.holds === undefined ? nothing : html`<span class="craft-slot-holds">${slot.holds}</span>`}
      </button></li>`,
    )}</ol>`;
  // The click only asks: the panel holds whether the group is open, so a redraw keeps the player's choice.
  const toggle = (event: Event) => {
    event.preventDefault();
    actions.toggleOthers?.();
  };
  return html`${parts.workable.length > 0 ? list(parts.workable, text.slots, true) : nothing}${
    // A car has dozens of parts without work, so their list is made only while the group is open.
    parts.others.length > 0
      ? html`<details class="craft-others" ?open=${parts.othersOpen}><summary @click=${toggle}>${text.otherParts}</summary>${parts.othersOpen ? list(parts.others, text.otherParts, false) : nothing}</details>`
      : nothing
  }`;
};
const serviceLine = (row: CraftRow, text: CraftingText, item: string | TemplateResult = row.itemName) =>
  html`${partLine(text, item, row.part?.condition)}${row.holds === undefined ? nothing : html` <span class="craft-holds">${row.holds}</span>`}${row.where === undefined ? nothing : html` <span class="craft-where">${row.where}</span>`}${row.reason === undefined ? nothing : html`<small>${refusalText(row.reason)}</small>`}`;
/** The rows a review reads but never chooses: condition, progress, held inputs and yield. */
const readOnlyRows = (row: CraftRow, text: CraftingText) =>
  html`${row.condition === undefined ? nothing : html`<div class="craft-condition">${fillHint(text.repairCondition, { now: conditionMark(row.condition.now), after: conditionMark(row.condition.after) })}</div>`}
    ${row.progress === undefined ? nothing : html`<div class="craft-progress">${fillText(text.workDone, row.progress)}</div>`}
    ${(row.held ?? []).map((input) => html`<div class="craft-held">${fillText(text.savedInput, { item: input.name, count: countText(input.count) })}</div>`)}
    ${(row.yields ?? []).map((output) => html`<div class="craft-yield">${fillText(text.yieldRow, { item: output.name, count: countText(output.count) })}</div>`)}`;
/**
 * The shown slot's services and what the chosen one needs. Only a slot offering more than one gets a selector; a
 * refused service keeps its reason. A lone remove's line names the part it takes out.
 */
const slotServices = (
  { slot }: CraftPartsView,
  service: CraftRow,
  {
    actions,
    text,
    part,
  }: { actions: CraftPanelActions; text: CraftingText; part?: TemplateResult | string | undefined },
) =>
  html`${
    slot.services.length > 1
      ? html`<div class="craft-services">${repeat(
          slot.services,
          ({ row }) => row.id,
          ({ row }) =>
            html`<button type="button" class=${row.reason === undefined ? '' : 'craft-gap'} data-craft-service=${row.id} aria-pressed=${row.id === service.id} @click=${() => actions.select?.(row.id)}>${serviceLine(row, text)}</button>`,
        )}</div>`
      : html`<div class=${service.reason === undefined ? '' : 'craft-gap'} data-craft-service=${service.id}>${serviceLine(service, text, part)}</div>`
  }
    ${readOnlyRows(service, text)}
    ${toolRows(service, text)}`;
/**
 * The shown slot: its fault, its part, and its services, a filled slot's part to remove or an empty slot's spares to
 * fit. A lone remove's line names the part itself; otherwise a part with details, or with no work, has its own line.
 */
const slotSection = (parts: CraftPartsView, actions: CraftPanelActions, text: CraftingText) => {
  const { slot, service } = parts;
  const uid = slot.part?.itemUid;
  const partName = (name: string) =>
    uid === undefined
      ? name
      : html`<button type="button" class="craft-part-details" data-craft-details=${slot.id} @click=${() => actions.details?.(uid)}>${name}</button>`;
  const removal = slot.services.length === 1 && slot.services[0]!.row.kind === 'remove_part';
  const ownLine = slot.part && !removal && (uid !== undefined || !service);
  return html`<section class="craft-slot" data-craft-slot-section=${slot.id}><h3>${slot.name}</h3>
    ${slot.fault ? html`<div class="craft-gap">${slot.fault.detail ? factDetail(slot.fault.label, slot.fault.detail) : slot.fault.label}</div>` : nothing}
    ${ownLine ? html`<div>${partLine(text, partName(slot.part!.name), slot.part!.condition)}</div>` : nothing}
    ${slot.part || service ? nothing : html`<div>${text.emptySlot}</div>`}
    ${slot.blocked === undefined ? nothing : html`<div class="craft-gap">${slot.blocked}</div>`}
    ${service ? slotServices(parts, service, { actions, text, part: removal ? partName(service.itemName) : undefined }) : nothing}
  </section>`;
};
/** A placement recipe's destination row: the pinned spot's name, and the control that reopens picking. */
const spotRow = (row: CraftRow, actions: CraftPanelActions, text: CraftingText) => {
  const placement = row.placement!;
  return html`<div class="craft-spot">
    ${
      placement.spot === undefined
        ? nothing
        : html`<span class="craft-spot-name">${fillText(text.spot, { spot: placement.spot })}</span>`
    }
    <button type="button" class="craft-pick-spot" @click=${() => actions.pickSpot?.(row.id)}>${placement.pinned ? text.changeSpot : text.chooseSpot}</button>
  </div>`;
};
/** The tools, skills and station a review needs, each gap marked. */
const toolRows = (row: CraftRow, text: CraftingText) =>
  html`${row.qualities.map((q) => html`<div class=${q.best < q.required ? 'craft-gap' : ''}>${fillText(text.quality, { quality: q.name, best: countText(q.best), required: countText(q.required) })}</div>`)}
    ${row.skills.map((s) => html`<div class=${s.available < s.required ? 'craft-gap' : ''}>${fillText(text.skill, { skill: s.name, level: countText(s.available), required: countText(s.required) })}</div>`)}
    ${stationRow(row.workstation, text)}`;
const stationRow = (station: CraftRow['workstation'], text: CraftingText) => {
  if (!station) {
    return nothing;
  }
  const line =
    station.watts === undefined
      ? fillText(text.station, { station: station.name })
      : fillText(text.poweredStation, { station: station.name, watts: countText(station.watts) });
  return html`<div>${line}</div>`;
};
/** The persistent strip: what Start commits, on which slot for a parts review, its length, and why it cannot start. */
const commitment = (row: CraftRow, actions: CraftPanelActions, text: CraftingText, slot?: string) =>
  html`<footer class="craft-commitment">${slot === undefined ? nothing : html`<div class="craft-strip-slot">${slot}</div>`}${row.length === undefined ? nothing : html`<div class="craft-time">${fillText(row.progress ? text.remaining : text.length, { span: row.length })}</div>`}
      <button class="craft-start" type="button" aria-disabled=${row.reason === undefined ? 'false' : 'true'} aria-describedby=${row.reason === undefined ? nothing : `craft-reason-${row.id}`}
        @click=${() => {
          if (row.reason === undefined) {
            actions.start(row.id);
          }
        }}>${commitLabel(row, text)}</button>
      ${row.reason === undefined ? nothing : html`<p id=${`craft-reason-${row.id}`} class="craft-gap craft-reason">${refusalText(row.reason)}</p>${typeof row.reason === 'string' || row.reason.detail === undefined ? nothing : html`<p class="craft-reason-detail">${row.reason.detail}</p>`}`}
    </footer>`;
const partsReviewTemplate = (
  parts: CraftPartsView,
  actions: CraftPanelActions,
  { text, world }: { text: CraftingText; world: CraftWorldView },
) =>
  html`<article class="craft-recipe" data-recipe=${parts.service?.id ?? nothing}>
    <div class="craft-review-scroll">
      <div class="craft-parts-pane"><div class="craft-parts-view">${targetTemplate(world, actions, text, parts)}${
        parts.plan ? floorPlanTemplate(parts.plan, actions.plan!) : nothing
      }</div><div class="craft-requirements">
        ${parts.status.map((line) => html`<div class="craft-gap craft-status">${line}</div>`)}
        ${slotList(parts, actions, text)}
        ${slotSection(parts, actions, text)}
      </div></div>
    </div>
    ${parts.service ? commitment(parts.service, actions, text, parts.slot.name) : nothing}
  </article>`;
const reviewTemplate = (
  row: CraftRow,
  actions: CraftPanelActions,
  {
    text,
    world,
    openGroup,
  }: {
    text: CraftingText;
    world?: CraftWorldView | undefined;
    openGroup?: number | undefined;
  },
) => {
  const groupNumber = openGroup;
  const open = row.components.find((group) => group.group === groupNumber);
  return html`<article class="craft-recipe" data-recipe=${row.id}>
    ${world ? nothing : html`<h3>${row.name}</h3>`}
    <div class="craft-review-scroll">
      <div class=${world ? 'craft-rows-pane craft-rows-world' : 'craft-rows-pane'}>${world ? targetTemplate(world, actions, text) : nothing}<div class="craft-requirements">
        ${readOnlyRows(row, text)}
        ${row.placement ? spotRow(row, actions, text) : nothing}
        ${row.components.map((group) => {
          const chosen = group.alternatives.find((a) => a.id === group.selected);
          const active =
            chosen ??
            group.alternatives.find((a) => a.id === group.preferred) ??
            (group.alternatives.length === 1 ? group.alternatives[0] : undefined);
          const label = chosen ? alternativeLabel(chosen, text) : text.noPlan;
          const gap = active
            ? active.found < active.needed
            : group.alternatives.every((alternative) => alternative.found < alternative.needed);
          return html`<div class="craft-components">
            ${
              group.alternatives.length > 1
                ? html`<button type="button" class=${gap ? 'craft-gap' : ''} data-craft-group=${group.group} aria-expanded=${group.group === groupNumber} @click=${() => actions.openGroup?.(group.group)}>${label}<small>${fillText(text.alternatives, { count: countText(group.alternatives.length - 1) })}</small></button>`
                : html`<div class=${gap ? 'craft-gap' : ''}>${alternativeLabel(group.alternatives[0]!, text)}</div>`
            }
          </div>`;
        })}
        ${toolRows(row, text)}
      </div><aside class="craft-alternatives">
        ${
          open
            ? html`<button type="button" class="craft-close-alternatives" @click=${actions.closeGroup}>${text.closeAlternatives}</button>
          <button type="button" aria-pressed=${open.preferred === ''} @click=${() => actions.prefer(row.id, open.group, '')}>${text.cheapestAvailable}</button>
          ${open.alternatives.map((alternative) => html`<button type="button" aria-pressed=${open.preferred === alternative.id} @click=${() => actions.prefer(row.id, open.group, alternative.id)}>${alternativeLabel(alternative, text)}</button>`)}`
            : nothing
        }
      </aside></div>
      ${row.components
        .filter((group) => group.alternatives.some((a) => a.kind === 'liquid'))
        .map(
          (
            group,
          ) => html`<details class="craft-sources"><summary>${text.sources} · ${countText(group.group + 1)}</summary>
        ${group.draws.map((draw) => html`<div class="craft-liquid-draw">${draw}</div>`)}
        <label><input type="checkbox" .checked=${group.automatic} @change=${() => actions.source(row.id, group.group, undefined)}>${text.defaultSources}</label>
        ${group.vessels.map((vessel) => html`<label><input type="checkbox" .checked=${vessel.selected} @change=${() => actions.source(row.id, group.group, vessel.uid)}>${vessel.label}</label>`)}
      </details>`,
        )}
    </div>
    ${commitment(row, actions, text)}
  </article>`;
};
const layoutClass = (catalogue: CraftCatalogueView | undefined): string => {
  if (!catalogue) {
    return 'craft-layout craft-world';
  }
  return catalogue.state.allKnown ? 'craft-layout craft-unfaceted' : 'craft-layout';
};
export const renderCrafting = (
  root: HTMLElement,
  rows: readonly CraftRow[],
  actions: CraftPanelActions,
  {
    text,
    world,
    catalogue,
    parts,
    openGroup,
  }: {
    text: CraftingText;
    world?: CraftWorldView;
    catalogue?: CraftCatalogueView;
    /** Reviews a pinned housing by its slots instead of the rows. */
    parts?: CraftPartsView;
    openGroup?: number;
  },
): void => {
  render(
    html`<header><h2>${world === undefined ? factDetail(text.heading, text.headingFact) : world.heading}</h2></header>
    <div class=${layoutClass(catalogue)}>
      ${catalogue ? catalogueTemplate(catalogue, actions, text) : nothing}
      <section class="craft-review">${
        parts && world
          ? partsReviewTemplate(parts, actions, { text, world })
          : repeat(
              rows,
              (row) => row.id,
              (row) => reviewTemplate(row, actions, { text, world, openGroup }),
            )
      }</section>
    </div>`,
    root,
  );
};
