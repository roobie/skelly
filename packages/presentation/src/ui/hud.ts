// The quickbar and handling progress shown while playing (`packages/deadvox/DESIGN.md`, "Inventory screen").

import type { ScreenText } from '@skelly/engine/content';
import type { Quickbar } from '@skelly/engine/inventory';
import { claimed, type Inventory, type Item, type Location } from '@skelly/engine/inventory';
import { countText, decimalText, fillText } from '@skelly/engine/text';
import { html, render, type TemplateResult } from 'lit-html';
import { activityProgress } from './activityProgress.ts';
import { fillHint, type HintText, type KeyLabels, keyCap } from './keyCap.ts';

type QuickbarText = ScreenText['quickbar'];
type HandlingText = ScreenText['handling'];

/** Where a quickbar item is on the person, and how long it takes to get it in hand. */
const whereText = (inv: Inventory, item: Item, at: Location | undefined, text: QuickbarText): string => {
  switch (at?.kind) {
    case 'hand':
      return at.side === 'right' ? text.inRightHand : text.inLeftHand;
    case 'worn':
      return text.worn;
    case 'pocket':
      return fillText(text.pocket, {
        container: inv.name(at.owner).toLowerCase(),
        secs: decimalText(inv.handlingTime(item, at, { kind: 'hand', side: 'right' })),
      });
    default:
      return '';
  }
};

interface QuickbarSlotViewModel {
  readonly key: string;
  readonly filled: boolean;
  readonly name: string;
  readonly where: string;
}

export interface QuickbarViewModel {
  readonly slots: readonly QuickbarSlotViewModel[];
}

export const quickbarViewModel = (bar: Quickbar, inv: Inventory, keys: KeyLabels): QuickbarViewModel => {
  const text = claimed(inv.registry.ui, 'interface')!.screenText.quickbar;
  return {
    slots: bar.slots.map((_, i) => {
      const item = bar.resolve(i, inv);
      if (!item) {
        return { key: keys.label(`quickbar.use.${i + 1}`), filled: false, name: text.empty, where: '' };
      }
      const at = inv.locate(item);
      return {
        key: keys.label(`quickbar.use.${i + 1}`),
        filled: true,
        name:
          item.count > 1
            ? fillText(text.count, { item: inv.name(item), count: countText(item.count) })
            : inv.name(item),
        where: whereText(inv, item, at, text),
      };
    }),
  };
};

const quickbarTemplate = (vm: QuickbarViewModel): TemplateResult => html`
  ${vm.slots.map(
    (slot) => html`
      <div class=${slot.filled ? 'qb-slot' : 'qb-slot qb-empty'}>
        <span class="qb-key">${slot.key}</span>
        <span class="qb-name">${slot.name}</span>
        <span class="qb-where">${slot.where}</span>
      </div>
    `,
  )}
`;

export const renderQuickbar = (root: HTMLElement, bar: Quickbar, inv: Inventory, keys: KeyLabels): void => {
  render(quickbarTemplate(quickbarViewModel(bar, inv, keys)), root);
};

/** Keep the looked-at debug hint above visible bottom HUD elements, or at the quickbar's own bottom offset. */
export const positionLookedAtReadout = (readout: HTMLElement): void => {
  const quickbar = document.getElementById('quickbar');
  if (!quickbar) {
    return;
  }
  const quickbarStyle = getComputedStyle(quickbar);
  const visibleTops = [quickbar, document.getElementById('handling'), document.getElementById('hotbar')]
    .filter((element): element is HTMLElement => element !== null)
    .flatMap((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return !element.hidden && style.display !== 'none' && style.visibility !== 'hidden' && rect.height > 0
        ? [rect.top]
        : [];
    });
  if (visibleTops.length > 0) {
    readout.style.bottom = `${window.innerHeight - Math.min(...visibleTops)}px`;
    return;
  }
  const quickbarBottom = Number.parseFloat(quickbarStyle.bottom);
  if (Number.isFinite(quickbarBottom)) {
    readout.style.bottom = `${quickbarBottom}px`;
  } else {
    readout.style.removeProperty('bottom');
  }
};

/** Changes when the inventory or a slot's item does; the redraw contract's key. */
export const quickbarKey = (bar: Quickbar, inv: Inventory, keys: { readonly revision: number }): string =>
  `${keys.revision}|${inv.version}|${inv.scaleHandlingTime(1)}|${bar.slots.map((uid) => uid ?? 0).join(',')}`;

export interface HandlingViewModel {
  readonly visible: boolean;
  readonly label: string;
  readonly simSecondsLabel: string;
  readonly percent: number;
  readonly next: string;
  readonly cancelLabel: HintText;
  readonly movementLabel: string;
  readonly minimumPercent?: number;
}

interface ThrowChargePresentation {
  readonly elapsedSimSeconds: number;
  readonly chargeSimSeconds: number;
  readonly minimumHoldSimSeconds: number;
}

/** A held cast's preparation; ready once its release would cast. */
interface CastChargePresentation {
  readonly spell: string;
  readonly progress: number;
  readonly ready: boolean;
}

export interface HandlingPresentationSource {
  readonly jobs: readonly { readonly label: string; readonly duration: number; readonly elapsed: number }[];
  /** The whole pour the head job is one step of, shown in the step's place. */
  readonly pour?: { readonly elapsedSimSeconds: number; readonly durationSimSeconds: number } | undefined;
  readonly longAction?: TimedActionPresentation;
  readonly throwCharge?: ThrowChargePresentation;
  readonly castCharge?: CastChargePresentation;
  readonly cancelLabel?: HintText;
  readonly movementLabel?: string;
}

