import { type ActorDef, requireDayCycle, type WeatheringDef } from '@skelly/engine/content';
import { debugSpawnActorRow, INPUT_REPLAY_MAX_BYTES } from '@skelly/engine/input';
import { graphicsTuningOf, lookDefaultsOf, type ShadowState } from '@skelly/engine/look';
import { getBuildRevision } from '@skelly/engine/packs';
import type { DebugNoclipStep } from '@skelly/engine/session';
import {
  type ActorAim,
  type ActorSystem,
  crosshairTarget,
  type EffectStep,
  FIREARMS_SKILL_ZERO_RANGES,
  type FirearmsSkillShotKind,
  type FirearmsSkillZeroEffect,
  type FirearmsSkillZeroHandling,
  firearmBoreTarget,
  firearmsCombatTuning,
  formatClock,
  type MeleeResult,
  parseTimeOfDay,
  playerTuning,
  SECONDS_PER_DAY,
  SECONDS_PER_HOUR,
  unarmedMeleeWeapon,
} from '@skelly/engine/sim';
import { WEATHERING_RANGES, type WeatheringUrlState } from '@skelly/engine/sky';
import { refusalText } from '@skelly/engine/text';
import { raycast, type Vec3 } from '@skelly/engine/world';
import {
  type DebugHooks,
  type DebugModule,
  type DebugReadout,
  type DebugRuntime,
  type EffectReadout,
  type InputReplayStatusState,
  replayFile,
  type SnapshotMeasurement,
} from '@skelly/presentation/debug';
import { HOT_CATEGORIES, HOT_KINDS } from '@skelly/presentation/render';
import { comboBox, positionLookedAtReadout } from '@skelly/presentation/ui';
import { html, nothing, render, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import type { HashState } from '../hashState.ts';
import { pageHref, pageUrl, replacePageUrl } from '../pageUrl.ts';
import { ActorPoseTraceRecorder, actorPoseTraceTemplate } from './actorPoseTrace.ts';
import { DebugAimOverlay } from './aimOverlay.ts';
import { formatFacing, formatPosition, projectPositiveAxes } from './axisGizmo.ts';
import { BuildMode } from './build.ts';
import { type CamPose, CamWriteTracker, camValue, parseCamParam } from './camUrl.ts';
import { createDriveSpike, type DriveSpike } from './driveSpike/index.ts';
import { fixtureShadowMeasurement } from './fixtureShadowMeasurement.ts';
import { actionsByGroup, type GroupedAction, type GroupId, readClosedGroups, writeClosedGroups } from './groups.ts';
import { KeyTrace } from './keyTrace.ts';
import { KitOverlay } from './kitOverlay.ts';
import { LookControls } from './look.ts';
import { lookDump, lookDumpFilename } from './lookDump.ts';
import { describeLookedAt } from './lookedAt.ts';
import { type LookUrlState, parseLookParams, writeLookParams } from './lookUrl.ts';
import { attachMouseDiag, formatMouseDiag } from './mouseDiag.ts';
import { stepNoclip } from './noclip.ts';
import { stageRagdollSweep } from './ragdollSweep.ts';
import { debugRow, updateDebugDetail } from './rows.ts';
import { attachShadowRedraws, type ShadowRedrawRecorder, shadowRedrawsTemplate } from './shadowRedraws.ts';
import { readShamblerCount, writeShamblerCount } from './shamblerCount.ts';
import { type SpawnContext, spawnActorType, spawnShamblers } from './shamblerSpawning.ts';
import { smokeMeasurement } from './smokeMeasurement.ts';

import { measureSessionSnapshot } from './snapshotMeasurement.ts';

export const measureSnapshotForSession: DebugModule['measureSnapshotForSession'] = (snapshot, session) =>
  measureSessionSnapshot(snapshot, session);

import { spawnDebugItem } from './spawnItem.ts';
import { SpawnMenu } from './spawnMenu.ts';
import { TransientDebugDraw } from './transientDraw.ts';

const snapshotMeasurementStatus = (result: SnapshotMeasurement): string => {
  const observedTick = result.observedTimerTickMs === null ? 'unknown' : `${result.observedTimerTickMs.toFixed(3)} ms`;
  let quantization: string;
  if (result.timerQuantum === null) {
    quantization = `true-time bounds unavailable (no known Firefox/Chromium quantum; observed minimum tick ${observedTick} is not an error bound)`;
  } else if (
    !result.timerQuantumCrossCheckPassed ||
    result.individualCaptureP95UpperBoundMs === null ||
    result.individualCaptureMaxUpperBoundMs === null
  ) {
    quantization = `true-time bounds unavailable (known ${result.timerQuantum.browser} browser-profile quantum r=${result.timerQuantum.quantumMs.toFixed(3)} ms failed the observed-tick cross-check at ${observedTick})`;
  } else {
    quantization = `known ${result.timerQuantum.browser} browser-profile quantum r=${result.timerQuantum.quantumMs.toFixed(3)} ms (observed minimum tick ${observedTick}; duration error <2r): true p95 <${result.individualCaptureP95UpperBoundMs.toFixed(3)} ms and max <${result.individualCaptureMaxUpperBoundMs.toFixed(3)} ms`;
  }

  return (
    `Snapshot: ${result.batchCount} batches × ${result.batchSize} captures/batch (${result.batchCount * result.batchSize} timed captures); ` +
    `batch-mean throughput p50 ${result.batchMeanP50Ms.toFixed(3)} ms/capture, p95 ${result.batchMeanP95Ms.toFixed(3)} ms/capture; ` +
    `individual tail n=${result.individualCaptureCount}: observed p95 ${result.individualCaptureP95Ms.toFixed(3)} ms, max ${result.individualCaptureMaxMs.toFixed(3)} ms; ` +
    `${quantization}; calibration ${result.calibrationBatchMs.toFixed(3)} ms; net state ${result.netStateUnchanged ? 'unchanged' : 'CHANGED'} across measurement`
  );
};

interface StepPair extends Omit<GroupedAction, 'key'> {
  readonly ids: readonly [string, string];
  readonly description: string;
  readonly detail: () => string;
  readonly run: (direction: -1 | 1) => void;
}

const boundActionKey = (bindings: DebugHooks['keyboard']['registry'], id: string): string =>
  bindings.binding(id) ? bindings.label(id) : '';

const stepActions = (pair: StepPair): Omit<Action, 'key'>[] =>
  pair.ids.map((id, index) => ({
    id,
    label: pair.label,
    description: pair.description,
    group: pair.group,
    detail: pair.detail,
    step: pair,
    run: () => pair.run(index === 0 ? -1 : 1),
  }));

export interface Action extends GroupedAction {
  readonly id: string;
  readonly description: string;
  readonly state?: () => boolean;
  readonly step?: StepPair;
  /** Current value shown in the panel row. */
  readonly detail?: () => string;
  readonly run: () => void;
}

interface ActionView {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly state: string;
  readonly description: string;
  readonly value: string;
  readonly increase?: { readonly id: string; readonly key: string; readonly run: () => void } | undefined;
  readonly run: () => void;
}

interface GroupView {
  readonly id: GroupId;
  readonly title: string;
  readonly children: readonly GroupView[];
  readonly headerReadout: string | undefined;
  readonly open: boolean;
  readonly actions: readonly ActionView[];
  readonly toggle: () => void;
}

const ms = (value: number | null): string => {
  if (value === null) {
    return 'n/a';
  }
  if (!Number.isFinite(value)) {
    return '–';
  }
  return value.toFixed(1);
};

/** One line of the readout: the shadow settings, and what the sun's strength and the casters look like right now. */
export const shadowReadoutText = (
  state: ShadowState,
  sunStrength: number,
  casters: { sun: number; torch: number },
): string =>
  `shadows: sun ${state.sun ? `ON ×${sunStrength.toFixed(2)}` : 'OFF'} · flashlight ${state.torch ? 'ON' : 'OFF'} · ${state.distance} m · chunk casters ${casters.sun} / ${casters.torch}`;

const effectNumber = (value: number): string => String(Number(value.toPrecision(3)));

const stepText = ({ stage, source, multiply, add }: EffectStep): string =>
  [
    `${stage} ${source}`,
    multiply === 1 ? '' : `×${effectNumber(multiply)}`,
    add === 0 ? '' : `${add > 0 ? '+' : ''}${effectNumber(add)}`,
  ]
    .filter((part) => part !== '')
    .join(' ');

const effectTemplate = (effect: EffectReadout): TemplateResult =>
  html`<span class="debug-effect" data-effect=${effect.name}>${effect.name} ${effectNumber(effect.base)} → ${effectNumber(effect.value)}${effect.sources.map((step) => ` · ${stepText(step)}`)}</span>`;

const readoutTemplate = (readout: DebugReadout, shadowText = ''): TemplateResult => html`
  <span>${readout.fps.toFixed(0)} fps · frame ${ms(readout.frame.p50)} / ${ms(readout.frame.p95)} ms (p50 / p95, 2 s) · cpu ${ms(readout.work.p50)} / ${ms(readout.work.p95)} ms</span>
  ${readout.drawSubmission ? html`<span>CPU submission · ${readout.drawSubmission.calls} draw calls · ${readout.drawSubmission.triangles} triangles · drawing buffer ${readout.drawSubmission.drawingBufferWidth} × ${readout.drawSubmission.drawingBufferHeight} px</span>` : nothing}
  <span>simulation ${ms(readout.simulationMs)} ms · render ${ms(readout.renderMs)} ms incl. post passes · mesh queue ${ms(readout.meshingQueueMs)} ms</span>
  ${shadowText.split('\n').map((line) => html`<span>${line}</span>`)}
  <span>seed ${readout.seed}</span>
  <span>radius ${readout.radius} m · ${readout.movement}</span>
  <span>position ${formatPosition(readout.position)}</span>
  <span>chunks ${readout.chunks} · ${readout.pending} pending · ${readout.holes} holes · entities ${readout.entities}</span>
  <span>memory ≈ ${(readout.memoryBytes / (1024 * 1024)).toFixed(1)} MiB · ${readout.clock} · compression ×${readout.compression.toFixed(1)}</span>
  <span>snapshot ${readout.snapshotLastMs.toFixed(3)} ms last · ${readout.snapshotP95Ms.toFixed(3)} ms p95 / ${readout.snapshotCount}</span>
  <span>shamblers ${readout.actors}</span>
  <span>way-round probes ${readout.wayAroundProbesPerSecond.toFixed(1)}/s</span>
  ${readout.revealedActors.length > 0 ? html`<span class="debug-revealed-actors">REVEALED: ${readout.revealedActors.join(' · ')}</span>` : nothing}
  ${readout.effects.map(effectTemplate)}
`;

const f3OverlayTemplate = (readout: DebugReadout, visible: boolean, yaw: number, pitch: number): TemplateResult => html`
  <aside id="f3-debug-overlay" ?hidden=${!visible} aria-label="Performance debug overlay">
    ${readoutTemplate(readout)}
    <span>facing ${formatFacing(yaw, pitch)}</span>
  </aside>
`;

const axisGizmoTemplate = (visible: boolean, targetRange: string): TemplateResult => html`
  <div class="debug-axis-overlay" ?hidden=${!visible && targetRange === ''}>
    <canvas id="debug-axis-gizmo" width="144" height="144" ?hidden=${!visible} role="img" aria-label="World axes: positive X red, Y green, Z blue"></canvas>
    <span id="debug-target-range" ?hidden=${targetRange === ''} aria-label="Range to crosshair hit">${targetRange}</span>
  </div>
`;

function paintAxisGizmo(canvas: HTMLCanvasElement, quaternion: readonly [number, number, number, number]): void {
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }
  context.setTransform(2, 0, 0, 2, 0, 0);
  context.clearRect(0, 0, 72, 72);
  context.beginPath();
  context.arc(36, 36, 31, 0, Math.PI * 2);
  context.fillStyle = 'rgba(0, 0, 0, 0.55)';
  context.fill();
  context.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  context.lineWidth = 1;
  context.stroke();
  for (const axis of projectPositiveAxes(quaternion)) {
    const x = 36 + axis.x * 25;
    const y = 36 + axis.y * 25;
    context.beginPath();
    context.moveTo(36, 36);
    context.lineTo(x, y);
    context.strokeStyle = axis.color;
    context.lineWidth = 3;
    context.stroke();
    context.beginPath();
    context.arc(x, y, 3, 0, Math.PI * 2);
    context.fillStyle = axis.color;
    context.fill();
    context.font = 'bold 11px ui-monospace, monospace';
    context.textAlign = axis.x >= 0 ? 'left' : 'right';
    context.textBaseline = 'middle';
    context.fillText(`+${axis.label}`, x + (axis.x >= 0 ? 4 : -4), y + (axis.y >= 0 ? 7 : -6));
  }
  context.beginPath();
  context.arc(36, 36, 3, 0, Math.PI * 2);
  context.fillStyle = '#eee';
  context.fill();
}

const aimReadoutTemplate = (text: string): TemplateResult => html`${text || nothing}`;

const soundLogTemplate = (readout: DebugReadout): TemplateResult => html`
  <section class="debug-sound-log" aria-label="Recent sounds actually played">
    <strong>Recent sounds · newest first</strong>
    <ol>
      ${
        readout.sounds.length > 0
          ? [...readout.sounds].reverse().map(
              (sound) => html`
              <li data-sound-event=${sound.event}>
                <code>${sound.event}</code> · <code>${sound.file}</code>
                ${sound.sourceLabel ? html` · ${sound.sourceLabel}` : ''}<br />
                ${sound.distanceMetres.toFixed(1)} m · ${sound.occluded ? 'muffled' : 'clear'} ·
                LP ${sound.lowpassHz === null ? '—' : `${Math.round(sound.lowpassHz)} Hz`} ·
                gain ${sound.gain.toFixed(3)} ·
                ${sound.emittedAsNoise ? `noise ${sound.noiseRadiusMetres} m` : 'not noise'}
              </li>
            `,
            )
          : html`<li class="debug-sound-empty">No sounds played yet.</li>`
      }
    </ol>
  </section>
`;

