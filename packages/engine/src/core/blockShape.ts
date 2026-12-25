import type { BlockDef } from './schema.ts';

/** Whether a block is a whole solid body: no liquid, and no shape that leaves part of its cube open. */
export const isFullCube = ({
  solid,
  liquid,
  strut,
  wireMesh,
  fencePosts,
}: Pick<BlockDef, 'solid' | 'liquid' | 'strut' | 'wireMesh' | 'fencePosts'>): boolean =>
  solid && !(liquid || strut || wireMesh || fencePosts);
