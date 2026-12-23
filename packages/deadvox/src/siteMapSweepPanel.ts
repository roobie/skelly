// The seed sweep's form in the World section and its summary drawer along the bottom of the map; see
// `docs/review-map.md`, "Summary across seeds".

import { coverLabel } from './siteMapCover.ts';
import { coverPercent } from './siteMapCoverShare.ts';
import { COMPASS_POINTS } from './siteMapInspect.ts';
import type { SiteMapSite } from './siteMapModel.ts';
import { type SweepKey, type SweepOutlier, type SweepSummary, siteRecord, sweepSummary } from './siteMapSweep.ts';
import type { SweepRequest } from './siteMapSweep.worker.ts';
import { runSweep, type SweepProgress, type SweepRun } from './siteMapSweepRun.ts';
import { parseSweep, type SiteMapState, type SweepRange } from './siteMapUrl.ts';

/** What the panel asks of the page. */
export interface SweepHost {
  /** Opens one seed of the shown site as a new history entry, keeping the sweep. */
  openSeed: (seed: number) => void;
  /** The map's link for a seed of the shown site. */
  seedHref: (seed: number) => string;
  /** Writes the range into the map's link, or takes it out. */
  rememberRange: (range: SweepRange | undefined) => void;
}

/** What the page shows, as the panel needs it. */
export interface SweepShown {
  state: SiteMapState;
  /** Whether the shown site is composed, the only kind a sweep summarises. */
  composed: boolean;
  /** The shown seed's built site, which a sweep over it reads instead of building the seed again. */
  site: SiteMapSite;
  /** Each value class's footprint colour, for the summary's swatches. */
  colours: ReadonlyMap<string, string>;
}

const OUTLIER_ORDER: readonly SweepOutlier['reason'][] = [
  'refused',
  'error',
  'disconnected',
  'crowded',
  'short',
  'near',
  'far',
  'gap',
  'relief',
  'road',
];

/**
 * A place ask's row shows a dash: it is placed on every built seed that asks for it, since one it misses refuses the
 * seed. A compound some seeds leave out says on how many, so a seed that left it out reads apart from a refused one.
 */
const placedText = ({ kind, asked, placed, absentSeeds }: SweepKey): string => {
  if (absentSeeds > 0 && kind === 'place') {
    return `absent ${absentSeeds}`;
  }
  return kind === 'place' || asked === 0 ? '–' : `${placed}/${asked}`;
};

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) => {
  const created = document.createElement(tag);
  if (text !== undefined) {
    created.textContent = text;
  }
  if (className !== undefined) {
    created.className = className;
  }
  return created;
};

const percent = (share: number) => `${Math.round(share * 100)}%`;

const requestOf = ({ site, start, mods, startMod, storeys, density }: SiteMapState): SweepRequest => ({
  site,
  start,
  mods,
  startMod,
  storeys,
  density,
});

