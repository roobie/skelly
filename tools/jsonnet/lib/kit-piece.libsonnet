// A map kit piece whose ownership is read off its marks, and the one-slot assembly that places a piece alone. Reading
// the claims off the marks keeps a piece's layers and its ownership from disagreeing; why pieces carry ownership:
// `docs/decisions/0005-curated-map-kits.md`, "Decision".
{
  // The ownership layers of `layers`: each mark claims what `claims` gives it, and any other mark is owned ('S').
  ownership(layers, claims): {
    layers: [
      [std.join('', [std.get(claims, mark, 'S') for mark in std.stringChars(row)]) for row in layer]
      for layer in layers
    ],
  },
  // A one-slot assembly of `piece`, exporting each of `ports`, by id, from its body.
  assembly(id, piece, ports, access=null): {
    id: id,
    lootContext: piece.lootContext,
    size: piece.size,
    slots: [{
      id: 'body', at: [0, 0, 0], size: piece.size, turn: 0,
      choices: [{ ref: { kind: 'piece', id: piece.id }, weight: 1 }],
    }],
    joins: [],
    anchors: {},
    ports: [{ id: port, slot: 'body', port: port } for port in ports],
    [if access != null then 'access']: access,
  },
}
