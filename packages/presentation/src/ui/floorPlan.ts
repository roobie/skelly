// The plan of a load floor on which a cargo space is marked out, for pointer and keys. It works in the plan's own
// columns and rows, nose up, and asks its source what a rectangle of them comes to.
import { countText, fillText } from '@skelly/engine/text';
import type { CargoPlacement } from '@skelly/engine/vehicles';
import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import type { SiteService } from './workSite.ts';

export interface PlanCell {
  readonly column: number;
  readonly row: number;
}

export interface PlanSquare extends PlanCell {
  readonly free: boolean;
  /** What takes a cell that is not free, and whether that is another cargo space rather than the vehicle's own. */
  readonly part: { readonly name: string; readonly cargo: boolean } | undefined;
}

/** A rectangle of the plan as it would be built. */
export interface PlanOutline {
  readonly topLeft: PlanCell;
  readonly bottomRight: PlanCell;
  /** Its size in cells; no height where nothing can stand there. */
  readonly across: number;
  readonly along: number;
  readonly height: number;
  /** The names of what stopped it. */
  readonly stopped: readonly string[];
  readonly placement: CargoPlacement | undefined;
}

export interface FloorPlanText {
  readonly planLabel: string;
  readonly planFront: string;
  readonly planCell: string;
  readonly planSize: string;
  readonly planNoArea: string;
  readonly planStopped: string;
}

/** One floor as one item can be marked out on it; the vehicle's producer makes it. */
export interface FloorPlanSource {
  readonly text: FloorPlanText;
  /** The floor and the item: a rectangle drawn belongs to it alone. */
  readonly key: string;
  readonly columns: number;
  readonly rows: number;
  readonly squares: readonly PlanSquare[];
  /** A loaded space's outline has a size of its own, so it is moved, never stretched. */
  readonly fixed: boolean;
  /** Where the outline stands before the player draws one. */
  readonly initial: PlanCell | undefined;
  /** What the cells `anchor` and `to` mark out; a fixed outline stands about `anchor`. */
  readonly outline: (anchor: PlanCell, to: PlanCell) => PlanOutline | undefined;
  /** The service of the space at `placement`, as the command would judge it now. */
  readonly judge: (placement: CargoPlacement) => SiteService;
}

/** A plan as drawn: its squares, the rectangle on them and the cell the keys are at. */
export interface FloorPlanView {
  readonly source: FloorPlanSource;
  readonly outline: PlanOutline | undefined;
  /** Whether the rectangle's corners are both set, so that Start can take it. */
  readonly drawn: boolean;
  readonly cursor: PlanCell;
}

interface Draft {
  anchor: PlanCell;
  to: PlanCell;
  drawn: boolean;
}

const same = (a: PlanCell, b: PlanCell): boolean => a.column === b.column && a.row === b.row;
const squareAt = ({ squares }: FloorPlanSource, cell: PlanCell) => squares.find((square) => same(square, cell));

/** The rectangle being drawn and the cell the keys are at, on one plan at a time. */
export const floorPlanDraft = () => {
  let key = '';
  let draft: Draft | undefined;
  let cursor: PlanCell | undefined;
  const follow = (source: FloorPlanSource): void => {
    if (key !== source.key) {
      ({ key } = source);
      draft = source.initial && { anchor: source.initial, to: source.initial, drawn: true };
      cursor = source.initial;
    }
  };
  /** A rectangle starts only where a space could stand; a fixed outline may be tried anywhere on the floor. */
  const startAt = (source: FloorPlanSource, cell: PlanCell, drawn: boolean): boolean => {
    const starts = source.fixed || squareAt(source, cell)?.free === true;
    if (starts) {
      draft = { anchor: cell, to: cell, drawn };
    }
    return starts;
  };
  const stretch = (source: FloorPlanSource, cell: PlanCell): void => {
    if (draft && !draft.drawn) {
      draft = source.fixed ? { anchor: cell, to: cell, drawn: false } : { ...draft, to: cell };
    }
  };
  return {
    reset: (): void => {
      key = '';
    },
    view: (source: FloorPlanSource): FloorPlanView => {
      follow(source);
      return {
        source,
        outline: draft && source.outline(draft.anchor, draft.to),
        drawn: draft?.drawn === true,
        cursor: cursor ?? source.squares.find(({ free }) => free) ?? source.squares[0]!,
      };
    },
    press: (source: FloorPlanSource, cell: PlanCell): boolean => {
      follow(source);
      cursor = cell;
      return startAt(source, cell, false);
    },
    drag: (source: FloorPlanSource, cell: PlanCell): void => {
      cursor = cell;
      stretch(source, cell);
    },
    release: (): void => {
      if (draft) {
        draft = { ...draft, drawn: true };
      }
    },
    /** The bound activation: sets the first corner, then the second; a fixed outline is set where it is. */
    activate: (source: FloorPlanSource, cell: PlanCell): void => {
      follow(source);
      cursor = cell;
      if (source.fixed) {
        startAt(source, cell, true);
      } else if (draft && !draft.drawn) {
        draft = { ...draft, to: cell, drawn: true };
      } else {
        startAt(source, cell, false);
      }
    },
    /** The keys moved a cell: an unfinished rectangle stretches to it, and a fixed outline moves with it. */
    move: (source: FloorPlanSource, cell: PlanCell): void => {
      follow(source);
      cursor = cell;
      if (source.fixed) {
        draft = { anchor: cell, to: cell, drawn: false };
      } else {
        stretch(source, cell);
      }
    },
  };
};

