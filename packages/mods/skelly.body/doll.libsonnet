// The player's built doll, which both the drawn figure and the simulated body stand as.
local things = import 'packages/skelly-assets/built/skelly.body/things/index.json';
local locomotion = import 'packages/skelly-assets/built/skelly.body/motions/doll.locomotion.json';
local rig = import 'packages/skelly-assets/built/skelly.body/motions/doll.rig.json';
local modelOf(id) = [model for model in things if model.id == id][0];
local bust = modelOf('player_bust');
local arm = modelOf('player_arm');
local boneOf(model, part, side) =
  [bone for bone in rig.bones if bone.bind.model == model && bone.bind.part == part && bone.bind.side == side][0];
// The stand clip stands the doll barefoot, its root at the bust's frame, which is also the rig's.
local standingRoot = locomotion.clips.stand.frames[0].root[1];
// The trunk's half-width: its widest part's outer face.
local trunkHalfWidth = std.maxArray([bone.bind.box.max[0] for bone in rig.bones if bone.bind.model == bust.id]);
// A right arm part's inner corner at its `end` of y, relative to the shoulder as the arm hangs straight down from it:
// the part's own bound box, which the rig gives unturned about the part's joint, set at that joint of the unturned arm.
local innerCorner(part, joint, end) =
  local bound = boneOf(arm.id, part, 'right').bind.bound;
  [
    bound.box.max[0] - bound.about[0] + arm.anchors[joint][0] - arm.anchors.shoulder[0],
    bound.box[end][1] - bound.about[1] + arm.anchors[joint][1] - arm.anchors.shoulder[1],
  ];
// The arm from the elbow down: the upper arm's lower end and the whole forearm. Above that the upper arm's inner face
// reaches further in from the shoulder than the shoulder stands out of the trunk's side, so its top meets the trunk at
// any swing an arm could rest at.
local clearedCorners = [innerCorner('upper', 'shoulder', 'min'), innerCorner('fore', 'elbow', 'min'), innerCorner('fore', 'elbow', 'max')];
// How far out of the trunk's side face the right shoulder stands.
local shoulderOutset = -bust.anchors.shoulder_right[0] - trunkHalfWidth;
// The swing about the shoulder, out from the trunk, that brings an inner corner `margin` clear of the trunk's side:
// swung by θ, a corner `dx` in and `dy` below the shoulder stands dx·cosθ − |dy|·sinθ in from it, which is
// r·cos(θ + φ) for the corner's distance r and its angle φ below the inward line.
local swingClearing(corner, margin) =
  local inward = corner[0];
  local below = -corner[1];
  local reach = std.sqrt(inward * inward + below * below);
  local clear = shoulderOutset - margin;
  if inward <= clear then 0
  else
    assert clear >= -reach : 'no swing brings a corner %g m from the shoulder %g m out of the trunk' % [reach, -clear];
    std.acos(clear / reach) - std.atan2(below, inward);
{
  bust: bust,
  arm: arm,
  leg: modelOf('player_leg'),
  // Where each model sits on the bust, turned as it rests.
  sites: rig.doll,
  // How high a bust anchor stands above the ground.
  standingHeight(anchor): standingRoot + bust.anchors[anchor][1],
  // How high the drawn doll's top stands above the ground: the highest of its bones' bound boxes, the head's.
  standingTop: standingRoot + std.maxArray([bone.bind.box.max[1] for bone in rig.bones]),
  // The least swing out from the trunk, in radians, that hangs each arm `margin` metres clear of the bare trunk from
  // the elbow down.
  armSwingClearingTrunk(margin):
    // The corners are swung in the bust's x–y plane, which holds only while the doll swings its arms about the z axis.
    local armTurns = [site.turn for site in rig.doll if site.model == arm.id];
    assert std.all([turn[0] == 0 && turn[1] == 0 for turn in armTurns])
           : "the doll's arms must swing about the bust's z axis, not %s" % [armTurns];
    std.max(0, std.maxArray([swingClearing(corner, margin) for corner in clearedCorners])),
}