const keyChord = (key: string): TemplateResult => {
  const parts = key.split(' + ');
  return html`${parts.map((part, index) => html`<span class="debug-chord">${part}${index < parts.length - 1 ? ' +' : ''}</span>${index < parts.length - 1 ? html`<wbr> ` : nothing}`)}`;
};

const PRESSED_STATE: Readonly<Record<string, 'true' | 'false' | undefined>> = { ON: 'true', OFF: 'false' };
/** @internal Exported for row rendering tests. */
export const actionButton = (action: ActionView): TemplateResult => {
  const next = action.increase;
  const verb = action.state ? 'Toggle' : 'Run';
  return debugRow({
    id: action.id,
    label: action.label,
    description: action.description,
    key: next
      ? html`<span>Decrease: ${keyChord(action.key || 'no key')}</span><span>Increase: ${keyChord(next.key || 'no key')}</span>`
      : action.key,
    value: action.state || action.value,
    control: html`<button id=${action.id} type="button" aria-label=${next ? `${action.label}: decrease` : action.label} aria-pressed=${PRESSED_STATE[action.state] ?? 'undefined'} data-debug-action=${action.id} @click=${action.run}>${next ? '−' : verb}</button>`,
    afterValue: next
      ? html`<button id=${next.id} type="button" aria-label=${`${action.label}: increase`} data-debug-action=${next.id} @click=${next.run}>+</button>`
      : undefined,
  });
};

const groupTemplate = (
  group: GroupView,
  extras: Partial<Record<GroupId, TemplateResult | typeof nothing>>,
): TemplateResult => html`
  <section class="debug-group" data-group=${group.id}>
    <button id=${`debug-group-${group.id}`} type="button" class="debug-group-header" aria-expanded=${group.open ? 'true' : 'false'} @click=${group.toggle}>
      <strong>${group.title}</strong><span data-debug-header-readout=${group.headerReadout ?? nothing}></span>
    </button>
    ${
      group.open
        ? html`
      <div class="debug-group-body">
        ${group.actions.length > 0 ? html`<div class="debug-actions">${group.actions.map(actionButton)}</div>` : nothing}
        ${extras[group.id] ?? nothing}
        ${group.children.map((child) => groupTemplate(child, extras))}
      </div>`
        : nothing
    }
  </section>
`;

const firearmsSkillEffectSlider = (
  shotKind: FirearmsSkillShotKind,
  field: keyof FirearmsSkillZeroEffect,
  handling: FirearmsSkillZeroHandling,
  change: (shotKind: FirearmsSkillShotKind, field: keyof FirearmsSkillZeroEffect, value: number) => void,
): TemplateResult => {
  const shotLabel = shotKind === 'singleShot' ? 'Single / first shot' : 'Automatic follow-up';
  const effectLabel = {
    variance: 'variance',
    recoilKickScale: 'kick',
    recoilRecoveryScale: 'recovery',
  }[field];
  const label = `${shotLabel} ${effectLabel}`;
  const id = `firearms-skill-${shotKind}-${field}`;
  const value = handling[shotKind][field];
  const { min, max, step } = FIREARMS_SKILL_ZERO_RANGES[field];
  return debugRow({
    id,
    label,
    labelControl: true,
    description: `Adjust ${effectLabel} for ${shotLabel.toLowerCase()} at zero firearms skill.`,
    value: value.toFixed(2),
    control: html`<input id=${id} type="range" min=${min} max=${max} step=${step} .value=${String(value)}
      @input=${(event: Event) => change(shotKind, field, Number((event.currentTarget as HTMLInputElement).value))} />`,
  });
};

/** One attribute the loaded content defines, with the character's innate value. */
export interface AttributeRow {
  readonly id: string;
  readonly name: string;
  readonly value: number;
}

/**
 * An attribute's innate value. The binding sets the value attribute, not the property, so a redraw leaves an
 * entry the operator has typed but not committed. `commit` returns the value the owner holds after the entry,
 * accepted or refused, and the field shows it, so a refused value does not stay in it.
 * @internal Exported for tests.
 */
export const attributeInput = (row: AttributeRow, commit: (id: string, entered: string) => number): TemplateResult => {
  const id = `debug-attribute-${row.id}`;
  return debugRow({
    id,
    label: row.name,
    labelControl: true,
    description: `Set the character's innate ${row.name.toLowerCase()}; saved with the character.`,
    control: html`<input id=${id} type="number" min="0" .step=${'any'} data-attribute=${row.id} value=${String(row.value)}
      @change=${(event: Event) => {
        const field = event.currentTarget as HTMLInputElement;
        field.value = String(commit(row.id, field.value));
      }} />`,
  });
};

type WeatheringNumberField = keyof typeof WEATHERING_RANGES;
type WeatheringColorField = 'tintColor' | 'streakColor' | 'mossColor';

const WEATHERING_LABELS: Record<WeatheringNumberField, { label: string; description: string }> = {
  strength: { label: 'Strength', description: 'Scale the weathering applied to world surfaces.' },
  tintDarkness: { label: 'Tint darkness', description: 'Darken the grime tint on weathered surfaces.' },
  streakStrength: { label: 'Streak strength', description: 'Scale the contribution of weathering streaks.' },
  streakLengthMetres: { label: 'Streak length (m)', description: 'Set the vertical length of weathering streaks.' },
  mossStrength: { label: 'Moss amount', description: 'Scale the moss contribution on weathered surfaces.' },
  variationScaleMetres: { label: 'Patch size (m)', description: 'Set the world-space size of weathering patches.' },
  variationStrength: { label: 'Patch variation', description: 'Scale variation between weathering patches.' },
  mossThreshold: { label: 'Moss threshold', description: 'Set the threshold for moss coverage.' },
  mossBias: { label: 'Moss shelter bias', description: 'Bias moss coverage toward sheltered surfaces.' },
  mixCeiling: { label: 'Mix ceiling', description: 'Limit the combined weathering mix on a surface.' },
  weatheringBlend: {
    label: 'Blend toward grime colours',
    description: 'Blend the surface colour toward the grime colours.',
  },
};

const weatheringSlider = (
  state: WeatheringUrlState,
  field: WeatheringNumberField,
  change: (field: WeatheringNumberField, value: number) => void,
): TemplateResult => {
  const id = `weathering-${field}`;
  const value = state.settings[field];
  const { min, max, step } = WEATHERING_RANGES[field];
  return debugRow({
    id,
    value: String(Number(value.toPrecision(3))),
    labelControl: true,
    ...WEATHERING_LABELS[field],
    control: html`<input id=${id} type="range" min=${min} max=${max} step=${step} .value=${live(String(value))}
      @input=${(event: Event) => change(field, Number((event.currentTarget as HTMLInputElement).value))} />`,
  });
};

const weatheringColorInput = (
  state: WeatheringUrlState,
  field: WeatheringColorField,
  label: string,
  change: (field: WeatheringColorField, value: string) => void,
): TemplateResult => {
  const id = `weathering-${field}`;
  return debugRow({
    id,
    label,
    value: state.settings[field],
    labelControl: true,
    description: `Set the ${label.toLowerCase()} on weathered surfaces.`,
    control: html`<input id=${id} type="color" .value=${live(state.settings[field])}
      @input=${(event: Event) => change(field, (event.currentTarget as HTMLInputElement).value)} />`,
  });
};

