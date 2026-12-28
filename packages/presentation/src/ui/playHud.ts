// Read-only play presentation. No input handlers, commands, admission or simulation writes.

import type { Registry, ScreenText } from '@skelly/engine/content';
import type { ConditionBand } from '@skelly/engine/inventory';
import { type Character, formatClock, type Needs, type PainReading } from '@skelly/engine/sim';
import { countText, decimalText, fillText, hundredthsText, statText } from '@skelly/engine/text';
import type { Vec3 } from '@skelly/engine/world';
import { html, render, type TemplateResult } from 'lit-html';
import { type Camera, Vector3 } from 'three';
import { conditionMark } from './conditionMark.ts';
import { type HandlingPresentationSource, renderHandling } from './hud.ts';
import type { HudOptionsState } from './hudOptions.ts';
import { fillHint, type HintText, hintLines, type KeyLabels, keyCap } from './keyCap.ts';
import { interruptionPrompt } from './rest.ts';

export interface PlayHudRoots {
  readonly hud: HTMLElement;
  readonly prompt: HTMLElement;
  readonly crosshair: HTMLElement;
}

export const projectCrosshairScreenPosition = (
  camera: Camera,
  viewport: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  point: Vec3,
  blockSize: number,
): { left: number; top: number } | undefined => {
  if (!(blockSize > 0 && viewport.width > 0 && viewport.height > 0)) {
    return undefined;
  }
  camera.updateMatrixWorld(true);
  const worldPosition = new Vector3(point[0] * blockSize, point[1] * blockSize, point[2] * blockSize);
  const viewPosition = worldPosition.clone().applyMatrix4(camera.matrixWorldInverse);
  const projected = worldPosition.project(camera);
  if (
    ![projected.x, projected.y, projected.z, viewPosition.z].every(Number.isFinite) ||
    projected.x < -1 ||
    projected.x > 1 ||
    projected.y < -1 ||
    projected.y > 1 ||
    viewPosition.z >= 0
  ) {
    return undefined;
  }
  return {
    left: viewport.left + ((projected.x + 1) / 2) * viewport.width,
    top: viewport.top + ((1 - projected.y) / 2) * viewport.height,
  };
};

export interface PlayCrosshairFrame {
  readonly visible: boolean;
  readonly screenPosition?: { readonly left: number; readonly top: number };
}

/** What leaves no aiming mark of any kind on screen. */
export interface AimMarkBlockers {
  readonly opticReticle?: boolean;
  readonly pressCheck?: boolean;
  /** An observation instrument has no sight, and a mark over it would give the steering a fixed reference. */
  readonly instrument?: boolean;
}

/** Whether any mark may be drawn at the aim, the play crosshair's and the debug tools' alike. */
export const aimMarkAllowed = (enabled: boolean, hiddenBy: AimMarkBlockers): boolean =>
  enabled && !hiddenBy.opticReticle && !hiddenBy.pressCheck && !hiddenBy.instrument;

export const playCrosshairFrame = (
  enabled: boolean,
  firearmWielded: boolean,
  screenPosition: { readonly left: number; readonly top: number } | undefined,
  hiddenBy: AimMarkBlockers = {},
): PlayCrosshairFrame => {
  const position = firearmWielded ? screenPosition : undefined;
  return {
    visible: aimMarkAllowed(enabled, hiddenBy) && (!firearmWielded || position !== undefined),
    ...(position === undefined ? {} : { screenPosition: position }),
  };
};

export interface PlayHudFrame {
  readonly hud: HintText;
  readonly prompt: HintText;
  readonly crosshairVisible: boolean;
  readonly crosshairScreenPosition?: { readonly left: number; readonly top: number } | undefined;
}

/** Rendering consumes a completed projection, never live session/input APIs. */
export const renderPlayHud = (roots: PlayHudRoots, frame: PlayHudFrame): void => {
  render(frame.hud, roots.hud);
  roots.hud.hidden = frame.hud === '';
  roots.crosshair.hidden = !frame.crosshairVisible;
  if (frame.crosshairScreenPosition) {
    roots.crosshair.style.left = `${frame.crosshairScreenPosition.left}px`;
    roots.crosshair.style.top = `${frame.crosshairScreenPosition.top}px`;
  } else {
    roots.crosshair.style.removeProperty('left');
    roots.crosshair.style.removeProperty('top');
  }
  render(frame.prompt, roots.prompt);
  roots.prompt.hidden = frame.prompt === '';
};

export const renderPlayHandling = (
  root: HTMLElement,
  queue: HandlingPresentationSource,
  visible: boolean,
  text: ScreenText['handling'],
): void => {
  if (!visible) {
    root.hidden = true;
    return;
  }
  renderHandling(root, queue, text);
};

