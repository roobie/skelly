// Quaternions as [x, y, z, w], the order the assets and three.js write them in.
{
  // The turn `a` after `b`: `b` first, then `a`.
  multiply(a, b): [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ],
  // The opposite turn of a unit quaternion.
  inverse(q): [-q[0], -q[1], -q[2], q[3]],
  // A turn of `radians` about the axis the unit quaternion `q` turns about. An identity `q` turns about no axis.
  aboutAxisOf(q, radians):
    local length = std.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]);
    assert length > 0 : 'the identity turn %s has no axis to turn about' % [q];
    local half = radians / 2;
    [q[0] / length * std.sin(half), q[1] / length * std.sin(half), q[2] / length * std.sin(half), std.cos(half)],
}
