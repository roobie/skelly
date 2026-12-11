// A melee kind's strike carries the striker's strength in proportion; a blade or point leans on it less for damage.
local strength(damageExponent) = {
  damage: { strength: { exponent: damageExponent } },
  impulse: { strength: { exponent: 1 } },
};
{
  damageKinds: [
    { id: 'blunt', class: 'melee', attributes: strength(1) },
    { id: 'cut', class: 'melee', attributes: strength(0.5) },
    { id: 'pierce', class: 'melee', attributes: strength(0.35) },
    { id: 'acid', class: 'non-melee' },
    { id: 'blast', class: 'non-melee' },
    { id: 'fragment', class: 'non-melee' },
    { id: 'breach', class: 'non-melee' },
    { id: 'crush', class: 'non-melee' },
    { id: 'heat', class: 'non-melee' },
  ],
}
