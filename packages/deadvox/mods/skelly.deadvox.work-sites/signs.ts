// The painted board over a work site's front door. Its face letters its readable title; see
// `packages/deadvox/docs/readables.md`, "Sign faces".

export interface SignSpec {
  // The words painted on the board, which its face letters and reading it shows.
  title: string;
  // What reading it says besides.
  text: string;
  // In cells along the wall.
  width: number;
  color?: string;
  // Its west end on the ground storey's plan, in the row in front of the wall; over the front door when left out.
  at?: [number, number];
}

const BOARD = '#2f3d33';
// The board's depth in a cell: thin enough to read as painted boards, flush with the wall behind.
const THICK = 0.125;

export const signFurniture = (id: string, { title, text, width, color = BOARD }: SignSpec) => ({
  id,
  name: 'Painted sign',
  size: [width, 1, 1],
  color,
  mount: 'wall',
  solid: false,
  shape: [{ position: [0, 0, 1 - THICK], size: [width, 1, THICK] }],
  readable: { title, text },
  breach: { minimumStrength: 3.5, durability: 60 },
  material: 'wood',
  massKg: 2 * width,
  moveSounds: { lift: 'furniture_scrape', drag: 'furniture_drag' },
});
