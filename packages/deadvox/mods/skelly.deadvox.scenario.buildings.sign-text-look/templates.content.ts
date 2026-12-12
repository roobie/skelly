// A bare wall at the end of the street with the other wall-mounted readables that letter their titles hung on its
// street face at eye height, so they are judged beside the signs. Each layer is one block, rows run along z and
// characters along x; row 0 is the street side.
const boards = ['m', 'n', 'd'];
const gap = 2;
export const width = gap + boards.length * (1 + gap);
const eye = 4;
const height = 7;
const hung = `${'.'.repeat(gap)}${boards.map((board) => `${board}${'.'.repeat(gap)}`).join('')}`;
const street = (y: number): string => {
  if (y === 0) {
    return '#'.repeat(width);
  }
  return y === eye ? hung : '.'.repeat(width);
};

export const noticeWall = {
  id: 'sign_text_look_notices',
  lootContext: { usage: [], tier: 'Tier1' },
  size: [width, height, 2],
  palette: {
    '.': 'air',
    '#': 'concrete',
    m: { furniture: 'workshop_map_board', facing: 'n' },
    n: { furniture: 'medical_research_notice', facing: 'n' },
    d: { furniture: 'police_duty_notice', facing: 'n' },
  },
  layers: Array.from({ length: height }, (_, y) => [street(y), '#'.repeat(width)]),
};

export default { templates: [noticeWall] };
