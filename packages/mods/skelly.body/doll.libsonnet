// The player's built doll, which both the drawn figure and the simulated body stand as.
local things = import 'packages/skelly-assets/built/skelly.body/things/index.json';
local locomotion = import 'packages/skelly-assets/built/skelly.body/motions/doll.locomotion.json';
local bust = [model for model in things if model.id == 'player_bust'][0];
{
  bust: bust,
  leg: [model for model in things if model.id == 'player_leg'][0],
  // Where each model sits on the bust, turned as it rests.
  sites: (import 'packages/skelly-assets/built/skelly.body/motions/doll.rig.json').doll,
  // How high a bust anchor stands above the ground: the stand clip stands the doll barefoot, its root at the bust's
  // frame.
  standingHeight(anchor): locomotion.clips.stand.frames[0].root[1] + bust.anchors[anchor][1],
}
