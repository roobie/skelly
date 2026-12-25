// The player weighs what the player's built body does, so the figure and the climb load agree.
local body = import 'packages/skelly-assets/built/skelly.body/actors/player.1.body.json';
local doll = import 'doll.libsonnet';
{
  player: [{
    id: 'player',
    capability: 'player',
    halfWidth: 0.3,
    // The body collides as tall as the drawn head stands, so the head never pokes through a ceiling the body clears.
    height: doll.standingTop,
    bodyMassKg: body.bodyMassKg,
    // The simulation sees from where the drawn figure's eyes stand.
    eye: doll.standingHeight('eye_left'),
    chestEyeFraction: 0.62,
    walk: 1.8,
    jog: 4.3,
    sprint: 6.5,
    jump: 4.6761,
    gravityMetresPerSimSecondSquared: 9.81,
    reach: 4,
    debugBlockTool: { damageKind: 'blunt', ignitionStrength: 100, reachMetres: 8, stepDurabilityFraction: 0.25 },
    stepHeight: 0.5,
    walkableSlopeDegrees: 45,
    movement: { sidewaysSpeedScale: 0.7, backwardSpeedScale: 0.5 },
    lean: {
      offsetMetres: 0.1,
      rollDegrees: 12,
      enterSimSeconds: 0.22,
      returnSimSeconds: 0.18,
      movementSpeedScale: 0.65,
      wallMarginMetres: 0.02,
    },
    driveSteering: { turnPerSimSecond: 2.5, centrePerSimSecond: 4 },
    stanceChange: {
      standing: { crouching: 0.3, prone: 0.45 },
      crouching: { standing: 0.24, prone: 0.35 },
      prone: { crouching: 2 },
    },
    crouch: { speedMetresPerSimSecond: 1, bodyHeightMetres: 1.2 },
    prone: { speedMetresPerSimSecond: 0.5, bodyHeightMetres: 0.6 },
    load: { light: 20000, heavy: 40000, slowest: 0.6, handlingScale: 0.5 },
    swim: { pullLimitGrams: 15000 },
    aim: {
      lookSensitivityRadiansPerPixel: 0.0022,
      freeLook: { yawLimitRadians: 1.4, pitchLimitRadians: 0.65, returnRadiansPerRealSecond: 5 },
    },
  }],
}
