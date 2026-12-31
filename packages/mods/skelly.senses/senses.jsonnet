local crouch = {
  hearingRangeScale: 0.5,
  sightRangeScale: 0.5,
};

{
  senses: [
    {
      id: 'player', capability: 'player',
      // Holding the crouch key this long lies down instead of toggling crouch.
      crouchProneHoldRealSeconds: 0.5,
      standing: { hearingRangeScale: 1, sightRangeScale: 1 },
      crouch: crouch,
      // Hearing and sight copy crouch's until BR rules on lying down (#550).
      prone: {
        hearingRangeScale: crouch.hearingRangeScale,
        sightRangeScale: crouch.sightRangeScale,
      },
      wall: {
        hearingRangeScale: 0.5,
        gain: 0.55,
        cutoffHz: 1800,
        clearGain: 1,
        clearCutoffHz: 18000,
      },
      footsteps: {
        family: 'player',
        walkingStepMetres: 0.75,
        joggingStepMetres: 1.2,
        sprintingStepMetres: 1.6,
        hardLandingMetres: 2.5,
      },
      // Twice a second, the background tier's and the hordes' own cadence.
      engine: { listenSimSeconds: 0.5, renewMetres: 10, renewRadiusFactor: 1.5 },
      noiseLifetimeSimSeconds: 0.5,
      // The tiny end is pitched above the old law and the large end keeps its old-law pitch.
      actorVoice: {
        oldLawReferenceHeightMetres: 1.7,
        smallestAnchorMultiplier: 1.2,
        clampMultiplier: { min: 0.5, max: 1.3 },
      },
      light: {
        playerDaySightScale: 0,
        lureRangeScale: 0.5,
        throwMaxDistanceMetres: 16,
        throwChargeSimSeconds: 1.25,
        throwMinimumHoldSimSeconds: 0.3,
        throwStanceDropHoldRealSeconds: 0.5,
        wornLightToggleHoldRealSeconds: 0.5,
        renderedBeamLimit: 2,
        // Lights a room the size of the test-house garage, with its strip lights and lamp, all at once, so walking
        // around never swaps which fixture is dark. Each slot adds light work to every lit pixel.
        renderedFixtureLimit: 8,
        terrainFire: {
          color: '#ff6a00',
          intensity: 2,
          radiusMetres: 6,
          flame: { coreColor: '#fff1ae', heightMetres: 0.6, opacity: 0.8, radiusMetres: 0.2, tipColor: '#ff4a00' },
        },
        // Each item lamp slot casts a cube shadow and costs every frame whether lit or dark, so these are a budget.
        heldLamps: 2,
        droppedLamps: 2,
        capsuleShadow: { mobsPerLight: 2, capsulesPerMob: 11, emitterRadiusMetres: 0.08 },
        itemShadow: { faceSize: 256, bias: -0.0001, normalBiasMetres: 0.015, radius: 1, nearMetres: 0.02 },
        throwArmSpeedMetresPerRealSecond: 9,
        throwArmEnergyJoules: 60,
        groundLight: { senseHeightMetres: 0.075, renderLiftMetres: 0.4 },
        // Above the night sky, below dusk and a lantern held close.
        // nearFieldMetres stays low enough for lights to form pools, high enough to cap close-surface blowout.
        // Bound fixture uploads without shortening item-light discovery; keep wall edges block-sharp.
        illumination: {
          pointDecay: 1,
          nearFieldMetres: 1.3,
          readingThreshold: 0.6,
          reach: { cellBlocks: 1, rangeMetres: 12, viewRaysPerFrame: 2048, viewBuildWorkPerFrame: 16384 },
        },
      },
    },
  ],
}
