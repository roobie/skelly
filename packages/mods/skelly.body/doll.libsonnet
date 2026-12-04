// The player's built doll, which both the drawn figure and the simulated body stand as.
local things = import 'packages/skelly-assets/built/skelly.body/things/index.json';
local locomotion = import 'packages/skelly-assets/built/skelly.body/motions/doll.locomotion.json';
local rig = import 'packages/skelly-assets/built/skelly.body/motions/doll.rig.json';
local bust = [model for model in things if model.id == 'player_bust'][0];
// The stand clip stands the doll barefoot, its root at the bust's frame, which is also the rig's.
local standingRoot = locomotion.clips.stand.frames[0].root[1];
{
  bust: bust,
  leg: [model for model in things if model.id == 'player_leg'][0],
  // Where each model sits on the bust, turned as it rests.
  sites: rig.doll,
  // How high a bust anchor stands above the ground.
  standingHeight(anchor): standingRoot + bust.anchors[anchor][1],
  // How high the drawn doll's top stands above the ground: the highest of its bones' bound boxes, the head's.
  standingTop: standingRoot + std.foldl(std.max, [bone.bind.box.max[1] for bone in rig.bones], 0),
}
