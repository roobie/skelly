local seeded = import '../skelly.deadvox.scenario.holdout.rock-look-seeded/seeded.libsonnet';
// Seeded ridge line with the rock's knobs; `rock-look-seeded-ridge-bare` is the same ridge without them.
seeded.look('holdout_rock_look_seeded_ridge', 'ridge', true)
