// Which doll wield clip poses the player figure's ready guard (slice "doll wields in deadvox", DESIGN.md section 1).
// The clip takes over only the guard it was authored for: a melee weapon raised in the right hand. Strikes, a leading
// left hand, firearms and bare fists keep their procedural holds until clips cover them.

import type { FigureDef, ModelDef, Registry, WieldMotionFiles } from '@skelly/engine/content';
import { defOf, type HandSide, type Item } from '@skelly/engine/inventory';
import {
  meleeGripClass,
  retargetWieldPose,
  type WieldGripClass,
  type WieldStance,
  wieldClipPosesArm,
  wieldGuardClip,
} from '@skelly/engine/pose';

/** A guard the figure plays: the clip retargeted onto it, and the arms the clip drives. */
export interface FigureWieldStance {
  readonly stance: WieldStance;
  readonly arms: readonly HandSide[];
}

/** One class's guard, by whether the off hand is free to play the clip's or keeps holding what it holds. */
interface ClassGuard {
  readonly offHandFree: FigureWieldStance;
  readonly offHandHolding: FigureWieldStance;
}

export interface WieldGuardInput {
  /** The held view raises the ready guard; a strike's frame never does. */
  readonly guarding: boolean;
  /** The hands are taken up by something else: a grab, a job, a throw, a raised firearm. */
  readonly handsBusy: boolean;
  readonly leading: HandSide;
  readonly registry: Registry;
  readonly hands: Readonly<Partial<Record<HandSide, Item>>>;
}

export class FigureWieldGuards {
  private readonly figure: FigureDef;
  private readonly models: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>;
  private readonly files: WieldMotionFiles;
  /** Retargeted once per class, from the first row whose clips guard it; a class no row guards keeps undefined. */
  private readonly guards = new Map<WieldGripClass, ClassGuard | undefined>();

  constructor(figure: FigureDef, models: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>, files: WieldMotionFiles) {
    this.figure = figure;
    this.models = models;
    this.files = files;
  }

  /** The guard the figure plays, or undefined where its arms stay procedural. The same guard is the same object. */
  stanceFor({ guarding, handsBusy, leading, registry, hands }: WieldGuardInput): FigureWieldStance | undefined {
    const weapon = hands.right;
    if (!(guarding && weapon) || handsBusy || leading !== 'right') {
      return undefined;
    }
    const def = defOf(registry, weapon.type);
    const grip = def.firearm ? undefined : meleeGripClass(def);
    const guard = grip && this.guard(grip);
    if (!guard) {
      return undefined;
    }
    return hands.left ? guard.offHandHolding : guard.offHandFree;
  }

  private guard(grip: WieldGripClass): ClassGuard | undefined {
    if (!this.guards.has(grip)) {
      this.guards.set(grip, this.retarget(grip));
    }
    return this.guards.get(grip);
  }

  private retarget(grip: WieldGripClass): ClassGuard | undefined {
    for (const { rig, motions } of this.files.values()) {
      const clip = wieldGuardClip(motions, grip);
      const [frame] = clip?.frames ?? [];
      if (!(clip && frame)) {
        continue;
      }
      const stance = retargetWieldPose({ rig, frame, held: clip.held, figure: this.figure, models: this.models });
      const both: FigureWieldStance = { stance, arms: ['right', 'left'] };
      // Both hands are on a two-handed weapon, so its off hand is never holding anything else.
      if (grip === 'twohand') {
        return { offHandFree: both, offHandHolding: both };
      }
      const right: FigureWieldStance = { stance, arms: ['right'] };
      return { offHandFree: wieldClipPosesArm(clip, 'left') ? both : right, offHandHolding: right };
    }
    return undefined;
  }
}
