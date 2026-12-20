local rig = import 'packages/skelly-assets/built/skelly.body/motions/doll.rig.json';
local doll = import 'doll.libsonnet';
local xyz = [0, 1, 2];
local plus(a, b) = [a[i] + b[i] for i in xyz];
local zero = [0, 0, 0];
// Reference the naked doll, not the garment exterior: pockets and clearance must survive the fit.
local source(part) = [b.bind for b in rig.bones if b.bind.part == part && b.bind.side != 'left'][0];
// Where a part's model frame stands in the rig: at its site, or for an arm part bound unturned about its `joint`,
// with that joint at the bound's pivot.
local placement(part, joint) =
  local bind = source(part);
  if std.objectHas(bind, 'bound') then [bind.bound.about[i] - doll.arm.anchors[joint][i] for i in xyz]
  else doll.sites[bind.site].at;
local bounds(parts, origin, bones, axis='up', joint=null) =
  local boxes = [std.get(source(p), 'bound', source(p)).box for p in parts];
  local lo = [std.minArray([box.min[i] for box in boxes]) for i in xyz];
  local hi = [std.maxArray([box.max[i] for box in boxes]) for i in xyz];
  local mid = [(hi[i] + lo[i]) / 2 for i in xyz];
  {
    centre: [mid[i] - origin[i] for i in xyz],
    size: [hi[i] - lo[i] for i in xyz],
    bones: bones,
    axis: axis,
    doll:: [{ model: source(p).model, part: p, at: [placement(p, joint)[i] - mid[i] for i in xyz] } for p in parts],
  };
local bust = doll.bust.anchors;
local leg = doll.leg.anchors;
// Cloth hugs the body's own surface, keeping its standoff from the naked doll it was modelled over. The clearance
// keeps a voxel corner between measured sectors under the cloth.
local wrap = { local fit = self, wrap: { clearance: 0.006, doll: fit.doll } };
local trunk(at=zero) = bounds(['pelvis', 'torso'], at, ['pelvis', 'spine', 'chest']) + wrap + {
  byPlan: { acid: ['hips', 'belly', 'chest'] },
};
local head = bounds(['head'], bust.head_frame, ['head']) + { reverse: true, byPlan: { acid: ['skull'] } };
local sides = { left: '.L', right: '.R' };
local pair(name, build) = { [side + '_' + name]: build(side, sides[side]) for side in std.objectFields(sides) };
local clavicles = pair('clavicle', function(side, suffix)
  trunk(bust['clavicle_' + side]) + { mirror: side == 'left', carrier: { acid: 'shoulder' + suffix } });
local arms(frame, part, joint, bone, acid) = pair(frame, function(_, suffix)
  bounds([part], source(part).bound.about, [bone + suffix], 'down', joint) + wrap + { byPlan: { acid: [acid + suffix] } });
local legs(frame, part, joint) = pair(frame, function(_, suffix)
  bounds([part], plus(bust.hip_right, leg[joint]), [part + suffix], 'down') + wrap);
local feet(frame, joint, bone) = pair(frame, function(_, suffix)
  bounds(['foot', 'ball'], plus(bust.hip_right, leg[joint]), ['foot' + suffix], 'sole') + {
    byPlan: { acid: ['foot' + suffix, 'toe' + suffix] },
    carrier: { acid: bone + suffix },
  });
local slot(id, label, fits, order, capability=[], visibility='always', selfView='frame') = {
  id: id,
  label: label,
  attachmentFrames: std.objectFields(fits),
  crowdFit: fits,
  inventory: { visibility: visibility, order: order },
  selfView: selfView,
} + if std.length(capability) == 0 then {} else { capability: capability };
{
  wearSlots: [
    slot('head', 'Head', { head: head }, -3, ['headEquipment'], 'occupied'),
    slot('eyes', 'Eyes', { head: head }, -2, visibility='occupied', selfView='hidden'),
    slot('shoulder', 'Shoulder', { torso: trunk() + { rigidAt: [0, 0.5, -0.5] } }, 0, ['slungLongGun']),
    slot('torso', 'Torso', { clothing_body: trunk() } + clavicles
                           + arms('sleeve', 'upper', 'shoulder', 'upperArm', 'arm')
                           + arms('cuff', 'fore', 'elbow', 'forearm', 'fore'),
         1, ['underLayerFit']),
    slot('vest', 'Vest', { torso: trunk() }, 2),
    slot('hands', 'Hands', arms('hand', 'palm', 'wrist', 'hand', 'hand'), 3),
    slot('legs', 'Legs', {
      clothing_body: bounds(['pelvis'], zero, ['pelvis']) + wrap + { byPlan: { acid: ['hips'] } },
    } + legs('trouser', 'thigh', 'hip') + legs('hem', 'shin', 'knee'), 4),
    slot('feet', 'Feet', feet('boot', 'ankle', 'foot') + feet('toes', 'ball', 'toe') + legs('hem', 'shin', 'knee'), 5),
    slot('back', 'Back', { torso: trunk() + { rigidAt: [0, 0.5, -0.5] } }, 6, ['preferredCarry']),
    slot('waist', 'Waist', { torso: trunk() + { rigidAt: [0, -0.25, 0.5] } }, 7),
  ],
}