/** The sweep's form and drawer, built into the page's elements; the page tells it what it shows. */
export const sweepPanel = (host: SweepHost) => {
  const form = document.querySelector<HTMLFormElement>('#sweep-form')!;
  const fromInput = document.querySelector<HTMLInputElement>('#sweep-from')!;
  const toInput = document.querySelector<HTMLInputElement>('#sweep-to')!;
  const stopButton = document.querySelector<HTMLButtonElement>('#sweep-stop')!;
  const clearButton = document.querySelector<HTMLButtonElement>('#sweep-clear')!;
  const progressLine = document.querySelector<HTMLElement>('#sweep-progress')!;
  const drawer = document.querySelector<HTMLElement>('#sweep-drawer')!;
  const heading = document.querySelector<HTMLElement>('#sweep-heading')!;
  const table = document.querySelector<HTMLTableElement>('#sweep-table')!;
  const coverTable = document.querySelector<HTMLTableElement>('#sweep-cover')!;
  const root = document.documentElement;

  let shown: SweepShown | undefined;
  let run: { key: string; range: SweepRange; sweep: SweepRun; progress: SweepProgress } | undefined;
  const expanded = new Set<string>();
  let frame = 0;

  const seedLink = (seed: number) => {
    const link = element('a', String(seed));
    link.href = host.seedHref(seed);
    link.dataset.seed = String(seed);
    if (seed === shown?.state.seed) {
      link.classList.add('shown');
    }
    link.addEventListener('click', (event) => {
      // A modified click opens the seed in a new tab, as a link does.
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      host.openSeed(seed);
    });
    return link;
  };

  const outlierLink = (outlier: SweepOutlier) => {
    const link = seedLink(outlier.seed);
    link.dataset.reason = outlier.reason;
    if (outlier.detail !== undefined) {
      link.title = outlier.detail;
    }
    return link;
  };

  const outlierCell = (key: SweepKey) => {
    const cell = element('td');
    if (key.outliers.length === 0) {
      cell.textContent = '0';
      return cell;
    }
    const toggle = element('button', `${key.outliers.length} ${expanded.has(key.label) ? '▾' : '▸'}`);
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(expanded.has(key.label)));
    toggle.addEventListener('click', () => {
      if (!expanded.delete(key.label)) {
        expanded.add(key.label);
      }
      render();
    });
    cell.append(toggle);
    return cell;
  };

  const outlierRow = (key: SweepKey) => {
    const row = element('tr', undefined, 'outliers');
    const cell = element('td');
    cell.colSpan = 7 + COMPASS_POINTS.length;
    for (const reason of OUTLIER_ORDER) {
      const own = key.outliers.filter((outlier) => outlier.reason === reason);
      if (own.length > 0) {
        const line = element('div');
        line.append(`${reason}: `);
        for (const [index, outlier] of own.entries()) {
          line.append(...(index > 0 ? [' '] : []), outlierLink(outlier));
        }
        cell.append(line);
      }
    }
    row.append(cell);
    return row;
  };

  const keyRow = (key: SweepKey) => {
    const row = element('tr');
    const name = element('th');
    const colour = key.pool === undefined ? undefined : shown?.colours.get(key.pool);
    if (colour !== undefined) {
      const swatch = element('span', undefined, 'swatch');
      swatch.style.background = colour;
      name.append(swatch);
    }
    name.append(key.label);
    const { distances, kind } = key;
    // The row of every destination holds no fill rows and refuses nothing of its own, so it shows a dash there.
    const failures = (text: string) => element('td', kind === 'every' ? '–' : text);
    row.append(
      name,
      element('td', placedText(key)),
      element(
        'td',
        distances
          ? `${Math.round(distances.p10)} · ${Math.round(distances.median)} · ${Math.round(distances.p90)}`
          : '–',
      ),
      ...key.sectors.map(({ coverage, meanPerSeed, medianDistance }) => {
        const cell = element('td', percent(coverage), coverage === 0 ? 'empty' : undefined);
        cell.title = `${meanPerSeed.toFixed(1)} per seed${medianDistance === undefined ? '' : ` · median ${Math.round(medianDistance)} m`}`;
        return cell;
      }),
      failures(key.crowdedCells === 0 ? '0' : `${key.crowdedCells} (${key.crowdedSeeds} seeds)`),
      failures(String(key.shortSeeds)),
      failures(String(key.refusedSeeds)),
      outlierCell(key),
    );
    return expanded.has(key.label) ? [row, outlierRow(key)] : [row];
  };

  const headerRow = () => {
    const row = element('tr');
    for (const text of [
      'Ask · class',
      'Placed',
      'Distance p10 · median · p90 m',
      ...COMPASS_POINTS,
      'Crowded',
      'Short',
      'Refused',
      'Outliers',
    ]) {
      row.append(element('th', text));
    }
    return row;
  };

  const showCover = (samples: SweepSummary['cover']) => {
    coverTable.replaceChildren();
    if (samples.length === 0) {
      return;
    }
    const profiles = new Set(samples.flatMap(({ counts }) => counts.map(({ profile }) => profile)));
    const header = element('tr');
    header.append(element('th', 'Seed'), ...Array.from(profiles, (profile) => element('th', coverLabel(profile))));
    coverTable.append(element('caption', 'Baseline cover · estimated share of layout area'), header);
    for (const { seed, total, counts } of samples) {
      const row = element('tr');
      const label = element('th');
      label.append(seedLink(seed));
      row.append(label);
      const byProfile = new Map(counts.map(({ profile, count }) => [profile, count]));
      for (const profile of profiles) {
        const count = byProfile.get(profile);
        const cell = element('td', count === undefined ? '—' : coverPercent(count, total));
        if (count !== undefined) {
          cell.title = `${count} of ${total} samples`;
        }
        row.append(cell);
      }
      coverTable.append(row);
    }
  };

  const headingText = (summary: SweepSummary, { state, total, message }: SweepProgress, range: SweepRange) => {
    const span = `Seeds ${range.from}..${range.to}`;
    const { built, refused, errored, disconnected, buildRealMs } = summary;
    const counts = `${built} built, ${refused.length} refused, ${errored.length} errored, ${disconnected.length} disconnected`;
    const timing = buildRealMs
      ? ` · build median ${Math.round(buildRealMs.median)} ms, slowest ${Math.round(buildRealMs.max)} ms`
      : '';
    const status = {
      running: `sweeping, ${summary.seeds} of ${total}`,
      done: `${total} swept`,
      stopped: `stopped at ${summary.seeds} of ${total}`,
      failed: `failed: ${message ?? ''}`,
    }[state];
    return `${span} · ${status} · ${counts}${timing}`;
  };

  function render() {
    frame = 0;
    if (!run) {
      drawer.hidden = true;
      table.replaceChildren();
      coverTable.replaceChildren();
      return;
    }
    const { progress, range } = run;
    const summary = sweepSummary(progress.records);
    drawer.hidden = false;
    heading.textContent = headingText(summary, progress, range);
    table.replaceChildren(headerRow(), ...summary.keys.flatMap(keyRow));
    showCover(summary.cover);
  }

  /** Re-sums the summary at most once a frame while records arrive. */
  const scheduleRender = () => {
    if (frame === 0) {
      frame = requestAnimationFrame(render);
    }
  };

  const showProgress = (progress: SweepProgress) => {
    const seeds = `${progress.records.length} of ${progress.total} seeds`;
    progressLine.textContent = progress.message ?? (progress.state === 'stopped' ? `Stopped at ${seeds}` : seeds);
    stopButton.disabled = progress.state !== 'running';
    if (progress.state === 'running') {
      scheduleRender();
    } else {
      // An ended sweep draws its table before saying so, so whatever reads `data-sweep` finds the final rows.
      cancelAnimationFrame(frame);
      render();
    }
    root.dataset.sweep = progress.state;
    root.dataset.sweepDone = String(progress.records.length);
    root.dataset.sweepTotal = String(progress.total);
  };

  const stop = () => run?.sweep.stop();

  const start = ({ state, site }: SweepShown, range: SweepRange) => {
    stop();
    const request = requestOf(state);
    const key = JSON.stringify(request);
    const started: NonNullable<typeof run> = {
      key,
      range,
      progress: { state: 'running', total: range.to - range.from + 1, records: [] },
      sweep: { stop: () => undefined },
    };
    run = started;
    fromInput.value = String(range.from);
    toInput.value = String(range.to);
    const shownInRange = state.seed >= range.from && state.seed <= range.to;
    started.sweep = runSweep(
      request,
      range,
      (progress) => {
        if (run === started) {
          started.progress = progress;
          showProgress(progress);
        }
      },
      shownInRange ? [siteRecord(state.seed, site)] : [],
    );
  };

  const clear = () => {
    stop();
    run = undefined;
    delete root.dataset.sweep;
    progressLine.textContent = '';
    stopButton.disabled = true;
    render();
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!shown?.composed) {
      return;
    }
    const range = parseSweep(`${fromInput.value}..${toInput.value}`);
    if ('refused' in range) {
      progressLine.textContent = range.refused;
      return;
    }
    host.rememberRange(range);
    start(shown, range);
  });
  stopButton.addEventListener('click', stop);
  clearButton.addEventListener('click', () => {
    clear();
    host.rememberRange(undefined);
  });

  return {
    /** Copied and modified-click links need the current view even when no more worker records will arrive. */
    refreshLinks: () => {
      for (const link of drawer.querySelectorAll<HTMLAnchorElement>('a[data-seed]')) {
        link.href = host.seedHref(Number(link.dataset.seed));
      }
    },
    /**
     * The page shows a new map. A sweep of another site or content selection stops; a link's range starts one for
     * the shown site unless that sweep already ran, so following an outlier keeps the summary as it is.
     */
    shown: (next: SweepShown) => {
      shown = next;
      for (const control of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
        control.disabled = !next.composed;
      }
      stopButton.disabled = run?.progress.state !== 'running';
      const { sweep } = next.state;
      if (!next.composed) {
        clear();
        progressLine.textContent = 'A sweep needs a composed site.';
        return;
      }
      if (sweep && 'refused' in sweep) {
        clear();
        progressLine.textContent = sweep.refused;
        return;
      }
      const key = JSON.stringify(requestOf(next.state));
      const same = run && sweep && run.key === key && run.range.from === sweep.from && run.range.to === sweep.to;
      if (sweep && !same) {
        start(next, sweep);
      } else if (!sweep && run) {
        clear();
      } else {
        // The seed shown changed, so its links' marks do too.
        scheduleRender();
      }
    },
  };
};
