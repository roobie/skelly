// Stop the player and light at visibly solid parts, but ignore trim reaching into the next block.
export const solidFill = 0.01;

export const collide = <T extends object>(pieces: readonly T[]) =>
  pieces.map((piece) =>
    'shape' in piece && !('solid' in piece && piece.solid === false) && !('door' in piece) && !('solidFill' in piece)
      ? { ...piece, solidFill }
      : piece,
  );

export const colliding = <T extends { furniture: readonly object[] }>(document: T) => ({
  ...document,
  furniture: collide(document.furniture),
});