const panelTemplate = ({
  open,
  groups,
  gameFrozen,
  spawnOpen,
  shamblerCount,
  spawnStatus,
  lastHitText,
  setShamblerCount,
  setTimeOfDay,
  attributeRows,
  changeAttribute,
  attributeStatus,
  clockFeedback,
  snapshotStatus,
  snapshotCopyStatus,
  revealActors,
  toggleReveal,
  measureSnapshot,
  keyTraceEnabled,
  toggleKeyTrace,
  exportKeyTrace,
  copySnapshotResult,
  exportMetrics,
  toggleOpen,
  dumpLook,
  download,
  axesVisible,
  toggleAxes,
  copyViewLink,
  copyStatus,
  inputReplayStatus,
  inputReplayState,
  importInputReplay,
  replayDownload,
  settleJsonChoice,
  firearmsSkillZeroHandling,
  firearmsSkillZeroTarget,
  crosshairVisible,
  changeFirearmsSkillZeroEffect,
  copyFirearmsSkillZeroHandling,
  firearmsSkillCopyStatus,
  weatheringState,
  weatheringProfiles,
  selectWeatheringProfile,
  changeWeatheringNumber,
  changeWeatheringColor,
  copyWeatheringValues,
  weatheringCopyStatus,
  clockInputValue,
  labelForAction,
}: {
  labelForAction: (actionId: string) => string;
  open: boolean;
  groups: (extras: ReadonlySet<GroupId>) => readonly GroupView[];
  gameFrozen: boolean;
  spawnOpen: boolean;
  shamblerCount: number;
  spawnStatus: string;
  lastHitText: string;
  setShamblerCount: (count: number) => void;
  setTimeOfDay: (entered: string) => boolean;
  attributeRows: readonly AttributeRow[];
  changeAttribute: (id: string, entered: string) => number;
  attributeStatus: string;
  clockFeedback: string;
  snapshotStatus: string;
  snapshotCopyStatus: string;
  revealActors: boolean;
  toggleReveal: () => void;
  measureSnapshot: () => void;
  keyTraceEnabled: boolean;
  toggleKeyTrace: () => void;
  exportKeyTrace: () => void;
  copySnapshotResult: () => void;
  exportMetrics: () => void;
  toggleOpen: () => void;
  dumpLook: () => void;
  /** A file to save: the link below is clicked once while this is set. */
  download: { url: string; name: string } | undefined;
  axesVisible: boolean;
  toggleAxes: () => void;
  copyViewLink: () => void;
  copyStatus: string;
  inputReplayStatus: string;
  inputReplayState: InputReplayStatusState;
  importInputReplay: (file: File) => void;
  replayDownload: { url: string; name: string } | undefined;
  /** Hands the JSON file field's choice, or none, to whoever asked for a file. */
  settleJsonChoice: (file: File | undefined) => void;
  firearmsSkillZeroHandling: FirearmsSkillZeroHandling;
  firearmsSkillZeroTarget: string | undefined;
  crosshairVisible: boolean;
  changeFirearmsSkillZeroEffect: (
    shotKind: FirearmsSkillShotKind,
    field: keyof FirearmsSkillZeroEffect,
    value: number,
  ) => void;
  copyFirearmsSkillZeroHandling: () => void;
  firearmsSkillCopyStatus: string;
  weatheringState: WeatheringUrlState | undefined;
  weatheringProfiles: readonly WeatheringDef[];
  selectWeatheringProfile: (profileId: string) => void;
  changeWeatheringNumber: (field: WeatheringNumberField, value: number) => void;
  changeWeatheringColor: (field: WeatheringColorField, value: string) => void;
  copyWeatheringValues: () => void;
  weatheringCopyStatus: string;
  clockInputValue: string;
}): TemplateResult => {
  const button = (
    row: { id: string; label: string; description: string },
    run: () => void,
    value = '',
    disabled = false,
  ) =>
    debugRow({
      ...row,
      value,
      control: html`<button id=${row.id} type="button" aria-pressed=${PRESSED_STATE[value] ?? 'undefined'} ?disabled=${disabled} @click=${run}>${value === 'ON' || value === 'OFF' ? 'Toggle' : 'Run'}</button>`,
    });
  const profileRow = {
    id: 'weathering-profile',
    label: 'Weathering profile',
    labelControl: true,
    description: 'Apply a content weathering profile to world surfaces.',
  };
  const extras: Partial<Record<GroupId, TemplateResult | typeof nothing>> = {
    weathering: weatheringState
      ? html`
          ${debugRow({
            ...profileRow,
            control: html`${comboBox({
              id: profileRow.id,
              label: profileRow.label,
              options: weatheringProfiles.map(({ id }) => ({ value: id, label: id })),
              value: weatheringState.profileId,
              emptyLabel: 'No matches',
              choose: selectWeatheringProfile,
            })}`,
          })}
          ${Object.keys(WEATHERING_RANGES).map((field) =>
            weatheringSlider(weatheringState, field as WeatheringNumberField, changeWeatheringNumber),
          )}
          ${weatheringColorInput(weatheringState, 'tintColor', 'Grime tint colour', changeWeatheringColor)}
          ${weatheringColorInput(weatheringState, 'streakColor', 'Streak colour', changeWeatheringColor)}
          ${weatheringColorInput(weatheringState, 'mossColor', 'Moss colour', changeWeatheringColor)}
          <div class="debug-actions">
            ${button({ id: 'copy-weathering-values', label: 'Copy weathering profile', description: 'Copy the live weathering settings as content JSON.' }, copyWeatheringValues)}
            <output aria-live="polite">${weatheringCopyStatus}</output>
            <textarea class="debug-copy-fallback" aria-label="Copy text manually; press Ctrl+C" hidden></textarea>
          </div>
        `
      : nothing,
    player: html`
      <fieldset class="debug-firearms-skill-tuning" ?disabled=${firearmsSkillZeroTarget === undefined}>
        <legend>${firearmsSkillZeroTarget ?? 'Hold a gun'} · skill-0 handling · runtime only</legend>
        ${firearmsSkillEffectSlider('singleShot', 'variance', firearmsSkillZeroHandling, changeFirearmsSkillZeroEffect)}
        ${firearmsSkillEffectSlider('singleShot', 'recoilKickScale', firearmsSkillZeroHandling, changeFirearmsSkillZeroEffect)}
        ${firearmsSkillEffectSlider('singleShot', 'recoilRecoveryScale', firearmsSkillZeroHandling, changeFirearmsSkillZeroEffect)}
        ${firearmsSkillEffectSlider('automaticFollowup', 'variance', firearmsSkillZeroHandling, changeFirearmsSkillZeroEffect)}
        ${firearmsSkillEffectSlider('automaticFollowup', 'recoilKickScale', firearmsSkillZeroHandling, changeFirearmsSkillZeroEffect)}
        ${firearmsSkillEffectSlider('automaticFollowup', 'recoilRecoveryScale', firearmsSkillZeroHandling, changeFirearmsSkillZeroEffect)}
        ${button({ id: 'copy-firearms-skill-tuning', label: 'Copy gun skill values', description: 'Copy this gun’s live zero-skill handling settings as JSON.' }, copyFirearmsSkillZeroHandling)}
        <output aria-live="polite">${firearmsSkillCopyStatus}</output>
        <textarea class="debug-copy-fallback" aria-label="Copy text manually; press Ctrl+C" hidden></textarea>
      </fieldset>
      <div id="debug-kit-root"></div>
      <div class="debug-attributes">${attributeRows.map((row) => attributeInput(row, changeAttribute))}</div>
      <output id="debug-attribute-status" aria-live="polite">${attributeStatus}</output>
    `,
    'spawn-ai': html`
      <div class="debug-actor-count">
        ${debugRow({
          id: 'debug-actor-count',
          label: 'Shambler count',
          description: 'Set the number used by every actor spawn row.',
          value: String(shamblerCount),
          announceValue: true,
          control: html`<button id="debug-actor-count" type="button" aria-label="Decrease shambler count" ?disabled=${shamblerCount <= 1} @click=${() => setShamblerCount(shamblerCount - 1)}>−</button>`,
          afterValue: html`<button id="debug-actor-count-increase" type="button" aria-label="Increase shambler count" ?disabled=${shamblerCount >= 100} @click=${() => setShamblerCount(shamblerCount + 1)}>+</button>`,
        })}
      </div>
      <p id="shambler-spawn-status" aria-live="polite" ?hidden=${spawnStatus === ''}>${spawnStatus}</p>
      ${button({ id: 'reveal-actors', label: 'Reveal zombies', description: 'List zombie positions in Diagnostics → Live readouts, including those behind walls.' }, toggleReveal, revealActors ? 'ON' : 'OFF')}
    `,
    time: html`
      ${debugRow({
        id: 'debug-time',
        label: 'Set time',
        labelControl: true,
        description: 'Move the clock to the next occurrence of this 24-hour time without simulating the skipped time.',
        control: html`<input id="debug-time" type="text" inputmode="numeric" maxlength="5" value=${clockInputValue} aria-describedby="debug-time-status" /> <button id="set-debug-time" type="button" @click=${(
          event: Event,
        ) => {
          const root = (event.currentTarget as HTMLElement).parentElement;
          const field = root?.querySelector<HTMLInputElement>('#debug-time');
          if (field) {
            field.setAttribute('aria-invalid', String(!setTimeOfDay(field.value)));
          }
        }}>Apply</button>`,
      })}
      <output id="debug-time-status" aria-live="polite">${clockFeedback}</output>
    `,
    capture: html`
      ${button({ id: 'measure-snapshot', label: 'Measure snapshot', description: 'Measure snapshot capture cost without changing the saved state.' }, measureSnapshot)}
      ${button({ id: 'debug-key-trace', label: 'Key trace', description: 'Record keyboard edges for input diagnosis.' }, toggleKeyTrace, keyTraceEnabled ? 'ON' : 'OFF')}
      ${button({ id: 'debug-key-trace-download', label: 'Download key trace', description: 'Download the recorded keyboard edges as JSON.' }, exportKeyTrace)}
      <div class="debug-snapshot-result-row">
        <p id="snapshot-measurement-result" class="debug-snapshot-result" aria-live="polite" tabindex="0">${snapshotStatus || 'No snapshot measurement yet.'}</p>
        ${button({ id: 'copy-snapshot-result', label: 'Copy snapshot result', description: 'Copy the last snapshot measurement for a report.' }, copySnapshotResult, '', snapshotStatus === '')}
        <output aria-live="polite">${snapshotCopyStatus}</output>
        <textarea class="debug-copy-fallback" aria-label="Copy text manually; press Ctrl+C" hidden></textarea>
      </div>
      <div class="debug-readout">${button({ id: 'copy-view-link', label: 'Copy view link', description: 'Copy a URL containing the current camera view.' }, copyViewLink)}<span aria-live="polite">${copyStatus}</span><textarea class="debug-copy-fallback" aria-label="Copy text manually; press Ctrl+C" hidden></textarea></div>
      ${button({ id: 'debug-look-download', label: 'Download look settings', description: 'Download the live rendering settings as JSON.' }, dumpLook)}
      ${button({ id: 'export-metrics', label: 'Download metrics', description: 'Download recorded session performance measurements.' }, exportMetrics)}
    `,
    diagnostics: html`
      <div id="smoke-timings-root"></div>
      ${debugRow({
        id: 'debug-axis-toggle',
        label: 'Axis gizmo',
        labelControl: true,
        description: 'Show the world axes relative to the camera.',
        control: html`<input id="debug-axis-toggle" type="checkbox" .checked=${axesVisible} @change=${toggleAxes} />`,
      })}
      <p class="debug-hot-legend">Hot-pixel check (${labelForAction('debug.hot-pixel-check-toggle')}) colour = material:
        ${Object.values(HOT_CATEGORIES).map((c) => html`<span style="color:${c.css}">${c.label}</span> `)}
        · brightness = kind: ${HOT_KINDS.join('; ')}.</p>
    `,
    'live-readouts': html`
      <div id="debug-readout" class="debug-readout"></div>
      <p class="debug-last-hit" aria-live="polite" ?hidden=${lastHitText === ''}>${lastHitText}</p>
      <div id="debug-sound-log-root"></div>
    `,
  };
  return html`
  <div id="sky-route-root"></div>
  <div id="shadow-redraws-root"></div>
  <div id="debug-ui-root">
    <div id="smoke-progress-root"></div>
    <div id="debug-center-x" ?hidden=${!crosshairVisible} aria-hidden="true"></div>
    <div class="debug-marker" ?hidden=${open} @click=${toggleOpen}>DEBUG · ${labelForAction('debug.panel-toggle')}</div>
    <div class="debug-marker debug-frozen" ?hidden=${!gameFrozen}>FROZEN · ${labelForAction('debug.freeze-game')}</div>
    <div id="debug-aim-readout" class="debug-aim-readout" aria-live="polite"></div>
    <div id="debug-look-readout" class="debug-aim-readout debug-look-readout"></div>
    <div id="debug-gun-pose-readout" class="debug-aim-readout" style="left:0.375rem;top:auto;bottom:2rem;transform:none" aria-live="polite"></div>
    <div id="debug-drive-readout" class="debug-aim-readout"></div>
    <section class="debug-panel" data-debug-controls ?hidden=${!open}>
    <div class="debug-panel-scroll">
    <header class="debug-panel-header"><strong>Debug / authoring</strong><button type="button" @click=${toggleOpen}>Close (${labelForAction('debug.panel-toggle')})</button></header>
    <p>${labelForAction('debug.performance-toggle')} toggles the performance overlay.</p>
    <input id="input-replay-file" type="file" accept="application/json,.json" hidden @change=${(event: Event) => {
      const field = event.currentTarget as HTMLInputElement;
      const file = field.files?.[0];
      field.value = '';
      if (file) {
        importInputReplay(file);
      }
    }} />
    <span id="input-replay-status" data-state=${inputReplayState} aria-live="polite">${inputReplayStatus}</span>
    ${
      replayDownload
        ? debugRow({
            id: 'replay-download',
            label: 'Download replay',
            description: 'Save the prepared input replay file.',
            control: html`<a id="replay-download" href=${replayDownload.url} download=${replayDownload.name}>Save</a>`,
          })
        : nothing
    }
    ${groups(new Set((Object.keys(extras) as GroupId[]).filter((id) => extras[id] !== nothing))).map((group) => groupTemplate(group, extras))}
    <a id="debug-download" hidden href=${download?.url ?? ''} download=${download?.name ?? ''}></a>
    <input id="debug-json-file" type="file" accept="application/json,.json" hidden @change=${(event: Event) => {
      const field = event.currentTarget as HTMLInputElement;
      const file = field.files?.[0];
      field.value = '';
      settleJsonChoice(file);
    }} />
    <p>Noclip: ${labelForAction('noclip.ascend')} rises, ${labelForAction('noclip.descend')} descends. While building (${labelForAction('debug.build-toggle')}): ${Array.from({ length: 9 }, (_, i) => labelForAction(`debug.build-slot.${i + 1}`)).join(' / ')} select blocks; the wheel cycles them. Driving a taken car: ${['debug.drive-throttle', 'debug.drive-brake', 'debug.drive-steer-left', 'debug.drive-steer-right'].map(labelForAction).join(' / ')} drive and steer, ${labelForAction('debug.drive-handbrake')} handbrake, ${labelForAction('debug.drive-reset')} rights the car, ${labelForAction('debug.drive-camera')} cycles the view, the mouse looks around, ${labelForAction('debug.drive-leave')} leaves. Panel: ${labelForAction('debug.panel-toggle')}. The wheel scrolls this panel.</p>
    </div>
    <div class="debug-detail-area"><span class="debug-detail-text"></span></div>
    </section>
    <div id="hotbar" hidden></div>
    <div id="spawn" ?hidden=${!spawnOpen}></div>
    <div id="f3-overlay-root"></div>
  </div>
  <div id="debug-overlay-root">
    <div id="actor-pose-trace-root"></div>
    <div id="debug-mouse-readout" class="debug-overlay-readout"></div>
    <div id="debug-axis-gizmo-root"></div>
  </div>
`;
};

const emptyReadout: DebugReadout = {
  drawSubmission: null,
  fps: 0,
  frame: { p50: Number.NaN, p95: Number.NaN },
  work: { p50: Number.NaN, p95: Number.NaN },
  simulationMs: 0,
  renderMs: 0,
  meshingQueueMs: 0,
  entities: 0,
  memoryBytes: 0,
  clock: '10:00',
  compression: 1,
  snapshotLastMs: 0,
  snapshotP95Ms: 0,
  snapshotCount: 0,
  revealedActors: [],
  effects: [],
  seed: 0,
  radius: 0,
  movement: 'jogging',
  position: [0, 0, 0],
  chunks: 0,
  pending: 0,
  holes: 0,
  meshingDone: false,
  actors: 0,
  wayAroundProbesPerSecond: 0,
  sounds: [],
};

interface ActionContext {
  hooks: DebugHooks;
  build: Pick<BuildMode, 'on' | 'toggle'>;
  spawnMenu: Pick<SpawnMenu, 'isOpen'>;
  toggleSpawn: () => void;
  takeApartTarget: DebugHooks['takeApartTarget'];
  isNoclip: () => boolean;
  toggleNoclip: () => void;
  shamblerCount: () => number;
  spawnShambler: (count: number) => void;
  spawnActor: (typeId: string, count: number) => void;
  actorTypes: Iterable<Pick<ActorDef, 'id' | 'name'>>;
  isAimEnabled: () => boolean;
  toggleAim: () => void;
  isFrozen: () => boolean;
  toggleFrozen: () => void;
  isGameFrozen: () => boolean;
  toggleGameFrozen: () => void;
  impactLaser: DebugHooks['impactLaser'];
  interactionRay: { enabled: () => boolean; toggle: () => void };
  shadowRedraws: {
    enabled: () => boolean;
    toggle: () => void;
    phase: () => ShadowRedrawRecorder['phase'];
    cyclePhase: () => void;
  };
  exportInputReplay: () => void;
  restartInputReplay: () => void;
  chooseInputReplay: () => void;
  measureFixtureShadows: () => void;
  look: LookControls;
  driveSpike: Pick<
    DriveSpike,
    | 'takeNearestCar'
    | 'cycleSurface'
    | 'cycleModel'
    | 'toggleRecording'
    | 'togglePerfRecording'
    | 'perfState'
    | 'replay'
    | 'saveLap'
    | 'loadLap'
    | 'toggleWireframe'
    | 'wireframe'
    | 'toggleLookAhead'
    | 'lookAhead'
    | 'surface'
    | 'model'
    | 'car'
    | 'lapState'
  >;
}

const GUN_POSES = [
  { mode: 'relaxed', label: 'Relaxed' },
  { mode: 'hip', label: 'Hip aim' },
  { mode: 'ads', label: 'ADS' },
] as const;

/** The mannequin's controls fill their own panel group, which exists only when the page asked for a mannequin. */
const mannequinActions = (mannequin: DebugHooks['mannequin']): Omit<Action, 'key'>[] =>
  mannequin
    ? [
        ...stepActions({
          ids: ['debug.mannequin-previous', 'debug.mannequin-next'],
          label: 'Pose',
          description: 'Select the mannequin pose shown in the world.',
          group: 'mannequin',
          detail: () => mannequin.pose.name,
          run: (direction) => mannequin.step(direction),
        }),
        {
          id: 'debug.mannequin-place',
          label: 'Place here',
          description: 'Stand the mannequin ahead and aside of the character, facing back.',
          group: 'mannequin',
          run: () => mannequin.place(),
        },
      ]
    : [];

