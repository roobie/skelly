// An enemy strikes with its own body, so each blow is a body-only melee class. Its base is the blow at strength 100,
// and strength scales it by the player's class of the same damage kind, since a second curve for one concept is a special case.
local playerClasses = (import 'packages/mods/skelly.melee-classes/melee-classes.jsonnet').meleeClasses;
local strike(id, damageKind, damage, impulse) = {
  id: id,
  attributes: [meleeClass for meleeClass in playerClasses if meleeClass.id == damageKind][0].attributes,
  body: { damageKind: damageKind, damage: damage, impulse: impulse },
};
{
  strike:: strike,
  meleeClasses: [
    strike('shambler_clobber', 'blunt', 7, 4),
    strike('shambler_bite', 'pierce', 5, 4),
    strike('brute_slam', 'blunt', 5, 4),
    strike('runner_clobber', 'blunt', 8, 4),
    strike('crawler_bite', 'pierce', 6, 4),
    strike('crawler_bash', 'blunt', 8, 4),
    strike('amalgam_tentacle', 'blunt', 22, 4),
  ],
}