export interface PlayStatus {
  readonly calendar: number;
  readonly speed: number;
  readonly paused: boolean;
  readonly needs: Readonly<Needs>;
  readonly exertion: { readonly amount: number; readonly maximum: number; readonly share: number };
  readonly pain: Readonly<PainReading>;
  readonly painTier: string | undefined;
  readonly health: number;
  readonly blood: number;
  /** Each bleeding region's label, with its content tier's label and warning style. */
  readonly bleeding: readonly { readonly region: string; readonly label: string; readonly warn: boolean }[];
  /** Undefined means no selected light; zero means an empty selected light. */
  readonly lightCharge: number | undefined;
  /** The pools the character holds, by content name; none for a character with no pools. */
  readonly pools: readonly { readonly name: string; readonly amount: number; readonly maximum: number }[];
}

export interface PlayHudState extends PlayStatus {
  readonly carriedGrams: number;
  readonly fps: number;
  readonly seed: number;
  readonly radiusMetres: number;
  readonly walking: boolean;
  readonly positionMetres: readonly number[];
  readonly meshed: number;
  readonly pending: number;
  readonly looking: string;
}

/** The readout's view of the pools `character` holds. */
export const heldPoolsStatus = (character: Character, registry: Registry, exertion: string): PlayStatus['pools'] =>
  character
    .heldPools()
    .filter((pool) => pool !== exertion)
    .map((pool) => ({
      name: registry.pools.get(pool)!.name,
      amount: character.poolAmount(pool)!,
      maximum: character.poolMaximum(pool)!,
    }));

type StatsText = ScreenText['stats'];
/** Readout entries on one line are spaced apart rather than punctuated. */
const GAP = '   ';
const whole = (template: string, value: number): string => fillText(template, { value: countText(value) });

export const playNeedsText = (
  { needs, exertion, pain, painTier, health, blood, bleeding, lightCharge, pools }: PlayStatus,
  text: StatsText,
): string => {
  const { calories, hydration, fatigue } = needs;
  return [
    [
      whole(text.health, health),
      whole(text.blood, blood),
      whole(text.stamina, exertion.share * 100),
      ...(lightCharge === undefined ? [] : [whole(text.light, lightCharge * 100)]),
      // A recovering pool reads its fraction, so a cast it refuses never shows the cost rounded up as held.
      ...pools.map(({ name, amount, maximum }) =>
        fillText(text.pool, { name: name.toLowerCase(), value: statText(amount), maximum: statText(maximum) }),
      ),
    ].join(GAP),
    // Fatigue is sleep debt, not a share: 100 is a normal night's sleep and it can go past it.
    [whole(text.food, calories), whole(text.water, hydration), whole(text.fatigue, fatigue)].join(GAP),
    painTier ? fillText(text.painTier, { value: countText(pain.felt), tier: painTier }) : whole(text.pain, pain.felt),
    fillText(text.painParts, {
      acute: countText(pain.acute),
      injuries: countText(pain.injuries),
      relief: countText(pain.relief),
    }),
    // Only a tier content marks `warn` gets the warning sign (`packages/deadvox/DESIGN.md`, "Bleeding").
    ...bleeding.map(({ region, label, warn }) =>
      fillText(warn ? text.bleedingWarning : text.bleeding, { tier: label, region }),
    ),
  ].join('\n');
};

const optionalLine = (visible: boolean, text: HintText): HintText => (visible ? text : '');

export const playHudText = (
  state: PlayHudState,
  visible: Readonly<HudOptionsState>,
  text: StatsText,
  keys: KeyLabels,
): TemplateResult | '' => {
  const { calendar, speed, paused, carriedGrams, fps, seed, radiusMetres, walking, meshed, pending, looking } = state;
  const [x, y, z] = state.positionMetres.map(decimalText);
  const clock = [
    formatClock(calendar),
    ...(speed > 1.05 ? [fillText(text.speed, { speed: countText(speed) })] : []),
    ...(paused ? [text.paused] : []),
  ].join(GAP);
  const gait = fillHint(walking ? text.walking : text.jogging, { key: keyCap(keys, 'movement.walk-toggle') });
  return hintLines(
    [
      optionalLine(visible.clock, clock),
      optionalLine(visible.stats, playNeedsText(state, text)),
      optionalLine(visible.stats, fillText(text.carrying, { kg: hundredthsText(carriedGrams / 1000) })),
      optionalLine(
        visible.details,
        [fillText(text.fps, { fps: countText(fps) }), fillText(text.seed, { seed: countText(seed) })].join(GAP),
      ),
      optionalLine(visible.details, html`${fillText(text.radius, { radius: statText(radiusMetres) })}${GAP}${gait}`),
      optionalLine(visible.details, fillText(text.position, { x: x!, y: y!, z: z! })),
      optionalLine(visible.details, fillText(text.chunks, { meshed: countText(meshed), pending: countText(pending) })),
      optionalLine(visible.interaction && Boolean(looking), fillText(text.looking, { name: looking })),
    ].filter((line) => line !== ''),
  );
};

export interface PlayPromptState {
  readonly now: number;
  readonly notice: string;
  readonly noticeUntil: number;
  readonly interactionHint: HintText | undefined;
  readonly itemActionHint: HintText | undefined;
  readonly interruption: string | undefined;
  readonly resting: boolean;
}

