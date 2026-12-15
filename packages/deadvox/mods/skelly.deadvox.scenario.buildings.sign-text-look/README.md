---
read_if:
  - you review by eye the lettering on sign faces, wall maps or notices
  - you change the sign font, its atlas or how a title fits its face
---

# Sign text look

Open `/?start-mod=skelly.deadvox.scenario.buildings.sign-text-look#{debug:true}`.

One street of signed work sites at noon, empty, with short titles near the start and long ones
at the far end; see `layouts.content.ts`. A wall at the street's end carries the other
wall-mounted readables that letter their titles, so maps and notices are judged beside the signs;
see `templates.content.ts`, `noticeWall`.

Judge, from the start and then walking the road:

- whether each sign reads from the road without walking up to it, and up close whether the
  letters stay crisp pixel letters rather than blurring;
- whether a long title wraps between words into lines of even width and stays inside its board;
- whether the ink stands out on both the light and the dark boards;
- whether the lettering reads the right way round and sits on the board's face, not floating
  off it or sunk into it;
- whether reading a sign shows the same words its face shows;
- at the wall, from across the road and then up close, whether each map and notice heading reads
  as words painted on the board, and whether reading it opens under the same heading without
  repeating it.

Why the face letters the readable title: `packages/deadvox/docs/readables.md`, "Sign faces".
