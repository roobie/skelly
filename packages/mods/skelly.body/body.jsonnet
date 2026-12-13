// The player's body (`packages/deadvox/DESIGN.md`, "Character"). Fatigue is sleep debt: 100 is what a normal sleep clears.
local hurtLight = std.filter(function(sound) sound.id == 'player_hurt_light', (import 'body-sounds.jsonnet').sounds)[0];
local normalSleepGameHours = 8;
local normalSleep = 100 / normalSleepGameHours;
local responses(blunt, cut, pierce, acid) = {
  blunt: blunt, cut: cut, pierce: pierce, acid: acid,
  blast: blunt, fragment: pierce, breach: blunt, crush: blunt,
  // A burn eats skin and clothing as acid does.
  heat: acid,
};

{
  pools: [{
    id: 'stamina', name: 'Stamina', maximum: 100,
    recovery: { clock: 'sim', perSimSecond: 4 },
    depletionDelaySimSeconds: 5,
    conditions: { recovery: [{ input: 'anyCriticalNeed', curve: [{ at: 0, factor: 1 }, { at: 1, factor: 0.5 }] }] },
  }],
  body: [{
    id: 'player',
    sounds: {
      hurt: { light: hurtLight.id, heavy: 'player_hurt_heavy', heavyAtDamage: 15 },
      continuousDamage: { event: 'player_suffocate', minIntervalSimSeconds: hurtLight.minIntervalSimSeconds * 10 },
      strain: 'player_strain', landing: 'player_landing_hard',
      block: { full: 'player_block_full', partial: 'player_block_partial' },
      breath: { inhale: 'breath_inhale', exhale: 'breath_exhale', gasp: 'breath_gasp' },
    },
    capability: 'player',
    infectionOnsetGameHours: 2,
    antisepticWindowGameHours: 12,
    infectionChance: 0.5,
    knockoutSimSeconds: 20,
    knockoutRefusal: "I'm out cold",
    resources: { exertion: 'stamina' },
    exertion: { sprintPerSimSecond: 5, windedBelow: 10 },
    fragmentRegionHeights: { head: 0.85, torso: 0.45 },
    shockPerDamage: responses(2, 0, 0, 1),
    // Acid eats the outermost worn layer, so clothing is a consumable (`packages/deadvox/docs/acid-zombie.md`).
    outerWearMultiplier: responses(1, 1, 1, 4),
    // Footwear and gloves are each limb's last layer, so a blow meets them only on a bare limb.
    coverage: {
      head: ['head'],
      torso: ['vest', 'torso'],
      leftArm: ['torso', 'hands'],
      rightArm: ['torso', 'hands'],
      leftLeg: ['legs', 'feet'],
      rightLeg: ['legs', 'feet'],
    },
    touchFirst: { ground: 'feet', hand: 'hands', sole: 'feet' },
    sharpGround: { quietSimSeconds: 12, chance: 0.6, damage: 6, kind: 'cut', cause: 'broken glass', crunch: 'glass_crunch' },
    exposureRefusal: "You're burning",
    linger: { acid: { simSeconds: 5 } },
    landing: {
      safeSpeedMetresPerSimSecond: 6.8070,
      damagePerSquaredSpeed: 0.368196,
      damageSpread: { min: 0.2, max: 2 },
      kind: 'blunt',
      cause: 'a fall',
      regions: [
        { region: 'leftLeg', weight: 1 },
        { region: 'rightLeg', weight: 1 },
      ],
    },
    treatmentSimSeconds: 8,
    treatmentSpread: { min: 0.5, max: 1.5 },
    wakeShock: 10,
    bleeding: {
      refusal: "You're bleeding",
      blockCompressionAtLossPerSimSecond: 0,
      tiers: [
        {
          id: 'scratch',
          label: 'Scratch',
          warn: false,
          bloodLossPerSimSecond: 0.002,
          closeSimSeconds: 180,
          treatmentEffort: 1,
          minDamage: 0,
          chancePerDamage: responses(0.012, 0.05, 0.04, 0.006),
          drip: { rate: 0.2, size: 0.75 },
          pain: 1,
        },
        {
          id: 'moderate',
          label: 'Moderate bleeding',
          warn: true,
          notice: "You're bleeding moderately.",
          bloodLossPerSimSecond: 0.015,
          closeSimSeconds: 7200,
          treatmentEffort: 1,
          minDamage: 5,
          chancePerDamage: responses(0.004, 0.04, 0.05, 0.0025),
          drip: { rate: 1, size: 1 },
          pain: 5,
        },
        {
          id: 'heavy',
          label: 'Heavy bleeding',
          warn: true,
          notice: "You're bleeding heavily.",
          bloodLossPerSimSecond: 0.12,
          closeSimSeconds: 21600,
          treatmentEffort: 2,
          minDamage: 8,
          chancePerDamage: responses(0.0012, 0.02, 0.02, 0),
          drip: { rate: 2.5, size: 1.3 },
          pain: 10,
        },
        {
          id: 'arterial',
          label: 'Arterial bleeding',
          warn: true,
          notice: "You're bleeding from an artery.",
          bloodLossPerSimSecond: 1.67,
          closeSimSeconds: 86400,
          treatmentEffort: 4,
          minDamage: 12,
          regionFactor: { torso: 0.5 },
          chancePerDamage: responses(0.00025, 0.006, 0.004, 0),
          drip: { rate: 6, size: 1.6 },
          pain: 20,
        },
      ],
    },
    // Pain (`packages/deadvox/DESIGN.md`, "Pain") is open-ended. knockoutAt is its balance point, where felt pain is meant to knock out;
    // only shock knocks out, so nothing happens there yet. Tiers are shares of it.
    pain: {
      knockoutAt: 100,
      attributes: { knockoutAt: { grit: { exponent: 1 } } },
      // A bite or stab hurts a little more than a blow of the same damage; a burn hurts most.
      perDamage: responses(1.6, 2, 2, 3),
      regionWeight: { head: 1.5, torso: 1, leftArm: 1, rightArm: 1, leftLeg: 1, rightLeg: 1 },
      perRegionDamage: 0.5,
      infection: { early: 8, advanced: 20 },
      // A fresh hit's sting is mostly gone within a few real minutes.
      acuteFadePerSimSecond: 0.05,
      acuteFadeSharePerSimSecond: 0.01,
      aimSway: { perShare: 1.2, max: 1 },
      handlingSlowdown: { perShare: 0.6, max: 0.5 },
      tiers: [
        { id: 'mild', from: 0.1, desaturation: 0.1, pulseIntervalRealSeconds: 30 },
        { id: 'moderate', from: 0.3, notice: 'That really hurts.', desaturation: 0.2, pulseIntervalRealSeconds: 15 },
        { id: 'severe', from: 0.6, notice: "You're in a lot of pain.", desaturation: 0.35, pulseIntervalRealSeconds: 8 },
        { id: 'excruciating', from: 0.85, notice: 'The pain is unbearable.', desaturation: 0.5, pulseIntervalRealSeconds: 4 },
      ],
    },
    bloodRecoveryPerSimSecond: 0.002,
    shockRecoveryPerSimSecond: 0.1,
    advancedInfectionHealthLossPerSimSecond: 0.0005,
    needs: {
      spawn: { calories: 40, hydration: 35, fatigue: 70 },
      drainPerGameHour: { calories: 3, hydration: 5 },
      costPerStamina: { calories: 0.02, hydration: 0.01, fatigue: 0.02 },
      healthLossPerGameHour: { starving: 4, dehydrated: 8 },
      full: { kcal: 2500, ml: 2500 },
      critical: [
        { need: 'calories', below: 10, message: "You're starving" },
        { need: 'hydration', below: 10, message: "You're parched" },
        { need: 'fatigue', above: 90, message: "You're exhausted" },
      ],
      badlyHurt: { below: 25, message: "You're badly hurt" },
    },
    // Gains are provisional loudness tuning.
    heartbeat: {
      sounds: { slow: 'player_heartbeat_slow', fast: 'player_heartbeat_fast' },
      startStamina: 85,
      startHz: 1,
      exhaustedHz: 3,
      startGain: 0.12,
      exhaustedGain: 0.8,
    },
    fatigueRisePerGameHour: 4,
    // Resting clears a fixed share of a normal sleep, so sitting never beats sleeping.
    restFatigueRecoveryPerGameHour: normalSleep * 0.3,
    sleepFatigueRecoveryPerGameHour: normalSleep,
    sleepOnset: {
      minGameMinutes: 2,
      maxGameMinutes: 20,
      fatigueAtMinimum: 100,
    },
    // Sleeping rough (rest quality 0) clears this share of a normal sleep.
    roughSleepShare: 0.6,
    healthRecoveryPerGameHour: 2,
    // Too hungry or thirsty, you don't heal.
    healthRecoveryNeedsFloor: { calories: 25, hydration: 25 },
    // Too tired, you don't heal while awake; sleep heals at any fatigue, so asleep has no ceiling.
    healthRecoveryFatigueCeiling: { awake: 80 },
    sleepRecoveryFactor: 2,
    aimSwayPerDamage: 0.01,
    swingSlowdownPerDamage: 0.01,
    movementSlowdownPerDamage: 0.005,
    minimumMovementSpeed: 0.5,
  }],
}
