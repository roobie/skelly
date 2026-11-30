// Every class's strike carries the striker's strength in proportion; a blade or point leans on it less for damage.
local strength(damageExponent) = {
  damage: { strength: { exponent: damageExponent } },
  impulse: { strength: { exponent: 1 } },
};
{
  meleeClasses: [
    { id: 'blunt', pose: 'blunt', damageVariance: 0.05, headDamageMultiplier: 1.7, limbDamageMultiplier: 1, speedMultiplier: 0.85, attributes: strength(1) },
    { id: 'cut', pose: 'cut', damageVariance: 0.18, headDamageMultiplier: 1, limbDamageMultiplier: 2.5, speedMultiplier: 1, attributes: strength(0.5) },
    { id: 'pierce', pose: 'pierce', damageVariance: 0.4, headDamageMultiplier: 1, limbDamageMultiplier: 1, speedMultiplier: 1.15, attributes: strength(0.35) },
    {
      id: 'fists',
      capability: 'unarmed',
      pose: 'fists',
      damageVariance: 0,
      headDamageMultiplier: 1,
      limbDamageMultiplier: 1,
      speedMultiplier: 1,
      attributes: strength(1),
      body: { damageKind: 'blunt', damage: 8, impulse: 4 },
      unarmed: { swingSound: 'melee_swing', hitSound: 'melee_hit_fist', motion: 'swing', reach: 0.1, cooldownSimSeconds: 0.8, stamina: 4, contactFraction: 0.4, windupCapSimSeconds: 0.25 },
    },
  ],
}
