// biome-ignore lint/complexity/useMaxParams: a new damage kind must be a required argument for block and furniture materials together.
export const resistance = (
  blunt: number,
  cut: number,
  pierce: number,
  blast: number,
  fragment: number,
  breach: number,
  crush: number,
  acid: number,
  heat: number,
) => ({ blunt, cut, pierce, blast, fragment, breach, crush, acid, heat });
