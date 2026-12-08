// Ground plans more than one trade builds to, drawn once: a site names a plan and gives its marks their fittings, so
// a hut is a site office in one legend and an aid post in another. A fitting takes a mark of its own footprint; a
// mark a site has no use for becomes floor. The marks and what a plan row means: `site-kit.libsonnet`.
{
  floor:: { kind: 'floor' },
  // A one-storey site on a plan: its ground storey, standing the site's rooms at the plan's points, and its entrance.
  oneStorey(plan, rooms, height=5):: {
    storeys: [{ id: 'ground', plan: plan.plan, height: height, rooms: rooms }],
    entrance: plan.entrance,
  },
  // A plan's legend: the site's own fittings, and floor or open ground for every mark it leaves unused.
  legend(plan, own):: {
    [mark]: { kind: 'floor' }
    for mark in std.stringChars(plan.indoors)
  } + {
    [mark]: { kind: 'ground' }
    for mark in std.stringChars(plan.outdoors)
  } + own,
  // One room, a door and a window on the long front. Marks: D door, W window, t 3x2, S 1x2 against the west wall,
  // c 2x2, k and z one cell.
  hut:: {
    indoors: 'tSckz',
    outdoors: '',
    plan: [
      ',,,::::,,,,,',
      '###DD#WWW###',
      '#..__......#',
      '#..__...ttt#',
      '#S.__...ttt#',
      '#S.______..#',
      '#..______.k#',
      '#....cc.z..#',
      '#....cc....#',
      '############',
    ],
    entrance: [4, 3],
    room: [6, 6],
  },
  // A stores: stacks down both sides of the way in and shelving along the back. Marks: b 2x4, m 3x3, c and k 2x2,
  // S, T and U 2x1 against the back wall, z one cell.
  store:: {
    indoors: 'bmckSTUz',
    outdoors: '',
    plan: [
      ',,,,,::::,,,,,,,',
      '######DD##WWW###',
      '#bb...__....mmm#',
      '#bb...__....mmm#',
      '#bb...__....mmm#',
      '#bb...__.......#',
      '#.....________.#',
      '#cc...________.#',
      '#cc..z.....z.kk#',
      '#..SS.TT.UU..kk#',
      '################',
    ],
    entrance: [7, 3],
    room: [8, 7],
  },
  // Two rooms off a passage from the front door. Marks: b 2x4 along the left room's front, L 2x1 and t, f 3x2,
  // S 2x1 against the front wall, k 2x2, y and z one cell.
  block:: {
    indoors: 'bLtSfkyz',
    outdoors: '',
    plan: [
      ',,,,,,,,,,,,::::,,,,,,,,,,,,',
      '####WWW######DD####WWW######',
      '#bb.bb.bb.LL#__#.ttt....SS.#',
      '#bb.bb.bb...#__#.ttt.......#',
      '#bb.bb.bb...#__#...........#',
      '#bb.bb.bb...#__#...........#',
      '#.._________o__o_________..#',
      '#.._________o__o_________..#',
      '#LL.LL.LL.y.#__#.z.fff..kk.#',
      '#...........#__#...fff..kk.#',
      '############################',
    ],
    entrance: [14, 3],
    left: [5, 7],
    right: [20, 7],
  },
  // A strongroom behind a guard room, sandbagged in front. Marks: A the outer door, B the inner, f 3x2, L 2x1,
  // R and Q 4x1 against the inner front wall, a and b 2x2, H and G 3x2, x sandbags, y and z one cell.
  bunker:: {
    indoors: 'fLRQabHGyz',
    outdoors: 'x',
    plan: [
      ',,,,,,,,::::,,,,,,,,',
      ',xx,xx,,;;;;,,xx,xx,',
      ',xx,xx,,;;;;,,xx,xx,',
      '#########AA#########',
      '#fff.....__......LL#',
      '#fff.....__........#',
      '#...____________...#',
      '#.y.____________.y.#',
      '#########BB#########',
      '#RRRR....__....QQQQ#',
      '#........__........#',
      '#aa.____________.bb#',
      '#aa.____________.bb#',
      '#HHH..z......z.GGG.#',
      '#HHH...........GGG.#',
      '####################',
    ],
    entrance: [10, 5],
    front: [10, 7],
    back: [10, 12],
  },
  // A fenced yard in front of two halls that share a wall. Marks: F fence, p and q 2x4 and n 3x3 in the yard,
  // b 2x4, m 3x3, c and k 2x2, t and w 3x2, S, T, U and V 2x1, y and z one cell.
  compound:: {
    indoors: 'bmcktwSTUVyz',
    outdoors: 'pqn',
    plan: [
      ',,,,,,,,,,,,,::::,,,,,,,,,,,,,',
      'FFFFFFFFFFFFF;;;;FFFFFFFFFFFFF',
      'F,,,,,,,,,,,,;;;;,,,,,,,,,,,,F',
      'F,pp,,qq,,,,,;;;;,,,,nnn,,,,,F',
      'F,pp,,qq,,,,,;;;;,,,,nnn,,,,,F',
      'F,pp,,qq,,,,,;;;;,,,,nnn,,,,,F',
      'F,pp,,qq,,,,,;;;;,,,,,,,,,,,,F',
      'F,,,,,,,,,,,,;;;;,,,,,,,,,,,,F',
      'F,,,,,,;;;;;;;;;;;;;;;;,,,,,,F',
      'F,,,,,,;;;;;;;;;;;;;;;;,,,,,,F',
      '#######DD######WWW###EE#######',
      '#bb....__..cc.#.ttt..__...SS.#',
      '#bb....__..cc.#.ttt..__......#',
      '#bb....__.....#......__......#',
      '#bb....__.....#......__......#',
      '#..___________o________......#',
      '#..___________o________......#',
      '#mmm.y..cc....#.z..www...kk..#',
      '#mmm....cc....#....www...kk..#',
      '#mmm..TT..UU..#..VV..........#',
      '##############################',
    ],
    entrance: [8, 13],
    yard: [15, 9],
    left: [8, 16],
    right: [22, 16],
  },
}
