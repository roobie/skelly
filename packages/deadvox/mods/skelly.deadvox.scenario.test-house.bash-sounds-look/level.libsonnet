local base = import 'starts.jsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local sounds = import 'packages/mods/skelly.natural-world/sounds-furniture.jsonnet';
local resisted = std.filter(function(sound) sound.id == 'bash_no_damage', sounds.sounds)[0];
// Normalization needs the original recipe's rendered peak to preserve the requested relative level.
local originalPeak = 0.110021211206913;
function(boostDb) {
  starts: [base.starts[0] + kit.notSiteDefault + { id: 'bashsoundslevel' + boostDb + 'look' }],
  sounds: [resisted + {
    variants: [variant + {
      jfxr: variant.jfxr + {
        normalization: true,
        amplification: 100 * originalPeak * std.pow(10, boostDb / 20),
      },
    } for variant in resisted.variants],
  }],
}
