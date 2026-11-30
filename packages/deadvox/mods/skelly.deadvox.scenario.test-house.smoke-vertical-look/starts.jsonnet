local start = (import '../skelly.deadvox.scenario.test-house.smoke-look/starts.jsonnet').starts[0];
local tuning = (import 'packages/mods/skelly.natural-world/block-materials.jsonnet').fireTuning[0];
{
  starts: [start + { id: 'smokelookvertical' }],
  fireTuning: [tuning + { smoke: tuning.smoke + { verticalDiffusionFraction: 0.04 } }],
}
