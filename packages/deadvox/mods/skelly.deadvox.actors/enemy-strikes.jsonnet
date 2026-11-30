// An enemy strikes with its own body, so each blow is a body-only melee class; strength feeds damage and impulse as it does for the player.
local strike(id, damageKind, damage, impulse) = {
  id: id, damageVariance: 0, headDamageMultiplier: 1, limbDamageMultiplier: 1, speedMultiplier: 1,
  attributes: { damage: { strength: { exponent: 1 } }, impulse: { strength: { exponent: 1 } } },
  body: { damageKind: damageKind, damage: damage, impulse: impulse },
};
{
  strike:: strike,
  meleeClasses: [
    strike('shambler_clobber', 'blunt', 7.2, 4),
    strike('shambler_bite', 'pierce', 4, 4),
    strike('brute_slam', 'blunt', 14 / 3, 4),
    strike('brute_bite', 'pierce', 5 / 3, 4),
    strike('runner_clobber', 'blunt', 9, 4),
    strike('runner_bite', 'pierce', 5, 4),
    strike('crawler_bite', 'pierce', 8, 4),
    strike('crawler_bash', 'blunt', 8, 4),
    strike('amalgam_tentacle', 'blunt', 22, 4),
  ],
}