export const createDebugActions = ({
  hooks,
  build,
  spawnMenu,
  toggleSpawn,
  takeApartTarget,
  isNoclip,
  toggleNoclip,
  shamblerCount,
  spawnShambler,
  spawnActor,
  actorTypes,
  isAimEnabled,
  toggleAim,
  isFrozen,
  toggleFrozen,
  isGameFrozen,
  toggleGameFrozen,
  impactLaser,
  interactionRay,
  shadowRedraws,
  measureFixtureShadows,
  exportInputReplay,
  restartInputReplay,
  chooseInputReplay,
  look,
  driveSpike,
}: ActionContext): Action[] =>
  (
    [
      {
        id: 'debug.drive-spike-take',
        label: 'Take nearest vehicle',
        description: 'Take control of the nearest vehicle for the driving spike.',
        group: 'drive',
        detail: () => driveSpike.car ?? 'none yet',
        run: () =>
          void driveSpike.takeNearestCar().catch((error: unknown) => {
            hooks.showNotice(`Drive spike failed: ${error instanceof Error ? error.message : String(error)}`);
          }),
      },
      {
        id: 'debug.drive-spike-surface',
        label: 'Terrain collider',
        description: 'Cycle the terrain collider used by the driving spike.',
        group: 'drive',
        detail: () => driveSpike.surface,
        run: driveSpike.cycleSurface,
      },
      {
        id: 'debug.drive-spike-model',
        label: 'Contact model',
        description: 'Cycle the vehicle contact model used by the driving spike.',
        group: 'drive',
        detail: () => driveSpike.model,
        run: driveSpike.cycleModel,
      },
      {
        id: 'debug.drive-spike-record',
        label: 'Record lap',
        description: 'Start or stop recording a driving spike lap.',
        group: 'drive',
        detail: () => driveSpike.lapState,
        run: driveSpike.toggleRecording,
      },
      {
        id: 'debug.drive-spike-perf',
        label: 'Record performance',
        description: 'Start or stop recording driving spike frame and terrain rebuild costs.',
        group: 'drive',
        detail: () => driveSpike.perfState,
        run: driveSpike.togglePerfRecording,
      },
      {
        id: 'debug.drive-spike-replay',
        label: 'Replay lap',
        description: 'Replay the recorded driving spike lap.',
        group: 'drive',
        run: () => void driveSpike.replay(),
      },
      {
        id: 'debug.drive-spike-save',
        label: 'Save lap',
        description: 'Save the recorded driving spike lap as JSON.',
        group: 'drive',
        run: driveSpike.saveLap,
      },
      {
        id: 'debug.drive-spike-load',
        label: 'Load lap',
        description: 'Load a driving spike lap from JSON.',
        group: 'drive',
        run: () => void driveSpike.loadLap(),
      },
      {
        id: 'debug.drive-spike-wireframe',
        label: 'Collision wireframe',
        description: 'Show or hide the driving spike collision wireframe.',
        group: 'drive',
        state: () => driveSpike.wireframe,
        run: driveSpike.toggleWireframe,
      },
      {
        id: 'debug.drive-spike-look-ahead',
        label: 'Mesh circle ahead',
        description: 'Mesh the full view circle ahead of the car along its velocity, or around the view again.',
        group: 'drive',
        state: () => driveSpike.lookAhead,
        run: driveSpike.toggleLookAhead,
      },
      {
        id: 'debug.review-map-toggle',
        label: 'Review map',
        description: 'Open the world review map.',
        group: 'diagnostics',
        state: hooks.reviewMap.isOpen,
        run: hooks.reviewMap.toggle,
      },
      {
        id: 'debug.build-toggle',
        label: 'Build tools',
        description: 'Enable block placement and removal at the crosshair.',
        group: 'player',
        state: () => build.on,
        run: () => build.toggle(),
      },
      {
        id: 'debug.take-apart-target',
        label: 'Take apart target piece',
        description: 'Take apart the aimed piece through the world-work rules.',
        group: 'player',
        run: () => hooks.showNotice(refusalText(takeApartTarget())),
      },
      {
        id: 'debug.input-replay-export',
        label: 'Export input replay',
        description: 'Prepare the recent input recording for download.',
        group: 'capture',
        run: exportInputReplay,
      },
      {
        id: 'debug.input-replay-restart',
        label: 'Restart input recording',
        description: 'Discard the recording buffer and start recording from this state.',
        group: 'capture',
        run: restartInputReplay,
      },
      {
        id: 'debug.input-replay-import',
        label: 'Import input replay',
        description: 'Choose a recorded replay file and run its inputs.',
        group: 'capture',
        run: chooseInputReplay,
      },
      {
        id: 'debug.impact-laser',
        label: 'Impact laser',
        description: 'Briefly draw the resolved path of each fired shot.',
        group: 'diagnostics',
        state: impactLaser.enabled,
        run: impactLaser.toggle,
      },
      {
        id: 'debug.spawn-menu-toggle',
        label: 'Spawn item menu',
        description: 'Open the content item spawner.',
        group: 'spawn-ai',
        state: () => spawnMenu.isOpen,
        run: toggleSpawn,
      },
      {
        id: 'debug.god-toggle',
        label: 'God mode',
        description: 'Prevent damage to the character.',
        group: 'player',
        state: () => hooks.sim.godMode,
        run: () => {
          hooks.sim.godMode = !hooks.sim.godMode;
        },
      },
      {
        id: 'debug.noclip-toggle',
        label: 'Noclip',
        description: 'Fly through solid geometry without falling.',
        group: 'player',
        state: isNoclip,
        run: toggleNoclip,
      },
      {
        id: 'debug.spectator-camera-toggle',
        label: 'Spectator camera',
        description: 'Move a detached camera while the character stays in place.',
        group: 'player',
        state: hooks.spectatorCamera.enabled,
        run: hooks.spectatorCamera.toggle,
      },
      {
        id: 'debug.spectator-teleport',
        label: 'Teleport character to spectator camera',
        description: 'Move the character to the spectator camera unless solid ground blocks it.',
        group: 'player',
        run: () => {
          const result = hooks.spectatorCamera.teleport();
          if (result === 'blocked') {
            hooks.showNotice('The camera is inside solid ground');
          } else if (result === undefined) {
            hooks.showNotice('Teleport needs the spectator camera');
          }
        },
      },
      {
        id: 'debug.third-person-toggle',
        label: 'Third-person character view',
        description: 'View the character from an external camera.',
        group: 'player',
        state: hooks.thirdPerson.enabled,
        run: hooks.thirdPerson.toggle,
      },
      ...GUN_POSES.map(({ mode, label }) => ({
        id: `debug.gun-pose-${mode}`,
        label: `Gun pose: ${label}`,
        description: `Pin the held gun to its ${label.toLowerCase()} pose.`,
        group: 'player' as const,
        state: () => hooks.gunPose.mode() === mode,
        run: () => hooks.gunPose.toggle(mode),
      })),
      ...mannequinActions(hooks.mannequin),
      {
        id: 'debug.perception-labels-toggle',
        label: 'Perception labels',
        description: 'Show zombie perception state above each actor.',
        group: 'spawn-ai',
        state: hooks.perceptionLabels.enabled,
        run: hooks.perceptionLabels.toggle,
      },
      {
        id: 'debug.compression-test',
        label: 'Compress / rest',
        description: 'Start or stop accelerated rest through the normal compression rules.',
        group: 'time',
        state: () => hooks.sim.compression.active,
        run: () => {
          if (hooks.sim.compression.active) {
            hooks.sim.compression.stop();
          } else {
            hooks.compress();
          }
        },
      },
      {
        id: 'debug.interruption-test',
        label: 'Interrupt long action',
        description: 'Send an interruption to the current long action without emitting world noise.',
        group: 'player',
        run: () => hooks.sim.emit({ kind: 'interrupt', reason: 'You hear something outside' }),
      },
      {
        id: 'debug.hurt',
        label: 'Take 25 damage',
        description: 'Apply damage to the character through the normal injury rules.',
        group: 'player',
        run: () => hooks.sim.hurt(25, 'a debug key'),
      },
      {
        id: 'debug.spawn-actors',
        label: 'Spawn shamblers',
        description: 'Spawn the selected number of shamblers near the character.',
        group: 'spawn-ai',
        run: () => spawnShambler(shamblerCount()),
      },
      {
        id: 'debug.test-noise',
        label: 'Test hurt noise',
        description: 'Emit a light hurt sound as world noise for nearby zombies to hear.',
        group: 'spawn-ai',
        run: () => {
          hooks.emitTestNoise();
        },
      },
      ...Array.from(actorTypes, (type) => {
        const { id, description } = debugSpawnActorRow(type.id, type.name);
        return {
          id,
          label: description,
          description: `Spawn the selected number of ${type.name.toLowerCase()} actors near the character.`,
          group: 'spawn-ai' as const,
          run: () => spawnActor(type.id, shamblerCount()),
        };
      }),
      {
        id: 'debug.melee-aim-toggle',
        label: 'Melee aim boxes',
        description: 'Draw melee region boxes on the aimed zombie only.',
        group: 'spawn-ai',
        state: isAimEnabled,
        run: toggleAim,
      },
      {
        id: 'debug.freeze-actors',
        label: 'Freeze zombies',
        description: 'Pause living zombie AI; incapacitated zombies continue to advance.',
        group: 'spawn-ai',
        state: isFrozen,
        run: toggleFrozen,
      },
      {
        id: 'debug.freeze-game',
        label: 'Freeze game',
        description: 'Pause game simulation while keeping debug controls available.',
        group: 'time',
        state: isGameFrozen,
        run: toggleGameFrozen,
      },
      {
        id: 'debug.tone-cycle',
        label: 'Tone mapping',
        description: 'Cycle the renderer’s tone mapper.',
        group: 'look',
        detail: () => look.toneMappingName,
        run: () => look.cycleToneMapping(),
      },
      ...stepActions({
        ids: ['debug.exposure-decrease', 'debug.exposure-increase'],
        label: 'Exposure',
        description: 'Adjust image exposure before tone mapping.',
        group: 'look',
        detail: () => look.exposure.toFixed(1),
        run: (direction) => look.stepExposure(direction),
      }),
      {
        id: 'debug.linear-colours-toggle',
        label: 'sRGB block colours',
        description: 'Switch how block colours are interpreted by the renderer.',
        group: 'look',
        state: () => look.linearColors,
        run: () => look.toggleLinearColors(),
      },
      {
        id: 'debug.patterns-toggle',
        label: 'Surface patterns',
        description: 'Show procedural surface patterns on world geometry.',
        group: 'look',
        state: () => look.patterns,
        run: () => look.togglePatterns(),
      },
      {
        id: 'debug.ramps-toggle',
        label: 'Ramp slopes',
        description:
          'Give one-block rises eased slopes, drawn and walked, or steps; the terrain around is remeshed in place.',
        group: 'look',
        state: () => hooks.engine.simulationWorld.ramps.on,
        run: () => hooks.engine.simulationWorld.ramps.set(!hooks.engine.simulationWorld.ramps.on),
      },
      {
        id: 'debug.ambient-occlusion-toggle',
        label: 'Wide ambient occlusion',
        description: 'Shade geometry with wide ambient occlusion.',
        group: 'lighting',
        state: () => look.occlusion,
        run: () => look.toggleOcclusion(),
      },
      {
        id: 'debug.post-toggle',
        label: 'Mood post-processing (all)',
        description: 'Enable or bypass the mood post-processing passes.',
        group: 'post',
        state: () => look.moodState.post,
        run: () => look.togglePost(),
      },
      {
        id: 'debug.bloom-toggle',
        label: 'Bloom',
        description: 'Spread light from bright parts of the image.',
        group: 'post',
        state: () => look.moodState.bloom,
        run: () => look.toggleBloom(),
      },
      // Bloom starts where the picture reaches this post-exposure value (core/mood.ts BLOOM_CLIP_BY_TONE); higher blooms less.
      // Insert / Delete are the navigation-cluster keys nothing binds (CONTROLS.md); arrows would steal inventory navigation.
      ...stepActions({
        ids: ['debug.bloom-clip-decrease', 'debug.bloom-clip-increase'],
        label: 'Bloom clip',
        description: 'Adjust the brightness threshold where bloom begins.',
        group: 'post',
        detail: () => bloomClipDetail(look),
        run: (direction) => look.stepBloomClip(direction),
      }),
      // The flashlight's intensity multiplier, in steps of x1.25. The numpad's own - and + are free in play and debug.
      ...stepActions({
        ids: ['debug.torch-decrease', 'debug.torch-increase'],
        label: 'Flashlight strength',
        description: 'Adjust the flashlight’s light intensity multiplier.',
        group: 'lighting',
        detail: () => `×${look.torch}`,
        run: (direction) => look.stepTorch(direction),
      }),
      {
        id: 'debug.film-toggle',
        label: 'Film (vignette, grain)',
        description: 'Apply the vignette and film grain passes.',
        group: 'post',
        state: () => look.moodState.film,
        run: () => look.toggleFilm(),
      },
      // Shadows (render/shadows.ts). Every letter is taken or planned (CONTROLS.md), so these use 0 and the navigation
      // cluster, which nothing else binds. Toggling a light's shadows rebuilds shader programs once: expect a hitch.
      {
        id: 'debug.fixture-shadow-measure',
        label: 'Measure ceiling-lamp capsules (JSON)',
        description:
          'Download lamp-crowd shadow measurements. Temporarily freeze the game, move the view and turn off player lights, then restore them.',
        group: 'lighting',
        run: measureFixtureShadows,
      },
      {
        id: 'debug.capsule-fixture-toggle',
        label: 'Fixture capsule shadows',
        description: 'Cast capsule shadows from actors under ceiling lamps.',
        group: 'lighting',
        state: () => hooks.capsuleShadows?.fixtures ?? false,
        run: () => {
          if (hooks.capsuleShadows) {
            hooks.capsuleShadows.fixtures = !hooks.capsuleShadows.fixtures;
          }
        },
      },
      {
        id: 'debug.sun-shadow-toggle',
        label: 'Sun shadows',
        description: 'Cast shadows from sunlight; changing this rebuilds shaders.',
        group: 'lighting',
        state: () => look.shadowState.sun,
        run: () => look.toggleSunShadows(),
      },
      {
        id: 'debug.torch-shadow-toggle',
        label: 'Flashlight shadows',
        description: 'Cast shadows from the flashlight; changing this rebuilds shaders.',
        group: 'lighting',
        state: () => look.shadowState.torch,
        run: () => look.toggleTorchShadows(),
      },
      {
        id: 'debug.shadow-distance-cycle',
        label: 'Sun shadow distance',
        description: 'Cycle how far from the camera sunlight casts shadows.',
        group: 'lighting',
        detail: () => `${look.shadowState.distance} m`,
        run: () => look.stepShadowDistance(),
      },
      {
        id: 'debug.interaction-ray-toggle',
        label: 'Interaction ray',
        description: 'Draw the interaction ray and its target in the world.',
        group: 'diagnostics',
        state: interactionRay.enabled,
        run: interactionRay.toggle,
      },
      {
        id: 'debug.shadow-redraws-toggle',
        label: 'Shadow redraws',
        description: 'Show recorded shadow-map redraw measurements.',
        group: 'diagnostics',
        state: shadowRedraws.enabled,
        run: shadowRedraws.toggle,
      },
      {
        id: 'debug.shadow-phase-cycle',
        label: 'Shadow redraw phase',
        description: 'Cycle the shadow redraw recording phase marker.',
        group: 'diagnostics',
        detail: () => shadowRedraws.phase() ?? 'none',
        run: shadowRedraws.cyclePhase,
      },
      // Diagnostics for a stray bright pixel (see render/hotCheck.ts and Mood.render): End paints the background
      // magenta without touching the fog on geometry; PageDown paints NaN / negative / over-bright fragments in a per-material colour.
      {
        id: 'debug.crack-check-toggle',
        label: 'Crack check (magenta background)',
        description: 'Paint the background magenta so gaps in geometry stand out.',
        group: 'diagnostics',
        state: () => look.crackCheck,
        run: () => look.toggleCrackCheck(),
      },
      {
        id: 'debug.hot-pixel-check-toggle',
        label: 'Hot-pixel check (coloured)',
        description: 'Colour invalid, negative and over-bright fragments by material.',
        group: 'diagnostics',
        state: () => look.hotCheck,
        run: () => look.toggleHotCheck(),
      },
      // Fogginess is weather, not mood; a weather system will drive it. 0 is clear (no height fog either).
      ...stepActions({
        ids: ['debug.fog-decrease', 'debug.fog-increase'],
        label: 'Fogginess',
        description: 'Adjust world fog density; zero removes height fog too.',
        group: 'atmosphere',
        detail: () => look.weatherState.fogginess.toFixed(1),
        run: (direction) => look.stepFogginess(direction),
      }),
      ...stepActions({
        ids: ['debug.grade-decrease', 'debug.grade-increase'],
        label: 'Grade',
        description: 'Adjust the strength of the mood colour grade.',
        group: 'post',
        detail: () => look.moodState.grade.toFixed(1),
        run: (direction) => look.stepGrade(direction),
      }),
      // The real clock only runs forward (saves pin it), so "an hour earlier" is 23 h on, tomorrow.
      {
        id: 'debug.skip-long',
        label: 'Skip +23 h (−1 h tomorrow)',
        description: 'Simulate twenty-three game hours of world time.',
        group: 'time',
        detail: () => formatClock(hooks.sim.calendar),
        run: () => hooks.skipGameHours(SKIP_LONG_HOURS),
      },
      {
        id: 'debug.skip-hour',
        label: 'Skip +1 h',
        description: 'Simulate one game hour of world time.',
        group: 'time',
        detail: () => formatClock(hooks.sim.calendar),
        run: () => hooks.skipGameHours(SKIP_SHORT_HOURS),
      },
    ] satisfies Omit<Action, 'key'>[]
  ).map((action) => ({
    ...action,
    get key() {
      return boundActionKey(hooks.keyboard.registry, action.id);
    },
  }));

