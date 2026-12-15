const MAX_STOREYS = 20;

/**
 * The storeys and density the review map's own query sets for the world it draws; undefined leaves the start's, as the
 * game reads them only from its start. An out-of-range value is ignored the same way.
 */
export const mapWorldShape = (
  params: URLSearchParams,
): { storeys: number | undefined; density: number | undefined } => {
  const storeysText = params.get('storeys');
  const storeys = storeysText === null ? Number.NaN : Number(storeysText);
  const densityText = params.get('density');
  const density = densityText === null || densityText.trim() === '' ? Number.NaN : Number(densityText);
  return {
    storeys: Number.isInteger(storeys) && storeys >= 1 && storeys <= MAX_STOREYS ? storeys : undefined,
    density: Number.isFinite(density) && density >= 0 && density <= 1 ? density : undefined,
  };
};
