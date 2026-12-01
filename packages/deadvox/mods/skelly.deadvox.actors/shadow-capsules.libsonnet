{
  humanoid: [
    { bone: 'pelvis', radius: 0.16 },
    { bone: 'spine', radius: 0.17 },
    { bone: 'head', radius: 0.13 },
  ] + [
    { bone: row[0] + '.' + side, radius: row[1] }
    for side in ['L', 'R']
    for row in [['upperArm', 0.07], ['forearm', 0.06], ['thigh', 0.09], ['shin', 0.07]]
  ],
  crawler: [capsule for capsule in self.humanoid if !std.startsWith(capsule.bone, 'shin.')],
  acid: [
    { bone: 'hips', radius: 0.17 },
    { bone: 'belly', radius: 0.22 },
    { bone: 'skull', radius: 0.14 },
  ] + [
    { bone: row[0] + '.' + side, radius: row[1] }
    for side in ['L', 'R']
    for row in [['arm', 0.07], ['fore', 0.07], ['thigh', 0.09], ['shin', 0.07]]
  ],
  fusedMass: [{ bone: 'core', radius: 0.3 }] + [
    { bone: 'member.' + std.toString(member) + '.' + row[0], radius: row[1] }
    for member in std.range(0, 3)
    for row in [['spine', 0.08], ['head', 0.06]]
  ],
}