/** The effective bloom clip, marked while it follows the tone mapper rather than an override. */
const bloomClipDetail = (look: LookControls): string =>
  `${look.bloomClip.toFixed(1)}${look.bloomClipIsDefault ? ' (tone mapper)' : ''}`;

export const SKIP_SHORT_HOURS = 1;
export const SKIP_LONG_HOURS = 23;

export const dispatchDebugAction = (actions: readonly Action[], id: string, repeat = false): boolean => {
  const action = actions.find((candidate) => candidate.id === id);
  if (!action) {
    return false;
  }
  if (!repeat) {
    action.run();
  }
  return true;
};

export const formatMeleeResult = (result: MeleeResult): string => {
  if (result.region === undefined || result.healthBefore === undefined || result.healthAfter === undefined) {
    return 'nothing · no region hit';
  }
  const outcome = result.outcome === 'severed' ? `severed ${result.part ?? 'part'}` : result.outcome;
  return `${result.region} ${result.damage} damage (${result.healthBefore}→${result.healthAfter}) · ${outcome}`;
};

// Debug previews may use plain HTTP, where browsers withhold the Clipboard API.
const COPY_BLOCKED_STATUS = 'Copy blocked: the text below is selected; press Ctrl+C';

export const copyTextOrSelect = async (
  text: string,
  clipboard: { writeText: (value: string) => Promise<void> } | undefined,
  fallbackHost: HTMLElement,
  doc: Document = fallbackHost.ownerDocument,
): Promise<boolean> => {
  if (clipboard) {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Try the legacy command before asking the operator to copy the selected text manually.
    }
  }

  const fallback = fallbackHost.querySelector<HTMLTextAreaElement>('.debug-copy-fallback');
  if (!fallback) {
    return false;
  }
  fallback.value = text;
  fallback.readOnly = true;
  fallback.hidden = false;
  fallback.classList.add('debug-copy-temporary');
  let copied = false;
  try {
    fallback.focus();
    fallback.select();
    copied = doc.execCommand('copy');
  } catch {
    // execCommand can be unavailable or refused by the browser.
  }
  fallback.classList.remove('debug-copy-temporary');
  if (copied) {
    fallback.hidden = true;
    fallback.blur();
    return true;
  }

  fallback.focus();
  fallback.select();
  return false;
};

export const loadSkyRoute = async () => (await import('./skyRoute.ts')).attachSkyRoute;