export type FloorPlanDraft = ReturnType<typeof floorPlanDraft>;

const STEPS: Readonly<Record<string, readonly [number, number]>> = {
  // biome-ignore-start lint/style/useNamingConvention: keys are `KeyboardEvent.code`s.
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  // biome-ignore-end lint/style/useNamingConvention: keys are `KeyboardEvent.code`s.
};

/** The next cell of the floor from `from` that way, over any hole; none past its edge. */
const beside = (source: FloorPlanSource, from: PlanCell, [across, down]: readonly [number, number]) => {
  let square: PlanSquare | undefined;
  for (let step = 1; !square && step < Math.max(source.columns, source.rows); step += 1) {
    square = squareAt(source, { column: from.column + step * across, row: from.row + step * down });
  }
  return square;
};

const cellName = ({ column, row }: PlanCell): string => `${column},${row}`;

const cellOf = (element: Element | null | undefined): PlanCell | undefined => {
  const name = element?.closest<HTMLElement>('[data-plan-cell]')?.dataset.planCell;
  if (name === undefined) {
    return undefined;
  }
  const [column, row] = name.split(',').map(Number) as [number, number];
  return { column, row };
};

export interface FloorPlanActions {
  /** Answers whether a drag began. */
  readonly press: (cell: PlanCell) => boolean;
  readonly drag: (cell: PlanCell) => void;
  readonly release: () => void;
  readonly activate: (cell: PlanCell) => void;
  readonly move: (cell: PlanCell) => void;
}

/**
 * Follows a press until it is let go. A redraw takes the pressed cell's place and the drawn cursor's moves go to the
 * document under pointer lock, so the cell under the pointer is asked of the page at each move.
 */
const dragFrom = (event: PointerEvent, actions: FloorPlanActions): void => {
  const cell = cellOf(event.target as Element);
  if (!(cell && event.button === 0 && actions.press(cell))) {
    return;
  }
  const page = (event.target as Element).ownerDocument;
  let last = cell;
  const move = (moved: PointerEvent) => {
    const at = cellOf(page.elementFromPoint(moved.clientX, moved.clientY));
    if (at && !same(at, last)) {
      last = at;
      actions.drag(at);
    }
  };
  const end = () => {
    page.removeEventListener('pointermove', move);
    page.removeEventListener('pointerup', end);
    page.removeEventListener('pointercancel', end);
    actions.release();
  };
  page.addEventListener('pointermove', move);
  page.addEventListener('pointerup', end);
  page.addEventListener('pointercancel', end);
};

const inside = (outline: PlanOutline | undefined, { column, row }: PlanCell): boolean =>
  outline !== undefined &&
  column >= outline.topLeft.column &&
  column <= outline.bottomRight.column &&
  row >= outline.topLeft.row &&
  row <= outline.bottomRight.row;

const squareClass = ({ free, part }: PlanSquare): string => {
  if (free) {
    return 'floor-plan-cell';
  }
  return part?.cargo ? 'floor-plan-cell floor-plan-load' : 'floor-plan-cell floor-plan-taken';
};

export const floorPlanTemplate = ({ source, outline, cursor }: FloorPlanView, actions: FloorPlanActions) => {
  const { text } = source;
  const squareName = (square: PlanSquare): string =>
    square.part?.name ??
    fillText(text.planCell, { column: countText(square.column + 1), row: countText(square.row + 1) });
  const step = (event: KeyboardEvent) => {
    const way = STEPS[event.code];
    const from = cellOf(event.target as Element);
    if (!(way && from)) {
      return;
    }
    event.preventDefault();
    const to = beside(source, from, way);
    if (to) {
      actions.move(to);
      (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-plan-cell="${cellName(to)}"]`)?.focus();
    }
  };
  const pointed = squareAt(source, cursor)?.part?.name;
  const inWay = pointed ? [pointed] : (outline?.stopped ?? []);
  const marked = outline?.height ? 'yes' : 'refused';
  const size = outline?.height
    ? fillText(text.planSize, {
        across: countText(outline.across),
        along: countText(outline.along),
        height: countText(outline.height),
      })
    : text.planNoArea;
  return html`<div class="floor-plan-front">${text.planFront}</div>
    <div class="floor-plan-scroll">
      <div class="floor-plan" role="grid" aria-label=${text.planLabel} data-floor-plan=${source.key}
        style=${`grid-template-columns: repeat(${source.columns}, var(--floor-plan-cell)); grid-template-rows: repeat(${source.rows}, var(--floor-plan-cell))`}
        @pointerdown=${(event: PointerEvent) => dragFrom(event, actions)} @keydown=${step}>
        ${repeat(
          source.squares,
          cellName,
          (square) =>
            html`<button type="button" class=${squareClass(square)} data-plan-cell=${cellName(square)}
              data-plan-marked=${inside(outline, square) ? marked : nothing}
              tabindex=${same(square, cursor) ? 0 : -1} aria-label=${squareName(square)} aria-pressed=${inside(outline, square)}
              style=${`grid-column: ${square.column + 1}; grid-row: ${square.row + 1}`}
              @click=${(event: MouseEvent) => {
                // A pointer's click is the end of a press already followed.
                if (event.detail === 0) {
                  actions.activate(square);
                }
              }}></button>`,
        )}
      </div>
    </div>
    <div class="floor-plan-size">${size}</div>
    ${inWay.map((part) => html`<div class="craft-gap floor-plan-stopped">${fillText(text.planStopped, { part })}</div>`)}`;
};
