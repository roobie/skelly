// Draws a stock report into a document of its own, with the tables and a download of the same object as JSON. Nothing
// here reads the map's page or its styles, so the document stands apart from the page that opened it.

import type { ReportBuilding, ReportLine, ReportPoint, ReportStock, StockReport } from './siteMapReport.ts';
import type { ActorPossibility } from './siteMapStock.ts';

const STYLE = `
  body { margin: 16px; color: #17201d; background: #f4f1e7; font: 13px/1.45 system-ui, sans-serif; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { margin: 22px 0 4px; font-size: 14px; }
  h3 { margin: 12px 0 3px; color: #586358; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
  table { border-collapse: collapse; }
  th, td { padding: 2px 10px 2px 0; text-align: left; vertical-align: top; border-bottom: 1px solid #d4d8ce; }
  td.number { text-align: right; }
  tr[data-outcome="rejected"] { color: #76613b; }
  tr[data-outcome="failed"], tr[data-outcome="error"], p.error { color: #8b1720; }
  tr[data-outcome^="diagnostic"] { color: #59665d; font-style: italic; }
  a.download { display: inline-block; margin: 8px 0; padding: 6px 9px; color: #29352e; background: #e4e7de; border: 1px solid #87948b; border-radius: 3px; text-decoration: none; }
`;

type Child = Node | string;

const element = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attributes: Record<string, string>,
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const made = doc.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    made.setAttribute(name, value);
  }
  made.append(...children);
  return made;
};

const table = (doc: Document, name: string, columns: readonly string[], rows: readonly HTMLTableRowElement[]) =>
  element(
    doc,
    'table',
    { 'data-table': name },
    element(
      doc,
      'thead',
      {},
      element(doc, 'tr', {}, ...columns.map((column) => element(doc, 'th', { scope: 'col' }, column))),
    ),
    element(doc, 'tbody', {}, ...rows),
  );

const row = (doc: Document, outcome: string, cells: Record<string, string | number>) =>
  element(
    doc,
    'tr',
    { 'data-outcome': outcome },
    ...Object.entries(cells).map(([field, value]) =>
      element(
        doc,
        'td',
        typeof value === 'number' ? { 'data-field': field, class: 'number' } : { 'data-field': field },
        String(value),
      ),
    ),
  );

/** A row whose first cell says its outcome, so the table reads without its colours. */
const outcomeRow = (doc: Document, outcome: string, cells: Record<string, string | number>) =>
  row(doc, outcome, { outcome, ...cells });

const lineRow = (doc: Document, outcome: string, place: Record<string, string>, line: ReportLine) =>
  outcomeRow(doc, outcome, {
    ...place,
    item: line.item,
    count: line.count,
    provenance: line.provenance,
    holder: line.holder ?? '',
  });

const noLine = { count: '', provenance: '', holder: '' };

const pointRows = (doc: Document, point: ReportPoint): HTMLTableRowElement[] => {
  const place = { channel: point.channel, piece: point.piece ?? 'pile', position: point.position.join(', ') };
  // An unpublished column's lines show how far furnishing got and are never stock.
  const diagnostic = (outcome: string) => (point.published ? outcome : `diagnostic ${outcome}`);
  const rows = [
    ...point.stocked.map((line) => lineRow(doc, diagnostic('stocked'), place, line)),
    ...point.rejected.map((line) => lineRow(doc, diagnostic('rejected'), place, line)),
    ...point.failed.map((line) => lineRow(doc, 'failed', place, line)),
  ];
  if (point.error !== null) {
    rows.push(outcomeRow(doc, 'error', { ...place, item: point.error, ...noLine }));
  }
  return rows.length === 0 ? [outcomeRow(doc, 'empty', { ...place, item: '', ...noLine })] : rows;
};

const totalRows = (doc: Document, { totals }: ReportStock) =>
  (['stocked', 'rejected', 'failed'] as const).flatMap((outcome) =>
    totals[outcome].map(({ type, fixed, rolled }) =>
      outcomeRow(doc, outcome, { item: type, units: fixed + rolled, fixed, rolled }),
    ),
  );

const actorRows = (doc: Document, { type, count, mix, deathDrop }: ActorPossibility) =>
  (mix?.outfits ?? [undefined]).map((outfit) =>
    row(doc, 'possible', {
      actor: type,
      count,
      mix: mix?.name ?? '',
      outfit: outfit ? `${outfit.outfit} ${outfit.percent}%` : '',
      wears: outfit?.wears.join(', ') ?? '',
      carries: outfit?.carries.join(', ') ?? '',
      deathDrop: deathDrop === null ? '' : `table ${deathDrop}`,
    }),
  );

const buildingSection = (doc: Document, building: ReportBuilding): HTMLElement => {
  const section = element(
    doc,
    'section',
    { 'data-building': String(building.index) },
    element(doc, 'h2', {}, [building.template, building.ask, building.valueClass].filter(Boolean).join(' · ')),
  );
  const { stock, actors } = building;
  if (stock?.error) {
    section.append(element(doc, 'p', { class: 'error' }, `Rolling this building's loot failed: ${stock.error}`));
  }
  if (stock && !stock.error) {
    section.append(
      element(doc, 'h3', {}, 'Totals by item'),
      table(doc, 'totals', ['Outcome', 'Item', 'Units', 'Fixed', 'Rolled'], totalRows(doc, stock)),
      element(doc, 'h3', {}, 'Loot points'),
      table(
        doc,
        'points',
        ['Outcome', 'Channel', 'Piece', 'Block', 'Item', 'Count', 'Provenance', 'Holder'],
        stock.points.flatMap((point) => pointRows(doc, point)),
      ),
    );
  }
  if (actors.length > 0) {
    section.append(
      element(doc, 'h3', {}, 'Actor loot, possible only'),
      table(
        doc,
        'actors',
        ['Actor', 'Count', 'Outfit mix', 'Outfit', 'Wears', 'Carries', 'Death drop'],
        actors.flatMap((actor) => actorRows(doc, actor)),
      ),
    );
  }
  return section;
};

/** A download of the report as JSON whose address the report's own window owns, so it outlives the opener. */
const downloadLink = (doc: Document, report: StockReport): HTMLAnchorElement => {
  const win = doc.defaultView!;
  const json = JSON.stringify(report, null, 2);
  return element(
    doc,
    'a',
    {
      class: 'download',
      href: win.URL.createObjectURL(new win.Blob([json], { type: 'application/json' })),
      download: `loot-report-${report.site}-${report.seed}.json`,
    },
    'Download JSON',
  );
};

/** Replaces the document's page with the report. */
export const renderReport = (doc: Document, report: StockReport): void => {
  const title = `Loot report · ${report.site} · seed ${report.seed}`;
  doc.head.replaceChildren(element(doc, 'title', {}, title), element(doc, 'style', {}, STYLE));
  doc.body.replaceChildren(
    element(doc, 'h1', {}, title),
    downloadLink(doc, report),
    ...(report.unavailable === null
      ? []
      : [element(doc, 'p', { class: 'error' }, `Stock unavailable: ${report.unavailable}`)]),
    ...report.buildings.map((building) => buildingSection(doc, building)),
  );
};