export const attachDebugTools: DebugModule['attachDebugTools'] = (hooks: DebugHooks): DebugRuntime => {
  const s = hooks.engine.config.scale.blockSize;
  const advanceRagdollSweep = stageRagdollSweep({
    system: hooks.actors(),
    renderer: hooks.actorRenderer,
    registry: hooks.engine.registry,
    origin: hooks.body.pos,
    blockSize: s,
    seed: hooks.engine.config.ragdollSweep,
    restored: !hooks.newGame,
    groundAt: (x, z) => hooks.engine.groundAt(x * s, z * s) / s,
  });
  const driveSpike = createDriveSpike(hooks, { offer: downloadJson, choose: chooseJson });
  const keyboardInput = hooks.keyboard;
  const inputBindings = keyboardInput.registry;
  const labelForAction = (actionId: string): string => inputBindings.label(actionId);
  const keyTrace = new KeyTrace();
  keyboardInput.trace = undefined;
  let keyTraceEnabled = false;
  const kitOverlay = new KitOverlay(hooks.engine.site?.authoredPlacements);
  const host = document.body;
  let mouseReadout: HTMLElement | null = null;
  let mouseText = formatMouseDiag(undefined);
  attachMouseDiag((text) => {
    mouseText = text;
    if (mouseReadout) {
      render(aimReadoutTemplate(text), mouseReadout);
    }
  });
  const aimOverlay = new DebugAimOverlay(hooks.engine.scene, hooks.engine.config.scale.blockSize);
  let aimReadout: HTMLElement | null = null;
  let lookReadout: HTMLElement | null = null;
  let download: { url: string; name: string } | undefined;
  let replayDownload: { url: string; name: string } | undefined;
  /** Settles the pending `chooseJson` with the chosen file's text, which rejects if the file cannot be read. */
  let jsonChoice: ((text: Promise<string> | undefined) => void) | undefined;
  let replayStatus = '';
  /** The aim readout is showing a shambler, which the looked-at readout then yields to. */
  let actorAimShown = false;
  let panelOpen = false;
  let f3Open = false;
  let axesVisible = true;
  let crosshairVisible = false;
  let targetRangeText = '';
  let crosshairRay: { eye: Vec3; dir: Vec3; active: boolean } | undefined;
  let copyStatus = '';
  let weatheringCopyStatus = '';
  let firearmsSkillCopyStatus = '';
  let cameraQuaternion: readonly [number, number, number, number] = [0, 0, 0, 1];
  let axisAnimation: number | undefined;
  let revealActors = false;
  let snapshotStatus = '';
  let snapshotCopyStatus = '';
  let aimEnabled = true;
  let interactionRayEnabled = pageUrl().hash.interactionray === true;
  const transientDraw = new TransientDebugDraw(hooks.engine.scene, hooks.engine.config.debug);
  let lastHitText = '';
  let lastHitUntil = 0;
  let readout = emptyReadout;
  let shellKey = '';
  let noclip = false;
  const build = new BuildMode(hooks.engine, hooks.body, hooks.engine.config.scale.blockSize, {
    rayCells: hooks.solidity.rayCells,
    // The build tool's strikes stand in for the player's own blows, so what they break is dug.
    strikeTerrainCell: (cell, blow) => hooks.strikeTerrainCell(cell, blow, 'work') !== undefined,
    igniteTerrainCell: hooks.igniteTerrainCell,
    repairCell: (cell) => {
      const refusal = hooks.repairCell(cell);
      return refusal === undefined ? undefined : refusalText(refusal);
    },
    takeApartCell: (cell) => {
      const refusal = hooks.takeApartCell(cell);
      return refusal === undefined ? undefined : refusalText(refusal);
    },
    bindings: inputBindings,
  });
  const spawnMenu = new SpawnMenu(
    hooks.engine.registry,
    (type) => spawnDebugItem(hooks.inventory, type, hooks.feet()),
    inputBindings,
  );
  let shamblerCount = readShamblerCount();
  let spawnStatus = '';
  let attributeStatus = '';
  let clockFeedback = '';
  /** Groups the operator collapsed; remembered per browser. */
  const closedGroups = readClosedGroups();
  const { shadows } = hooks.engine;
  const sunShadowTuning = graphicsTuningOf(hooks.engine.registry).sunShadow;
  if (hooks.engine.mood) {
    hooks.engine.mood.gpuProbeEnabled = true;
  }
  const shadowRedraws = attachShadowRedraws({
    engine: hooks.engine,
    sim: hooks.sim,
    tuning: sunShadowTuning,
    pointLights: () => ({
      fixtures: hooks.capsuleShadows?.fixtures ?? false,
      liveFixtureLights: hooks.fixtureLightSlots?.().filter((light) => light.intensity > 0).length ?? 0,
      liveFixtureCapsules: Array.from(hooks.capsuleShadows?.counts.value ?? [])
        .slice(hooks.itemLightSlots?.().length ?? 0)
        .reduce((sum, count) => sum + count, 0),
      capsuleCpuRealMs: hooks.capsuleShadows?.cpuRealMs ?? 0,
      capsules: Array.from(hooks.capsuleShadows?.counts.value ?? []),
      redraws: [...(shadows?.itemStats.redraws ?? [])],
      redrawCount: shadows?.itemStats.redraws.reduce((sum, count) => sum + count, 0) ?? 0,
      items: hooks.itemLightSlots?.() ?? [],
      faces: shadows?.itemStats.faces ?? 0,
      cpuRealMs: shadows?.itemStats.cpuRealMs ?? 0,
      gpuFrameRealMs: hooks.engine.mood?.gpuFrameRealMs ?? null,
    }),
  });
  let shadowRedrawsOpen = pageUrl().hash.shadowredraws === true;
  let shadowRedrawsStatus = '';
  const lookDefaults = lookDefaultsOf(hooks.engine.registry);
  const actorPoseTrace =
    hooks.engine.config.debug && hooks.actorRenderer.poseTrace
      ? new ActorPoseTraceRecorder({
          renderer: hooks.actorRenderer,
          centre: () => hooks.engine.camera.position.toArray(),
          tuning: lookDefaults.mobActors.poseTrace,
        })
      : undefined;
  if (actorPoseTrace && pageUrl().hash.actorposetrace === true) {
    actorPoseTrace.toggle();
  }
  const look = new LookControls(hooks.engine.renderer, hooks.engine.meshes, hooks.engine.mood, {
    defaults: lookDefaults,
    sunShadow: sunShadowTuning,
    weather: hooks.weather,
    ...(shadows ? { shadows } : {}),
    flashlight: hooks.flashlight,
    ...(hooks.engine.config.weathering
      ? {
          weathering: {
            state: {
              profileId: hooks.engine.config.weatheringProfileId,
              settings: hooks.engine.config.weathering,
            },
            profiles: hooks.engine.registry.weathering,
            ...(hooks.engine.config.weatheringSplit === undefined
              ? {}
              : { split: hooks.engine.config.weatheringSplit }),
          },
        }
      : {}),
  });
  const defaultWeather = requireDayCycle(hooks.engine.registry).weather.defaults;
  const initialLook = parseLookParams(pageUrl().hash, {
    look: lookDefaults,
    defaultWeather,
    sunShadow: sunShadowTuning,
  });
  look.restore(initialLook);
  // The hash's `cam` puts the player at a saved view instead of the spawn or a save's position (the body moves;
  // saves only ever record the body, never this URL). Mid-air the player falls, unless `freeze` or noclip holds
  // them. Roll is ignored: it only comes from damage feedback.
  const startPose = parseCamParam(pageUrl().hash);
  if (startPose) {
    const { body, input } = hooks;
    startPose.position.forEach((metres, axis) => {
      body.pos[axis] = metres / hooks.engine.config.scale.blockSize;
    });
    body.vel = [0, 0, 0];
    body.onGround = false;
    input.yaw = startPose.yaw;
    input.pitch = startPose.pitch;
  }
  /** The whole simulation is stopped (M); play.ts reads it each frame and combines it with the pause menu. */
  let gameFrozen = initialLook.freeze;
  const smokeRun = hooks.engine.mood?.smoke
    ? smokeMeasurement(
        hooks,
        {
          get: () => gameFrozen,
          set: (value) => {
            gameFrozen = value;
          },
        },
        downloadJson,
      )
    : undefined;
  const lookState = (): LookUrlState => ({
    tone: look.toneKey,
    exposure: look.exposure,
    srgb: look.linearColors,
    patterns: look.patterns,
    vao: look.occlusion,
    freeze: gameFrozen,
    weather: look.weatherState,
    torch: look.torch,
    shadows: look.shadowState,
    crackCheck: look.crackCheck,
    hotCheck: look.hotCheck,
    ...look.moodState,
  });
  /** The page's query and hash with the live look written into the hash. */
  const lookAddress = (): { query: URLSearchParams; hash: HashState } => {
    const { query, hash } = pageUrl();
    return {
      query,
      hash: writeLookParams(hash, lookState(), {
        look: lookDefaults,
        defaultWeather,
        sunShadow: sunShadowTuning,
        weathering: look.weatheringState,
        profiles: hooks.engine.registry.weathering,
      }),
    };
  };
  /**
   * Keeps the address bar holding the look's hash state, all of it but the live-only weathering profile choice: replaces
   * the entry, never adds one or reloads.
   */
  function syncLookUrl(): void {
    const { query, hash } = lookAddress();
    replacePageUrl(query, hash);
    syncCamUrl(true);
  }
  const selectWeatheringProfile = (profileId: string): void => {
    look.selectWeatheringProfile(profileId);
    syncLookUrl();
    shellKey = '';
    drawShell();
  };
  const changeWeatheringNumber = (field: WeatheringNumberField, value: number): void => {
    look.setWeatheringNumber(field, value);
    syncLookUrl();
    shellKey = '';
    drawShell();
  };
  const changeWeatheringColor = (field: WeatheringColorField, value: string): void => {
    look.setWeatheringColor(field, value);
    syncLookUrl();
    shellKey = '';
    drawShell();
  };
  const copyWeatheringValues = async (): Promise<void> => {
    const state = look.weatheringState;
    if (!state) {
      return;
    }
    const content = JSON.stringify({ weathering: [state.settings] }, null, 2);
    const fallbackHost = host
      .querySelector<HTMLElement>('#copy-weathering-values')
      ?.closest<HTMLElement>('.debug-actions');
    if (!fallbackHost) {
      return;
    }
    const copied = await copyTextOrSelect(content, globalThis.navigator.clipboard, fallbackHost);
    weatheringCopyStatus = copied ? 'Profile JSON copied' : COPY_BLOCKED_STATUS;
    shellKey = '';
    drawShell();
  };
  const metresPerBlock = hooks.engine.config.scale.blockSize;
  const camUrlTuning = graphicsTuningOf(hooks.engine.registry).debugCameraUrl;
  const spawnContext = (actors: ActorSystem): SpawnContext => ({
    engine: hooks.engine,
    queries: hooks.solidity,
    player: hooks.body,
    actors,
  });
  /** Reused each call: the pose is read a few times a second, so no per-call allocation worth noticing. */
  const camNow: CamPose = { position: [0, 0, 0], yaw: 0, pitch: 0, roll: 0 };
  let camWritten: CamPose | undefined;
  const camWriteTracker = new CamWriteTracker();
  /** Writes `cam` (the feet pose, camUrl.ts) after the camera settles, crosses its content threshold, or is forced. */
  function syncCamUrl(force = false): void {
    const { body, input, roll } = hooks;
    for (let i = 0; i < 3; i++) {
      camNow.position[i] = body.pos[i]! * metresPerBlock;
    }
    camNow.yaw = input.yaw;
    camNow.pitch = input.pitch;
    camNow.roll = roll();
    const now = performance.now();
    if (!camWriteTracker.writeDue({ last: camWritten, next: camNow, realMs: now, tuning: camUrlTuning, force })) {
      return;
    }
    camWritten = { ...camNow, position: [...camNow.position] as Vec3 };
    const { query, hash } = pageUrl();
    replacePageUrl(query, { ...hash, cam: camValue(camNow) });
  }
  // Pausing (the pointer lock is lost) is when the operator reaches for the address bar.
  document.addEventListener('pointerlockchange', () => syncCamUrl(true));
  // MenuPointer routes the wheel to the pane under the cursor, including this panel.
  const actions = createDebugActions({
    hooks,
    actorTypes: hooks.engine.registry.actors.values(),
    impactLaser: hooks.impactLaser,
    interactionRay: {
      enabled: () => interactionRayEnabled,
      toggle: () => {
        interactionRayEnabled = !interactionRayEnabled;
      },
    },
    shadowRedraws: {
      enabled: () => shadowRedrawsOpen,
      toggle: () => {
        shadowRedrawsOpen = !shadowRedrawsOpen;
      },
      phase: () => shadowRedraws?.phase,
      cyclePhase: () => shadowRedraws?.cyclePhase(),
    },
    measureFixtureShadows: fixtureShadowMeasurement(
      hooks,
      shadowRedraws,
      {
        get: () => gameFrozen,
        set: (value) => {
          gameFrozen = value;
        },
      },
      {
        download: (json) => downloadJson('skelly-fixture-shadows.json', json),
        address: () => ({ build: getBuildRevision(), url: pageHref(location.href, pageUrl().query, pageUrl().hash) }),
      },
    ),
    exportInputReplay,
    restartInputReplay,
    chooseInputReplay,
    look,
    driveSpike,
    build,
    spawnMenu,
    toggleSpawn,
    takeApartTarget: hooks.takeApartTarget,
    isNoclip: () => noclip,
    toggleNoclip: () => {
      noclip = !noclip;
    },
    shamblerCount: () => shamblerCount,
    isAimEnabled: () => aimEnabled,
    toggleAim: () => {
      aimEnabled = !aimEnabled;
      if (!aimEnabled) {
        aimOverlay.update(undefined);
        if (aimReadout) {
          render(aimReadoutTemplate(''), aimReadout);
        }
      }
    },
    isFrozen: () => hooks.actors()?.isFrozen ?? false,
    toggleFrozen: () => {
      const actors = hooks.actors();
      actors?.setFrozen(!actors.isFrozen);
    },
    isGameFrozen: () => gameFrozen,
    toggleGameFrozen: () => {
      gameFrozen = !gameFrozen;
    },
    spawnShambler: (count) => {
      const actors = hooks.actors();
      const placed = actors ? spawnShamblers(spawnContext(actors), count) : 0;
      spawnStatus = `Placed ${placed} of ${count}`;
      if (placed > 0) {
        hooks.showNotice(placed === 1 ? 'A shambler is approaching' : `${placed} shamblers are approaching`);
      }
    },
    spawnActor: (typeId, count) => {
      const actors = hooks.actors();
      const placed = actors ? spawnActorType(spawnContext(actors), { typeId, count }) : 0;
      spawnStatus = `Placed ${placed} of ${count}`;
      if (placed > 0) {
        const name = hooks.engine.registry.actors.get(typeId)?.name ?? typeId;
        hooks.showNotice(
          placed === 1 ? `A ${name.toLowerCase()} is approaching` : `${placed} ${name.toLowerCase()}s are approaching`,
        );
      }
    },
  });
  function viewState(action: Action): string {
    if (!action.state) {
      return '';
    }
    return action.state() ? 'ON' : 'OFF';
  }
  function runRowAction(run: () => void): void {
    run();
    syncLookUrl();
    shellKey = '';
    drawShell();
  }
  function actionViews(): ActionView[] {
    return actions
      .filter((action) => !action.step || action.id === action.step.ids[0])
      .map((action) => ({
        id: action.id,
        key: action.key,
        label:
          action.id === 'debug.spawn-actors'
            ? `Spawn ${shamblerCount} ${shamblerCount === 1 ? 'shambler' : 'shamblers'}`
            : action.label,
        description: action.description,
        value: action.detail?.() ?? '',
        increase: action.step
          ? {
              id: action.step.ids[1],
              key: boundActionKey(inputBindings, action.step.ids[1]),
              run: () => runRowAction(() => action.step!.run(1)),
            }
          : undefined,
        state: viewState(action),
        run: () => runRowAction(action.run),
      }));
  }
  function toggleGroup(id: GroupId): void {
    if (!closedGroups.delete(id)) {
      closedGroups.add(id);
    }
    writeClosedGroups(closedGroups);
    shellKey = '';
    drawShell();
  }
  function groupViews(extras: ReadonlySet<GroupId>, all: readonly ActionView[]): GroupView[] {
    const views = new Map(all.map((view) => [view.id, view]));
    const toView = ({
      def,
      actions: inGroup,
      children,
    }: ReturnType<typeof actionsByGroup<Action>>[number]): GroupView => ({
      id: def.id,
      title: def.title,
      headerReadout: def.headerReadout,
      open: !closedGroups.has(def.id),
      actions: inGroup.flatMap((action) => {
        const view = views.get(action.id);
        return view ? [view] : [];
      }),
      children: children.map(toView),
      toggle: () => toggleGroup(def.id),
    });
    return actionsByGroup(actions, extras, Boolean(hooks.engine.renderer)).map(toView);
  }
  function updateAxisGizmo(): void {
    axisAnimation = undefined;
    if (!axesVisible) {
      return;
    }
    const camera = hooks.engine.camera.quaternion;
    cameraQuaternion = [camera.x, camera.y, camera.z, camera.w];
    const canvas = host.querySelector<HTMLCanvasElement>('#debug-axis-gizmo');
    if (canvas && !canvas.hidden) {
      paintAxisGizmo(canvas, cameraQuaternion);
    }
    axisAnimation = requestAnimationFrame(updateAxisGizmo);
  }
  function drawAxisGizmo(): void {
    const root = host.querySelector<HTMLElement>('#debug-axis-gizmo-root');
    if (root) {
      render(axisGizmoTemplate(axesVisible, targetRangeText), root);
      const canvas = root.querySelector<HTMLCanvasElement>('#debug-axis-gizmo');
      if (canvas && axesVisible) {
        paintAxisGizmo(canvas, cameraQuaternion);
      }
    }
    if (axesVisible && axisAnimation === undefined) {
      axisAnimation = requestAnimationFrame(updateAxisGizmo);
    } else if (!axesVisible && axisAnimation !== undefined) {
      cancelAnimationFrame(axisAnimation);
      axisAnimation = undefined;
    }
  }
  let nextShotTargetRangeUpdate = Number.NEGATIVE_INFINITY;
  function updateShotTargetRange(now: number): void {
    if (now < nextShotTargetRangeUpdate) {
      return;
    }
    nextShotTargetRangeUpdate = now + 400;
    const ray = crosshairRay;
    const { engine } = hooks;
    const rangeBlocks = firearmsCombatTuning(engine.registry).shotTraceRangeBlocks;
    const target = ray?.active
      ? crosshairTarget(
          {
            world: engine.simulationWorld,
            registry: engine.registry,
            entities: engine.entities,
            isSolid: hooks.solidity.rayCells,
            blockSize: engine.config.scale.blockSize,
          },
          ray.eye,
          ray.dir,
          rangeBlocks,
        )
      : undefined;
    const actors = hooks.actors();
    const aimTarget =
      ray?.active && actors
        ? firearmBoreTarget({
            eye: ray.eye,
            direction: ray.dir,
            surface: target,
            actors,
            blockSize: engine.config.scale.blockSize,
            rangeBlocks,
            weapon: unarmedMeleeWeapon(engine.registry.meleeClasses),
          })
        : undefined;
    const distanceMetres = aimTarget?.distanceMetres ?? target?.distanceMetres;
    targetRangeText = distanceMetres === undefined ? '' : `Target range: ${distanceMetres.toFixed(1)} m`;
  }
  async function exportInputReplay(): Promise<void> {
    replayStatus = 'Preparing replay export';
    shellKey = '';
    drawShell();
    try {
      const file = replayFile(await hooks.inputReplay.export(), new Date());
      if (replayDownload) {
        URL.revokeObjectURL(replayDownload.url);
      }
      replayDownload = { url: URL.createObjectURL(file.blob), name: file.name };
      replayStatus = `Replay ready to download · ${file.blob.size} bytes`;
      shellKey = '';
      drawShell();
    } catch (error) {
      replayStatus = error instanceof Error ? error.message : String(error);
      shellKey = '';
      drawShell();
    }
  }

  function restartInputReplay(): void {
    replayStatus = hooks.inputReplay.restart() ?? '';
    shellKey = '';
    drawShell();
  }

  function chooseInputReplay(): void {
    host.querySelector<HTMLInputElement>('#input-replay-file')?.click();
  }

  /**
   * Asks for a JSON file through the panel's file field; a cancelled pick settles with none. The listener is added
   * here rather than in the template because the template checker does not know the field's `cancel` event.
   */
  function chooseJson(): Promise<string | undefined> {
    settleJsonChoice(undefined);
    return new Promise((resolve) => {
      jsonChoice = resolve;
      const field = host.querySelector<HTMLInputElement>('#debug-json-file');
      field?.addEventListener('cancel', () => settleJsonChoice(undefined), { once: true });
      field?.click();
    });
  }

  function settleJsonChoice(file: File | undefined): void {
    const settle = jsonChoice;
    jsonChoice = undefined;
    settle?.(file?.text());
  }

  async function importInputReplay(file: File): Promise<void> {
    if (file.size > INPUT_REPLAY_MAX_BYTES) {
      replayStatus = 'Replay file exceeds the supported size';
      shellKey = '';
      drawShell();
      return;
    }
    try {
      hooks.inputReplay.import(new Uint8Array(await file.arrayBuffer()));
      replayStatus = 'Replay staged · restarting into playback';
    } catch (error) {
      replayStatus = error instanceof Error ? error.message : String(error);
      shellKey = '';
      drawShell();
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Shell rendering keeps UI wiring and readout refresh together.
  function drawShell(): void {
    const views = actionViews();
    const firearmsSkillZeroHandling = hooks.firearmsSkillZeroHandling();
    const firearmsSkillZeroTarget = hooks.firearmsSkillZeroTarget();
    const inputReplayState = hooks.inputReplay.state();
    const attributes = attributeRows();
    const key = JSON.stringify([
      panelOpen,
      f3Open,
      attributes,
      attributeStatus,
      clockFeedback,
      revealActors,
      snapshotStatus,
      keyTraceEnabled,
      spawnMenu.isOpen,
      shamblerCount,
      spawnStatus,
      axesVisible,
      crosshairVisible,
      copyStatus,
      firearmsSkillZeroTarget,
      firearmsSkillZeroHandling,
      replayStatus,
      inputReplayState,
      [...closedGroups],
      views.map((view) => [view.label, view.state, view.value]),
    ]);
    if (key !== shellKey) {
      shellKey = key;
      render(
        panelTemplate({
          labelForAction,
          open: panelOpen,
          groups: (extras) => groupViews(extras, views),
          gameFrozen,
          spawnOpen: spawnMenu.isOpen,
          shamblerCount,
          spawnStatus,
          lastHitText: performance.now() < lastHitUntil ? lastHitText : '',
          setShamblerCount: changeShamblerCount,
          setTimeOfDay: changeTime,
          attributeRows: attributes,
          changeAttribute,
          attributeStatus,
          clockFeedback,
          snapshotStatus,
          snapshotCopyStatus,
          revealActors,
          toggleReveal: () => {
            revealActors = !revealActors;
            hooks.revealActors(revealActors);
            shellKey = '';
            drawShell();
          },
          measureSnapshot: () => {
            snapshotStatus = snapshotMeasurementStatus(hooks.measureSnapshot());
            shellKey = '';
            drawShell();
          },
          keyTraceEnabled,
          toggleKeyTrace: () => {
            if (!hooks.engine.config.debug) {
              return;
            }
            keyTraceEnabled = !keyTraceEnabled;
            if (keyTraceEnabled) {
              keyTrace.clear();
            }
            keyboardInput.trace = keyTraceEnabled ? keyTrace.record : undefined;
            shellKey = '';
            drawShell();
          },
          exportKeyTrace: () => {
            downloadJson('skelly-key-trace.json', keyTrace.export());
          },
          copySnapshotResult: async () => {
            const resultLine = host.querySelector<HTMLElement>('#snapshot-measurement-result');
            if (!resultLine || snapshotStatus === '') {
              return;
            }
            const fallbackHost = resultLine.parentElement;
            if (fallbackHost) {
              const copied = await copyTextOrSelect(snapshotStatus, globalThis.navigator.clipboard, fallbackHost);
              snapshotCopyStatus = copied ? 'Snapshot copied' : COPY_BLOCKED_STATUS;
              shellKey = '';
              drawShell();
            }
          },
          exportMetrics: hooks.exportMetrics,
          toggleOpen: togglePanel,
          dumpLook,
          download,
          axesVisible,
          toggleAxes: () => {
            axesVisible = !axesVisible;
            shellKey = '';
            drawShell();
          },
          copyViewLink,
          copyStatus,
          inputReplayStatus: replayStatus || hooks.inputReplay.status(),
          inputReplayState,
          importInputReplay,
          replayDownload,
          settleJsonChoice,
          firearmsSkillZeroHandling,
          firearmsSkillZeroTarget,
          crosshairVisible,
          changeFirearmsSkillZeroEffect: (shotKind, field, value) => {
            const current = hooks.firearmsSkillZeroHandling();
            hooks.setFirearmsSkillZeroHandling({
              ...current,
              [shotKind]: { ...current[shotKind], [field]: value },
            });
            shellKey = '';
            drawShell();
          },
          copyFirearmsSkillZeroHandling: async () => {
            const values = JSON.stringify(hooks.firearmsSkillZeroHandling(), null, 2);
            const fallbackHost = host
              .querySelector<HTMLElement>('#copy-firearms-skill-tuning')
              ?.closest<HTMLElement>('.debug-firearms-skill-tuning');
            if (!fallbackHost) {
              return;
            }
            const copied = await copyTextOrSelect(values, globalThis.navigator.clipboard, fallbackHost);
            firearmsSkillCopyStatus = copied ? 'Values copied' : COPY_BLOCKED_STATUS;
            shellKey = '';
            drawShell();
          },
          firearmsSkillCopyStatus,
          weatheringState: look.weatheringState,
          weatheringProfiles: look.weatheringProfileOptions,
          selectWeatheringProfile,
          changeWeatheringNumber,
          changeWeatheringColor,
          copyWeatheringValues,
          weatheringCopyStatus,
          clockInputValue: formatClock(requireDayCycle(hooks.engine.registry).defaultStartGameTimeOfDay).slice(-5),
        }),
        host,
      );
      const kitRoot = host.querySelector<HTMLElement>('#debug-kit-root');
      if (kitRoot) {
        kitOverlay.mount(kitRoot);
      }
      build.setHotbar(host.querySelector<HTMLElement>('#hotbar')!);
      spawnMenu.setRoot(host.querySelector<HTMLElement>('#spawn')!);
      aimReadout = host.querySelector<HTMLElement>('#debug-aim-readout');
      lookReadout = host.querySelector<HTMLElement>('#debug-look-readout');
      mouseReadout = host.querySelector<HTMLElement>('#debug-mouse-readout');
      if (mouseReadout) {
        render(aimReadoutTemplate(mouseText), mouseReadout);
      }
    }
    const gunPoseRoot = host.querySelector<HTMLElement>('#debug-gun-pose-readout');
    if (gunPoseRoot) {
      const pose = GUN_POSES.find(({ mode }) => mode === hooks.gunPose.mode());
      render(aimReadoutTemplate(pose ? `Gun pose: ${pose.label}` : ''), gunPoseRoot);
    }
    const driveRoot = host.querySelector<HTMLElement>('#debug-drive-readout');
    if (driveRoot) {
      render(aimReadoutTemplate(driveSpike.readout() ?? ''), driveRoot);
    }
    const shadowText = shadows
      ? `${shadowReadoutText(look.shadowState, shadows.sunStrength, shadows.casters)}\nitem shadows: CPU ${shadows.itemStats.cpuRealMs.toFixed(2)} ms · ${shadows.itemStats.faces} faces · ${shadows.itemStats.active} active · ${shadows.itemStats.culled} culled · ${shadows.itemStats.redraws.reduce((sum, drawn) => sum + drawn, 0)} drawn\ncapsules per light: ${Array.from(hooks.capsuleShadows?.counts.value ?? []).join(', ')} · fixtures ${hooks.capsuleShadows?.fixtures ? 'on' : 'off'} · GPU ${hooks.engine.mood?.gpuFrameRealMs?.toFixed(2) ?? 'unavailable'} ms`
      : '3D rendering unavailable (render-free mode)';
    const fps = host.querySelector<HTMLElement>('[data-debug-header-readout="fps"]');
    const fpsText = `${readout.fps.toFixed(0)} fps`;
    if (fps && fps.textContent !== fpsText) {
      render(fpsText, fps);
    }
    const root = host.querySelector<HTMLElement>('#debug-readout');
    if (root) {
      render(readoutTemplate(readout, shadowText), root);
    }
    const uiRoot = host.querySelector<HTMLElement>('#debug-ui-root');
    if (uiRoot) {
      uiRoot.dataset.meshing = readout.meshingDone ? 'done' : 'pending';
    }
    drawAxisGizmo();
    const soundRoot = host.querySelector<HTMLElement>('#debug-sound-log-root');
    if (soundRoot) {
      render(soundLogTemplate(readout), soundRoot);
    }
    const f3Root = host.querySelector<HTMLElement>('#f3-overlay-root');
    if (f3Root) {
      render(f3OverlayTemplate(readout, f3Open, hooks.input.yaw, hooks.input.pitch), f3Root);
    }
    drawShadowRedraws();
    drawSmokeTimings();
    drawActorPoseTrace();
  }
  async function copyViewLink(): Promise<void> {
    syncCamUrl(true);
    const fallbackHost = host.querySelector<HTMLElement>('#copy-view-link')?.closest<HTMLElement>('.debug-readout');
    if (!fallbackHost) {
      return;
    }
    const copied = await copyTextOrSelect(location.href, globalThis.navigator.clipboard, fallbackHost);
    copyStatus = copied ? 'View link copied' : COPY_BLOCKED_STATUS;
    shellKey = '';
    drawShell();
  }
  function dumpLook(): void {
    const { config } = hooks.engine;
    const metres = config.scale.blockSize;
    const now = new Date();
    const address = lookAddress();
    const cam = camValue({
      position: hooks.body.pos.map((v) => v * metres) as Vec3,
      yaw: hooks.input.yaw,
      pitch: hooks.input.pitch,
      roll: hooks.roll(),
    });
    const dump = lookDump({
      toneMapping: look.toneMappingName,
      exposure: look.exposure,
      srgbBlockColours: look.linearColors,
      surfacePatterns: look.patterns,
      wideOcclusion: look.occlusion,
      mood: look.moodState,
      bloomClip: look.bloomClip,
      weather: look.weatherState,
      torch: look.torch,
      shadows: look.shadowState,
      performance: {
        fps: readout.fps,
        frame: readout.frame,
        work: readout.work,
        drawSubmission: readout.drawSubmission,
      },
      gameTime: formatClock(hooks.sim.calendar),
      site: config.site,
      seed: config.seed,
      viewRadiusM: config.radiusM,
      blockSizeM: metres,
      positionM: hooks.body.pos.map((v) => v * metres) as Vec3,
      yawRad: hooks.input.yaw,
      pitchRad: hooks.input.pitch,
      buildRevision: getBuildRevision(),
      rollRad: hooks.roll(),
      url: pageHref(location.href, address.query, { ...address.hash, cam }),
      now,
    });
    downloadJson(lookDumpFilename(now), JSON.stringify(dump, null, 2));
  }
  /** Blob link rendered by the panel template, clicked, then dropped again. */
  function downloadJson(name: string, json: string): void {
    download = { url: URL.createObjectURL(new Blob([json], { type: 'application/json' })), name };
    shellKey = '';
    drawShell();
    host.querySelector<HTMLAnchorElement>('#debug-download')?.click();
    URL.revokeObjectURL(download.url);
    download = undefined;
    shellKey = '';
    drawShell();
  }
  function drawSmokeTimings(): void {
    const progressRoot = host.querySelector<HTMLElement>('#smoke-progress-root');
    if (progressRoot) {
      render(
        html`<div class="debug-marker debug-smoke-progress" role="status" ?hidden=${!smokeRun?.running}>${smokeRun?.progress}</div>`,
        progressRoot,
      );
    }
    const root = host.querySelector<HTMLElement>('#smoke-timings-root');
    const smoke = hooks.engine.mood?.smoke;
    if (!(root && smoke && smokeRun)) {
      return;
    }
    const timings = smoke.timings();
    const p95 = (values: readonly number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted.length > 0 ? sorted[Math.ceil(sorted.length * 0.95) - 1]!.toFixed(2) : 'unavailable';
    };
    render(
      html`<details><summary>Smoke pass</summary>
      ${
        smokeRun.eligible
          ? html`<button type="button" data-smoke-comparison @click=${() => {
              if (smokeRun!.running) {
                smokeRun!.stop();
              } else {
                smokeRun!.start();
              }
              drawSmokeTimings();
            }}>${smokeRun.running ? 'Stop comparison' : 'Run smoke comparison'}</button>
      <div role="status">${smokeRun.progress}</div>
      <div>Each start measures its own vertical rate. Run the other start for the other rate.
        The route freezes other simulation and restores the captured smoke after each phase.
        Escape or Stop cancels and exports partial samples.</div>`
          : nothing
      }
      <fieldset ?disabled=${smokeRun.running}>
      <label><input type="checkbox" .checked=${smoke.debug}
        @change=${() => {
          smoke.debug = !smoke.debug;
          drawSmokeTimings();
        }}>Record timings</label>
      ${(['billboards', 'march'] as const).map(
        (path) =>
          html`<button type="button" @click=${() => {
            smoke.setPath(path);
            drawSmokeTimings();
          }}>${path}</button>`,
      )}
      <div>Path ${smoke.path}; march resolution ${smoke.resolution}</div>
      ${(['billboards', 'march'] as const).map((path) => {
        const rows = timings.frames.filter((row) => row.path === path);
        return html`<div>${path}: ${rows.length} frames;
          frame interval p95 ${p95(rows.flatMap((row) => (row.frameRealMs === null ? [] : [row.frameRealMs])))} ms;
          GPU frame p95 ${p95(rows.flatMap((row) => (row.gpuRealMs === undefined ? [] : [row.gpuRealMs])))} ms;
          CPU draw p95 ${p95(rows.map((row) => row.cpuRealMs))} ms</div>`;
      })}
      ${[
        { resolution: 1, label: 'Full' },
        { resolution: 0.5, label: 'Half' },
        { resolution: 0.25, label: 'Quarter' },
      ].map(
        ({ resolution, label }) =>
          html`<button type="button" @click=${() => {
            smoke.resolution = resolution;
            drawSmokeTimings();
          }}>${label}</button>`,
      )}
      <button type="button" @click=${() => {
        smoke.clearTimings();
        drawSmokeTimings();
      }}>Clear timings</button>
      <button type="button" @click=${() =>
        downloadJson(
          'skelly-smoke-timings.json',
          JSON.stringify(
            {
              build: getBuildRevision(),
              url: location.href,
              path: smoke.path,
              resolution: smoke.resolution,
              renderer: hooks.engine.renderer?.getContext().getParameter(hooks.engine.renderer.getContext().VERSION),
              ...smoke.timings(),
            },
            null,
            2,
          ),
        )}>Export timings</button>
      </fieldset>
      <div>Recording holds adaptive render scale. Frame intervals include the whole game frame;
        GPU queries cover the whole draw, including hands and post effects. CPU draw time is submission only.
        GPU unavailable means timer queries are unsupported or busy. Switch paths without clearing;
        one export retains a bounded sample window for each path. The first interval after a switch is omitted.</div>
    </details>`,
      root,
    );
  }
  function shadowRedrawsExport(recorder: ShadowRedrawRecorder): string {
    const { query, hash } = lookAddress();
    return JSON.stringify(recorder.export({ build: getBuildRevision(), url: pageHref(location.href, query, hash) }));
  }
  function drawShadowRedraws(): void {
    const root = host.querySelector<HTMLElement>('#shadow-redraws-root');
    if (!root) {
      return;
    }
    render(
      shadowRedraws && shadowRedrawsOpen
        ? shadowRedrawsTemplate({
            measureScratch: shadowRedraws.measureScratch,
            toggleScratch: () => {
              shadowRedraws.toggleScratch();
              drawShell();
            },
            counts: shadowRedraws.counts(),
            thresholds: sunShadowTuning.redraw,
            phase: shadowRedraws.phase,
            phaseKey: labelForAction('debug.shadow-phase-cycle'),
            status: shadowRedrawsStatus,
            cyclePhase: () => {
              shadowRedraws.cyclePhase();
              drawShell();
            },
            copy: () => copyShadowRedraws(shadowRedraws, root),
            download: () =>
              downloadJson(
                `skelly-shadow-redraws-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.json`,
                shadowRedrawsExport(shadowRedraws),
              ),
          })
        : nothing,
      root,
    );
  }
  function drawActorPoseTrace(): void {
    const root = host.querySelector<HTMLElement>('#actor-pose-trace-root');
    if (!root) {
      return;
    }
    const visible = Boolean(actorPoseTrace && (actorPoseTrace.enabled || actorPoseTrace.frameCount > 0 || panelOpen));
    root.hidden = !visible;
    render(
      visible && actorPoseTrace
        ? actorPoseTraceTemplate({
            enabled: actorPoseTrace.enabled,
            frames: actorPoseTrace.frameCount,
            toggle: () => {
              actorPoseTrace.toggle();
              drawShell();
            },
            download: () => {
              const { query, hash } = lookAddress();
              downloadJson(
                `skelly-actor-pose-trace-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.json`,
                JSON.stringify(
                  actorPoseTrace.export({
                    build: getBuildRevision(),
                    url: pageHref(location.href, query, hash),
                    start: hooks.engine.config.startId,
                    seed: hooks.engine.config.seed,
                  }),
                ),
              );
            },
          })
        : nothing,
      root,
    );
  }

  async function copyShadowRedraws(recorder: ShadowRedrawRecorder, fallbackHost: HTMLElement): Promise<void> {
    const copied = await copyTextOrSelect(shadowRedrawsExport(recorder), globalThis.navigator.clipboard, fallbackHost);
    shadowRedrawsStatus = copied ? 'JSON copied' : COPY_BLOCKED_STATUS;
    drawShell();
  }
  function changeShamblerCount(count: number): void {
    shamblerCount = writeShamblerCount(count);
    spawnStatus = '';
    shellKey = '';
    drawShell();
  }
  function attributeRows(): AttributeRow[] {
    return [...hooks.engine.registry.attributes.values()].map(({ id, name }) => ({
      id,
      name,
      value: hooks.character.attributes[id]!,
    }));
  }
  function changeTime(entered: string): boolean {
    const parsedGameSeconds = parseTimeOfDay(entered);
    const accepted = parsedGameSeconds !== undefined;
    if (accepted) {
      hooks.setTimeOfDay(Math.floor(parsedGameSeconds / SECONDS_PER_HOUR), (parsedGameSeconds % SECONDS_PER_HOUR) / 60);
    }
    clockFeedback = accepted
      ? `Time set to ${entered}`
      : `Time unchanged: ${entered || 'empty'} is not HH:MM (${formatClock(0).slice(-5)}–${formatClock(SECONDS_PER_DAY - 1).slice(-5)}).`;
    shellKey = '';
    drawShell();
    return accepted;
  }
  function changeAttribute(id: string, entered: string): number {
    const accepted = entered.trim() !== '' && hooks.setAttribute(id, Number(entered));
    const name = hooks.engine.registry.attributes.get(id)?.name ?? id;
    const value = hooks.character.attributes[id]!;
    attributeStatus = accepted ? `${name} set to ${value}` : `${name} kept at ${value}; ${entered || 'empty'} refused`;
    shellKey = '';
    drawShell();
    return value;
  }
  function toggleMenu(menu: 'panel' | 'spawn'): void {
    const open = menu === 'panel' ? panelOpen : spawnMenu.isOpen;
    if (!(open || hooks.admitMenu())) {
      return;
    }
    if (menu === 'panel') {
      panelOpen = !open;
    } else if (open) {
      spawnMenu.close();
    } else {
      panelOpen = false;
      spawnMenu.open();
    }
    drawShell();
  }
  function togglePanel(): void {
    toggleMenu('panel');
  }
  function toggleSpawn(): void {
    toggleMenu('spawn');
  }
  function noticeRepairRefusal(): void {
    if (crosshairRay?.active) {
      const reason = build.repair(crosshairRay.eye, crosshairRay.dir);
      if (reason) {
        hooks.showNotice(reason);
      }
    }
  }
  function noticeTakeApartRefusal(): void {
    if (crosshairRay?.active) {
      const reason = build.takeApart(crosshairRay.eye, crosshairRay.dir);
      if (reason) {
        hooks.showNotice(reason);
      }
    }
  }
  function handleBuildAction(action: string): boolean | undefined {
    if (action.startsWith('debug.build-slot.')) {
      return build.selectSlot(Number(action.slice('debug.build-slot.'.length)) - 1);
    }
    if (action === 'debug.repair-cell') {
      noticeRepairRefusal();
      return true;
    }
    if (action === 'debug.take-apart-cell') {
      noticeTakeApartRefusal();
      return true;
    }
    return handleBuildTerrainAction(action);
  }
  function handleBuildTerrainAction(action: string): boolean | undefined {
    if (!['debug.build-damage', 'debug.build-destroy', 'debug.build-ignite'].includes(action)) {
      return undefined;
    }
    if (crosshairRay?.active) {
      if (action === 'debug.build-ignite') {
        build.ignite(crosshairRay.eye, crosshairRay.dir);
      } else {
        build.strike(action === 'debug.build-damage' ? 'step' : 'destroy', crosshairRay.eye, crosshairRay.dir);
      }
    }
    return true;
  }
  function handleAction(action: string): boolean {
    if (action === 'debug.performance-toggle') {
      f3Open = !f3Open;
      drawShell();
      return true;
    }
    if (action === 'debug.panel-toggle') {
      togglePanel();
      return true;
    }
    if (action.startsWith('spawn.')) {
      spawnMenu.handleAction(action);
      drawShell();
      return true;
    }
    if (driveSpike.handleAction(action)) {
      return true;
    }
    const built = handleBuildAction(action);
    if (built !== undefined) {
      return built;
    }
    if (!dispatchDebugAction(actions, action)) {
      return false;
    }
    syncLookUrl();
    shellKey = '';
    drawShell();
    return true;
  }
  inputBindings.subscribe(() => {
    shellKey = '';
    drawShell();
  });
  const runtime: DebugRuntime = {
    setCrosshairVisible(visible: boolean) {
      if (crosshairVisible === visible) {
        return;
      }
      crosshairVisible = visible;
      shellKey = '';
      drawShell();
    },
    get aimEnabled() {
      return aimEnabled;
    },
    updateAim(aim: ActorAim | undefined) {
      actorAimShown = aimEnabled && aim !== undefined;
      aimOverlay.update(aimEnabled ? aim : undefined);
      if (aimReadout) {
        const equipment = outfitReadout(aim, hooks);
        render(
          aimReadoutTemplate(
            aimEnabled && aim
              ? `${aim.region} ${aim.health}/${aim.maxHealth} · ${aim.distanceMetres.toFixed(2)} m / reach ${aim.reachMetres.toFixed(2)} m${equipment}`
              : '',
          ),
          aimReadout,
        );
      }
      if (lastHitText && performance.now() >= lastHitUntil) {
        lastHitText = '';
        shellKey = '';
        drawShell();
      }
    },
    updateLookedAt(eye: Vec3, dir: Vec3, active: boolean) {
      crosshairRay = { eye: [...eye], dir: [...dir], active };
      if (lookReadout) {
        const { engine } = hooks;
        const text =
          active && !actorAimShown
            ? describeLookedAt(
                {
                  world: engine.simulationWorld,
                  registry: engine.registry,
                  entities: engine.entities,
                  isSolid: hooks.solidity.rayCells,
                  smokeClear: hooks.solidity.smokeClear,
                  blockSize: engine.config.scale.blockSize,
                },
                eye,
                dir,
              )
            : '';
        render(aimReadoutTemplate(text), lookReadout);
        positionLookedAtReadout(lookReadout);
      }
    },
    recordMeleeResult(result: MeleeResult) {
      lastHitText = formatMeleeResult(result);
      lastHitUntil = performance.now() + 3000;
      shellKey = '';
      drawShell();
    },
    get menuOpen() {
      return panelOpen || spawnMenu.isOpen;
    },
    get buildOn() {
      return build.on;
    },
    get noclip() {
      return noclip;
    },
    get spectatorCamera() {
      return hooks.spectatorCamera.enabled();
    },
    get detachedView() {
      return driveSpike.view;
    },
    lookDetached: driveSpike.look,
    get perceptionLabels() {
      return hooks.perceptionLabels.enabled();
    },
    get frozen() {
      return gameFrozen;
    },
    get spawnOpen() {
      return spawnMenu.isOpen;
    },
    get revealActors() {
      return revealActors;
    },
    handleAction,
    cancelMeasurement() {
      if (!smokeRun?.running) {
        return false;
      }
      smokeRun.stop();
      drawSmokeTimings();
      return true;
    },
    closeMenus() {
      panelOpen = false;
      spawnMenu.close();
      drawShell();
    },
    target: (eye, dir, active) => build.target(eye, dir, active),
    get interactionRayEnabled() {
      return interactionRayEnabled;
    },
    drawInteractionRay({ origin, direction, reachMetres, frame, interactionDistanceBlocks }) {
      if (!(transientDraw.enabled && interactionRayEnabled)) {
        return;
      }
      const opaqueHit = raycast(
        origin,
        direction,
        reachMetres / metresPerBlock,
        (x, y, z) => hooks.solidity.rayCells(x, y, z) || hooks.solidity.isOpaque(x, y, z),
      );
      const opaqueDistance = opaqueHit?.distance;
      const distanceBlocks = Math.min(
        reachMetres / metresPerBlock,
        opaqueDistance ?? Number.POSITIVE_INFINITY,
        interactionDistanceBlocks ?? Number.POSITIVE_INFINITY,
      );
      const distanceMetres = distanceBlocks * metresPerBlock;
      const start = origin.map((coordinate) => coordinate * metresPerBlock) as Vec3;
      const end = start.map((coordinate, axis) => coordinate + direction[axis]! * distanceMetres) as Vec3;
      transientDraw.line(start, end, frame);
      const marker = end.map((coordinate, axis) =>
        opaqueDistance !== undefined && opaqueDistance <= (interactionDistanceBlocks ?? Number.POSITIVE_INFINITY)
          ? coordinate + opaqueHit!.normal[axis]! * 0.09
          : coordinate - direction[axis]! * 0.09,
      ) as Vec3;
      transientDraw.point(marker, frame);
    },
    updateTransientDraw: (nowMs) => transientDraw.update(nowMs),
    frameDrawn: (now) => {
      if (smokeRun?.running) {
        smokeRun.frameDrawn();
        drawSmokeTimings();
      }
      updateDebugDetail(host);
      shadowRedraws?.frameDrawn(now);
      if (actorPoseTrace?.enabled) {
        actorPoseTrace.frameDrawn(now);
      }
    },
    advanceRagdollSweep,
    afterSimulationStep: driveSpike.advance,
    click: (button, eye, dir) => build.click(button, eye, dir),
    wheel: (delta) => build.wheel(delta),
    stepNoclip: (step: DebugNoclipStep) => stepNoclip(step, playerTuning(hooks.engine.registry)),
    update(next: DebugReadout) {
      readout = next;
      if (!smokeRun?.running) {
        syncCamUrl();
      }
      updateShotTargetRange(performance.now());
      drawShell();
    },
  };
  drawShell();
  return runtime;
};

function outfitReadout(aim: ActorAim | undefined, hooks: DebugHooks) {
  const actor = aim && hooks.actors()?.store.get(aim.id);
  const equipment = actor
    ? ` · outfit ${actor.outfit ?? 'none'} · carry ${actor.carry.map((item) => `${item.type}#${item.uid}`).join(', ') || 'none'} · worn ${
        Object.entries(actor.worn)
          .filter(([, item]) => item)
          .map(([slot, item]) => `${slot}:${item!.type}#${item!.uid}`)
          .join(', ') || 'none'
      }`
    : '';
  return equipment;
}
