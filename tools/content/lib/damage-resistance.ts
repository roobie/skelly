// A material's share of a blow's strength it shrugs off, per damage kind. Block and furniture materials build theirs
// here, so both name every kind in one order and a new kind is a new required argument everywhere at once.
export interface Resistance {
  blunt: number;
  cut: number;
  pierce: number;
  blast: number;
  fragment: number;
  breach: number;
  crush: number;
  acid: number;
  heat: number;
}

export function resistance(
  blunt: number,
  cut: number,
  pierce: number,
  blast: number,
  fragment: number,
  breach: number,
  crush: number,
  acid: number,
  heat: number,
): Resistance {
  return { blunt, cut, pierce, blast, fragment, breach, crush, acid, heat };
}
