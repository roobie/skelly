/** The texture side every WebGL 2 device takes, so a data layout inside it is the same on every GPU. */
const GUARANTEED_TEXTURE_SIDE = 2048;

export const dataTextureWidth = (texels: number): number =>
  Math.min(GUARANTEED_TEXTURE_SIDE, Math.max(1, Math.ceil(Math.sqrt(texels))));

/** Content sizes these textures, so an outsized one is refused by name instead of truncated by the driver. */
export function assertDataTextureSize(what: string, width: number, height: number): void {
  if (width > GUARANTEED_TEXTURE_SIDE || height > GUARANTEED_TEXTURE_SIDE) {
    throw new Error(`${what} needs a ${width} by ${height} texture, past ${GUARANTEED_TEXTURE_SIDE} a side`);
  }
}