export type TimedActionPresentation = {
  readonly label: string;
  readonly ownerUid?: number;
  readonly stopped: boolean;
} & (
  | {
      readonly kind: 'craft' | 'reading';
      readonly elapsedGameSeconds: number;
      readonly durationGameSeconds: number;
    }
  | {
      readonly kind: 'forceDoor' | 'treatment' | 'vehicleWork';
      readonly elapsedSimSeconds: number;
      readonly durationSimSeconds: number;
    }
  | {
      /** A cut has no duration of its own: its progress is the damage share the cell has taken. */
      readonly kind: 'cutCell';
      readonly share: number;
    }
);

export const timedActionHandlingPresentation = (
  action: TimedActionPresentation,
  text: HandlingText,
  keys: KeyLabels,
): HandlingPresentationSource => ({
  jobs: [],
  ...(action.stopped ? {} : { longAction: action }),
  cancelLabel: action.stopped ? '' : fillHint(text.pause, { key: keyCap(keys, 'handling.stop') }),
  movementLabel: '',
});

const progressLabel = (text: HandlingText, elapsed: number, total: number): string =>
  fillText(text.progress, { done: decimalText(elapsed), total: decimalText(total) });

/** Zero-time work (an authored instant part service) is whole the moment it exists. */
const progressPercent = (elapsed: number, total: number): number =>
  total > 0 ? Math.round((Math.max(0, Math.min(total, elapsed)) / total) * 100) : 100;

const longActionViewModel = (
  action: TimedActionPresentation,
  queue: HandlingPresentationSource,
  text: HandlingText,
): HandlingViewModel => {
  const shown = {
    visible: true,
    label: action.label,
    next: '',
    cancelLabel: queue.cancelLabel ?? '',
    movementLabel: queue.movementLabel ?? '',
  };
  if ('share' in action) {
    return { ...shown, simSecondsLabel: '', percent: progressPercent(action.share, 1) };
  }
  const elapsed = 'elapsedGameSeconds' in action ? action.elapsedGameSeconds : action.elapsedSimSeconds;
  const duration = 'durationGameSeconds' in action ? action.durationGameSeconds : action.durationSimSeconds;
  return {
    ...shown,
    simSecondsLabel: progressLabel(text, elapsed, duration),
    percent: progressPercent(elapsed, duration),
  };
};

/** The current move and the next one, while the inventory is closed. */
export const handlingViewModel = (queue: HandlingPresentationSource, text: HandlingText): HandlingViewModel => {
  const [job, next] = queue.jobs;
  if (queue.throwCharge) {
    const { elapsedSimSeconds, chargeSimSeconds, minimumHoldSimSeconds } = queue.throwCharge;
    const percent = (seconds: number) =>
      Math.round((Math.max(0, Math.min(chargeSimSeconds, seconds)) / chargeSimSeconds) * 100);
    return {
      visible: true,
      label: text.throwForce,
      simSecondsLabel: progressLabel(
        text,
        Math.max(0, Math.min(chargeSimSeconds, elapsedSimSeconds)),
        chargeSimSeconds,
      ),
      percent: percent(elapsedSimSeconds),
      minimumPercent: percent(minimumHoldSimSeconds),
      next: '',
      cancelLabel: '',
      movementLabel: '',
    };
  }
  if (queue.castCharge) {
    const { spell, progress, ready } = queue.castCharge;
    return {
      visible: true,
      label: fillText(ready ? text.castReady : text.castPreparing, { spell: spell.toLowerCase() }),
      simSecondsLabel: '',
      percent: Math.round(progress * 100),
      next: '',
      cancelLabel: '',
      movementLabel: '',
    };
  }
  if (queue.longAction) {
    return longActionViewModel(queue.longAction, queue, text);
  }
  if (!job) {
    return { visible: false, label: '', simSecondsLabel: '', percent: 0, next: '', cancelLabel: '', movementLabel: '' };
  }
  const [elapsedSimSeconds, durationSimSeconds] = queue.pour
    ? [queue.pour.elapsedSimSeconds, queue.pour.durationSimSeconds]
    : [job.elapsed, job.duration];
  return {
    visible: true,
    label: job.label,
    simSecondsLabel: progressLabel(text, elapsedSimSeconds, durationSimSeconds),
    percent: progressPercent(elapsedSimSeconds, durationSimSeconds),
    next: next ? fillText(text.next, { job: next.label }) : '',
    cancelLabel: queue.cancelLabel ?? '',
    movementLabel: queue.movementLabel ?? '',
  };
};

const handlingTemplate = (vm: HandlingViewModel, text: HandlingText): TemplateResult =>
  activityProgress({
    label: vm.label,
    percent: vm.percent,
    progressText: vm.simSecondsLabel,
    ...(vm.minimumPercent === undefined
      ? {}
      : {
          minimum: {
            percent: vm.minimumPercent,
            label: fillText(text.minimumRelease, { percent: countText(vm.minimumPercent) }),
          },
        }),
    detail: html`${vm.next ? html`<span>${vm.next}</span>` : ''}
      ${vm.cancelLabel ? html`<span>${vm.cancelLabel}</span>` : ''}
      ${vm.movementLabel ? html`<span>${vm.movementLabel}</span>` : ''}`,
  });

export const renderHandling = (root: HTMLElement, queue: HandlingPresentationSource, text: HandlingText): void => {
  const vm = handlingViewModel(queue, text);
  root.hidden = !vm.visible;
  if (!vm.visible) {
    return;
  }
  render(handlingTemplate(vm, text), root);
};