export const playPromptText = (
  state: PlayPromptState,
  visible: Readonly<HudOptionsState>,
  text: ScreenText['prompt'],
  keys: KeyLabels,
): TemplateResult | '' => {
  const { now, notice, noticeUntil, interactionHint, itemActionHint, interruption, resting } = state;
  const noticed = now < noticeUntil;
  // A reason the prompt already says is not said twice: its line is marked instead, as the answer to the press.
  const answered = noticed && visible.interaction && interactionHint === notice;
  const lines: HintText[] = visible.messages && noticed && !answered ? [notice] : [];
  if (visible.interaction && interactionHint !== undefined) {
    lines.push(answered ? html`<span class="prompt-answer">${interactionHint}</span>` : interactionHint);
  }
  if (visible.interaction && itemActionHint !== undefined) {
    lines.push(itemActionHint);
  }
  // Rest has its own Continue/Stop prompt; don't duplicate it in the world prompt.
  if (visible.messages && interruption !== undefined && !resting) {
    lines.push(interruptionPrompt(text, interruption, true, keys));
  }
  return hintLines(lines);
};

export interface InteractionHint {
  readonly doorReason?: string | undefined;
  readonly lock?: string | undefined;
  readonly prying?: string | undefined;
  readonly door: boolean;
  readonly open: boolean;
  readonly container: boolean;
  readonly readable: boolean;
  readonly climbable: boolean;
  readonly restAction: 'rest' | 'sleep' | undefined;
  readonly searched: boolean;
  readonly name: string;
  /** The piece's condition band, shown in every band (`packages/deadvox/INTERFACE.md`, "Condition"). */
  readonly condition: ConditionBand;
}

type InteractionText = ScreenText['interaction'];

/** The interact key cap and what pressing it does. */
const interactLine = (text: InteractionText, keys: KeyLabels, action: HintText): TemplateResult =>
  fillHint(text.action, { key: keyCap(keys, 'world.interact'), action });

const doorInteractionText = (
  {
    open,
    doorReason,
    lock,
    prying,
    name,
  }: Pick<InteractionHint, 'open' | 'doorReason' | 'lock' | 'prying'> & { name: HintText },
  text: InteractionText,
  keys: KeyLabels,
): TemplateResult => {
  const verb = prying
    ? fillHint(text.force, { name, method: prying })
    : fillHint(open ? text.close : text.open, { name });
  const action = doorReason ? fillHint(text.blocked, { action: verb, reason: doorReason }) : verb;
  return html`${interactLine(text, keys, action)}${lock ? `   ${fillText(text.lock, { lock })}` : ''}`;
};

/** The carried piece's set-down line with its turn and tip actions, keys read from the live bindings. */
export const playCarryText = (setDown: HintText, text: InteractionText, keys: KeyLabels): TemplateResult =>
  html`${setDown} · ${fillHint(text.turn, { key: keyCap(keys, 'carry.turn') })} · ${fillHint(text.tip, { key: keyCap(keys, 'carry.tip') })}`;

/** The placement pick's line: what it would build or why it can't, with the keys that turn its ghost and leave picking. */
export const playPickingText = (
  build: HintText,
  text: InteractionText,
  keys: KeyLabels,
  canTurn: boolean,
): TemplateResult =>
  html`${build}${canTurn ? html` · ${fillHint(text.turn, { key: keyCap(keys, 'carry.turn') })}` : ''} · ${fillHint(text.cancel, { key: keyCap(keys, 'handling.stop') })}`;

/** Describes an already selected target; never selects/executes the interaction. */
export const playInteractionText = (
  {
    door,
    open,
    doorReason,
    lock,
    prying,
    container,
    readable,
    climbable,
    restAction,
    searched,
    name: plainName,
    condition,
  }: InteractionHint,
  text: InteractionText,
  keys: KeyLabels,
): HintText => {
  const name = conditionedName(text, condition, plainName);
  if (door) {
    return doorInteractionText({ open, doorReason, lock, prying, name }, text, keys);
  }
  if (climbable) {
    return interactLine(text, keys, fillHint(text.climb, { name }));
  }
  if (readable) {
    return interactLine(text, keys, fillHint(text.read, { name }));
  }
  if (restAction) {
    return interactLine(text, keys, fillHint(restAction === 'sleep' ? text.sleep : text.rest, { name }));
  }
  if (container) {
    return interactLine(text, keys, fillHint(searched ? text.lookIn : text.search, { name }));
  }
  return conditionedName(text, condition, plainName, true);
};

const capitalised = (value: string): string => `${value.charAt(0).toUpperCase()}${value.slice(1)}`;

/** A piece's, block's or part's name with its band blip; standing alone the name starts with a capital. */
export const conditionedName = (
  text: InteractionText,
  band: ConditionBand,
  name: string,
  alone = false,
): TemplateResult =>
  fillHint(text.conditioned, { condition: conditionMark(band), name: alone ? capitalised(name) : name });
