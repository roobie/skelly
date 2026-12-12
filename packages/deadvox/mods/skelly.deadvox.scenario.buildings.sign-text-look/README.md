---
read_if:
  - you review by eye the lettering on sign faces, wall maps or notices
  - you change the sign font, its atlas or how a title fits its face
---

# Sign text look

Open `/?start-mod=skelly.deadvox.scenario.buildings.sign-text-look#{debug:true}`.

One street of signed work sites at noon, empty. The start is on the road a few metres out
from the first front, looking along the fronts: the nearest signs carry short titles, and the
far end of the street the longest ones, which wrap. Past them a bare wall closes the street, with the
other wall-mounted readables that letter their titles hung at eye height on its street face: the
workshop wall map, the sampling station notice and the duty notice. See `layouts.content.ts` and
`templates.content.ts`.

Judge, from the start and then walking the road:

- whether each sign reads from the road without walking up to it, and up close whether the
  letters stay crisp pixel letters rather than blurring;
- whether a long title wraps between words into lines of even width and stays inside its board;
- whether the ink stands out on both the light and the dark boards;
- whether the lettering reads the right way round and sits on the board's face, not floating
  off it or sunk into it;
- whether reading a sign shows the same words its face shows;
- at the wall, from across the road and then up close, whether a map and a notice should show their
  titles at all, or read better as plain boards.

Why the face letters the readable title: `packages/deadvox/docs/readables.md`, "Sign faces".
