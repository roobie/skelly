// Each lane's crossed ground is a deck of dirt one block high with a hole cut under two diagonal wheels of the car that
// stands on it, so those wheels hang clear. A hole goes a block down into the lane's surface as well as through the
// deck, and the deck opens further on the way out, which steps the far side. The bottom layer is the lane's surface and
// the top one the deck; rows run across the lane, the driver's side first, and characters along it, the way out last.
// Nothing may stand in the lane ahead: the car drifts aside as it climbs out, and a post there stops it.
const crossed = {
  id: 'vehicle_locks_look_crossed',
  lootContext: { usage: [], tier: 'Tier1' },
  size: [17, 2, 8],
  palette: { '.': 'air', d: 'dirt' },
  layers: [
    [
      'ddddddddddddddddd',
      'ddd....dddddddddd',
      'ddd....dddddddddd',
      'ddddddddddddddddd',
      'ddddddddddddddddd',
      'ddddddddd....dddd',
      'ddddddddd....dddd',
      'ddddddddddddddddd',
    ],
    [
      'ddddddddddddddddd',
      'ddd......dddddddd',
      'ddd......dddddddd',
      'ddddddddddddddddd',
      'ddddddddddddddddd',
      'ddddddddd......dd',
      'ddddddddd......dd',
      'ddddddddddddddddd',
    ],
  ],
};

export default { templates: [crossed] };
