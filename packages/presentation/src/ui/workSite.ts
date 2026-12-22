import type { ReplayActionPayload } from '@skelly/engine/input';
import type { ConditionBand, Item } from '@skelly/engine/inventory';
import type { Triple } from '../render/slotSockets.ts';
import type { CraftRow } from './craftReadout.ts';

/** Where a work site stands in its model's own frame, and the box a pick of it covers there, centred on it. */
export interface SiteAnchor {
  readonly position: Triple;
  readonly orientationDegrees?: Triple;
  readonly pickSize: Triple;
  /** Whether the model's own look draws the site's socket; otherwise its view marks the site by default. */
  readonly socketArt: boolean;
}

export interface SiteService {
  readonly row: CraftRow;
  /** The command Start sends, as the producer resolved it; a fit with no spare in reach has a refusal and none. */
  readonly start: ReplayActionPayload | undefined;
}

/** Why a site keeps its model from working. */
export interface SiteFault {
  readonly label: string;
  readonly detail: string | undefined;
}

/**
 * What a Work on review is pinned to, a piece or another worked model. The screen reads only its identity and the job
 * it holds; whatever else a kind of model is, its producer knows.
 */
export interface WorkTarget {
  readonly uid: number;
  readonly work?: Item | undefined;
}

/**
 * One site of a worked model as the Work on screen lists, picks and services it. A producer per kind of model fills it,
 * so the screen reads no kind's content and a model built in play serves as well as an authored one.
 */
export interface WorkSite {
  readonly id: string;
  readonly name: string;
  /** Where the site stands on the model; none lists it without a pick there. */
  readonly anchor?: SiteAnchor;
  /** The fitted part; none means an empty site. */
  readonly part?: {
    readonly name: string;
    readonly condition: ConditionBand;
    /** The part as an item, when it is one with details of its own to open. */
    readonly itemUid?: number;
  };
  readonly fault?: SiteFault;
  /** A filled site's one remove, or an empty site's fit per spare in reach; none where the site offers no work. */
  readonly services: readonly SiteService[];
}

/** One kind of model's work sites, which the screen asks for without knowing the kind. */
export interface WorkSiteProducer {
  /** Whether taking the target apart reviews it by its sites. */
  readonly serves: (target: WorkTarget) => boolean;
  /** The name the review's heading gives a served target. */
  readonly name: (target: WorkTarget) => string;
  readonly sites: (target: WorkTarget) => WorkSite[];
  /** What the target's sites show beyond the screen's own choices, so a change to it redraws the review. */
  readonly drawState: (target: WorkTarget) => unknown;
}
