// One look for every power cable socket, so a player learns it once: a dark plate standing proud of the casing, a
// blue insert and two pin holes. Its pick box reaches `pick.outside` past the casing face and must stay within the
// piece, so the casing is set back at least that far from the piece's edge there; content validation refuses a casing
// that covers the drawn socket (`packages/engine/src/core/powerInstruments.ts`, `socketExposureIssues`). The look and
// face table are shared with `tools/content/lib/power-socket.ts`, whose output must match this one's
// (`test/content-library-pairs.test.mjs`).
local look = import '../../content/lib/power-socket.json';
local faces = look.faces;
{
  // A socket centred at `at`, a point on the casing face in the piece's cell coordinates, its plug leaving along
  // `face`. `scale` shrinks the whole socket for a piece too small for the standard one.
  mount(at, face, scale=1)::
    local f = faces[face];
    // A box `width` by `height` across the face, shifted `offset` along its first lateral axis, from `near` to `far`
    // out of the face.
    local slab(width, height, near, far, color, offset=0) = {
      local across = [width, height],
      local shift = [offset, 0],
      position: [
        if axis == f.axis then (if f.sign > 0 then at[axis] + near * scale else at[axis] - far * scale)
        else
          local k = std.find(axis, f.lateral)[0];
          at[axis] + (shift[k] - across[k] / 2) * scale
        for axis in std.range(0, 2)
      ],
      size: [
        if axis == f.axis then (far - near) * scale else [width, height][std.find(axis, f.lateral)[0]] * scale
        for axis in std.range(0, 2)
      ],
      color: color,
    };
    local plateTop = look.plate.depth;
    local insertTop = plateTop + look.insert.depth;
    local pick = slab(look.pick.width, look.pick.width, -look.pick.inside, look.pick.outside, null);
    {
      position: [pick.position[axis] + pick.size[axis] / 2 - 0.5 for axis in std.range(0, 2)],
      pickSize: pick.size,
      shape: [
        slab(look.plate.width, look.plate.width, 0, plateTop, look.plate.color),
        slab(look.insert.width, look.insert.width, plateTop, insertTop, look.insert.color),
      ] + [
        slab(look.pin.width, look.pin.height, insertTop, insertTop + look.pin.depth, look.pin.color, side * look.pin.spacing / 2)
        for side in [-1, 1]
      ],
    } + (if std.objectHas(f, 'turn') then { orientationDegrees: f.turn } else {}),
}
