import type { LookDefaults, SunShadowTuning } from '@skelly/engine/look';

// A default look of the test's own, with every switch on and the tone mapper non-trivial, so the
// URL tests exercise both directions of each switch without depending on the content's look.
export const SUN_SHADOW_FIXTURE: SunShadowTuning = {
  defaultReachMetres: 20,
  debugReachMetres: [12, 20, 64],
  redraw: { positionTexels: 0.5, directionChordSquared: 1e-8, idleFrames: 2, meshFrames: 2 },
  redrawTrace: { windowFrames: 4, rowCap: 8 },
};

export const LOOK_FIXTURE: LookDefaults = {
  tone: 'auto',
  exposure: 3,
  srgb: true,
  patterns: true,
  vao: true,
  post: true,
  bloom: true,
  film: true,
  grade: 1,
  mapCover: { footprintMetres: 8, samplesPerAxis: 2, color: [40, 60, 40], strength: 0.8 },
  heightFog: { baseMetres: 11, scaleMetres: 9 },
  painCue: { pulseRiseRealSeconds: 0.1, pulseFallRealSeconds: 0.8, settleStretch: 1.5 },
  damageFeedback: {
    vignetteMax: 0.5,
    damageForFullStrength: 12,
    vignetteFadeRealSeconds: 0.7,
    rollPeakDegrees: 4,
    rollRiseRealSeconds: 0.04,
    rollSettleRealSeconds: 0.25,
  },
  mobActors: {
    poseTrace: { windowRealSeconds: 10, radiusMetres: 20 },
    corpseLieSimSeconds: 5,
    corpseSinkSimSeconds: 1,
    corpseSinkDepthMetres: 1,
    launchSpinRadiansPerSimSecond: 12,
    hearingGazeJitter: { yawDegrees: 3, pitchDegrees: 2, cyclesPerSimSecond: 0.4 },
  },
};
