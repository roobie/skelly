// A bare wall that closes the street, with the other wall-mounted readables that letter their titles hung on its
// street face at eye height, so they are judged beside the signs. Each layer is one block, rows run along z and
// characters along x; row 0 is the street side.
export const noticeWall = {
  id: 'sign_text_look_notices',
  lootContext: { usage: [], tier: 'Tier1' },
  size: [11, 7, 2],
  palette: {
    '.': 'air',
    '#': 'concrete',
    m: { furniture: 'workshop_map_board', facing: 'n' },
    n: { furniture: 'medical_research_notice', facing: 'n' },
    d: { furniture: 'police_duty_notice', facing: 'n' },
  },
  layers: [
    ['###########', '###########'],
    ['...........', '###########'],
    ['...........', '###########'],
    ['...........', '###########'],
    ['..m..n..d..', '###########'],
    ['...........', '###########'],
    ['...........', '###########'],
  ],
};

export default { templates: [noticeWall] };
