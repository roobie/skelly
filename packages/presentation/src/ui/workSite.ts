import type { ReplayActionPayload } from '@skelly/engine/input';
import type { ConditionBand, Item } from '@skelly/engine/inventory';
import type { BlockEntity } from '@skelly/engine/world';
import type { Triple } from '../render/slotSockets.ts';
import type { CraftRow } from './craftReadout.ts';
import type { FloorPlanSource } from './floorPlan.ts';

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
  /** A fit whose place and size the player marks out: the plan it is drawn on, whose service replaces this one. */
  readonly plan?: () => FloorPlanSource | undefined;
}

/** Why a site keeps its model from working. */
export interface SiteFault {
  readonly label: string;
  readonly detail: string | undefined;
}

/**
 * What a Work on review is pinned to: a piece or another worked model, saying which, so no other model's number reaches
 * a piece lookup. The screen reads only its identity and the job it holds; whatever else a kind of model is, its
 * producer knows.
 */
export type WorkTarget =
  | { readonly kind: 'piece'; readonly id: number; readonly piece: BlockEntity; readonly work?: Item | undefined }
  | { readonly kind: 'vehicle'; readonly id: number; readonly work?: Item | undefined };

/** Tells targets apart across kinds, whose numbers are each their own. */
export const workTargetKey = ({ kind, id }: WorkTarget): string => (kind === 'piece' ? String(id) : `${kind}:${id}`);

/**
 * One site of a worked model as the Work on screen lists, picks and services it. A producer per kind of model fills it,
 * so the screen reads no kind's content and a model built in play serves as well as an authored one.
 */
export interface WorkSite {
  readonly id: string;
  readonly name: string;
  /**
   * Where the site stands on the model; none lists it without a pick there. The screen reads it only for the sites it
   * marks, so a producer may work it out when read.
   */
  readonly anchor?: SiteAnchor | undefined;
  /** The fitted part; none means an empty site. */
  readonly part?: {
    readonly name: string;
    readonly condition: ConditionBand;
    /** The part as an item, when it is one with details of its own to open. */
    readonly itemUid?: number;
  };
  readonly fault?: SiteFault;
  /** Why the site offers no work, where it has to say so. */
  readonly blocked?: string;
  /** What the fitted part holds, in words. */
  readonly holds?: string;
  /**
   * Lists the site with those that offer work, and numbers it on the model, without its services being read: a
   * producer that judges them when read sets it wherever it knows the site goes there.
   */
  readonly kept?: boolean;
  /** What the player can do at the site; none where it offers no work. The screen reads the shown site's alone. */
  readonly services: readonly SiteService[];
}

/** One kind of model's work sites, which the screen asks for without knowing the kind. */
export interface WorkSiteProducer {
  /** Whether taking the target apart reviews it by its sites. */
  readonly serves: (target: WorkTarget) => boolean;
  /** The name the review's heading gives a served target. */
  readonly name: (target: WorkTarget) => string;
  readonly sites: (target: WorkTarget) => WorkSite[];
  /** Lines about the whole model, over its sites, in order; none says nothing. */
  readonly status?: (target: WorkTarget) => readonly string[];
  /** What the target's sites show beyond the screen's own choices, so a change to it redraws the review. */
  readonly drawState: (target: WorkTarget) => unknown;
}

/**
 * One producer for several kinds of model, each target served by the first that serves it. A target none serves has no
 * name, sites or state of theirs: the screen reviews it whole and still asks what redraws it.
 */
export const eitherSites = (...producers: readonly WorkSiteProducer[]): WorkSiteProducer => {
  const serving = (target: WorkTarget) => producers.find((producer) => producer.serves(target));
  return {
    serves: (target) => serving(target) !== undefined,
    name: (target) => serving(target)?.name(target) ?? '',
    sites: (target) => serving(target)?.sites(target) ?? [],
    status: (target) => serving(target)?.status?.(target) ?? [],
    drawState: (target) => serving(target)?.drawState(target),
  };
};
