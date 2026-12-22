---
read_if:
  - you decide what collision shape a parked vehicle uses
  - you adopt parked-vehicle collision into gameplay
  - you evaluate the parked-vehicle Rapier query spike
  - you change vehicle-shape authoring values
  - you change vehicle construction so it can author a collision shape
tags: [deadvox, adr, vehicles, collision, rapier]
---

# 10. Convex hulls for parked vehicle collision

**Status:** accepted.

## Decision

Parked vehicle collision shapes are convex hulls under a volumetric contract.
Content owns the values that build those hulls.

Collision work assumes no authored shape. Vehicles are built rather than selected
from fixed bodies; see `packages/deadvox/DESIGN.md`, "A car builder, not a car customizer."

## Reasons and limits

Convex hulls are the most realistic solid tier. They give parked vehicles a
volumetric collision shape without treating the drawn model's surface as a
solid interior.

A hull ray can land slightly outside a part's bounds. Building hulls costs more
than building boxes. At the decomposition depth cap, most shell pieces remain
concave and close their hollows.

## Movement meets the hulls, cells stay conservative

Whatever decides whether a body fits, sees or reaches past a parked vehicle meets its hulls, and terrain stays on
cells. That covers a seat's exit, which no bounding box vetoes, and a door or hatch, which a body or block holds only
where the part's own pieces overlap it, shut or in the swing. Cell snapping is what made parked vehicles collide larger than they look, so one clearance channel left on cells
would keep the defect, and a body could pass a gap one channel admits and another refuses, which traps it. The cell
channel stays for readers that need a conservative cover, such as placement and landing. A body with an exact shape of
its own still meets the cells a vehicle fills. An actor's sight stays on the cells of the sight channel too: how much
of it a vehicle stops is authored per part, so that glass lets it through, and a piece is solid all over.

A body keeps one skin of separation square to the face it meets, however shallow its approach: backing off along the
travel instead leaves a grazing body touching the face. A face it can walk onto is a ledge it steps up or a slope it
follows; steeper than the content's walkable slope limit it blocks without holding the body up, and gravity slides the
body downhill. A steep surface baked into level terraces still counts as steep, so a body on one is slid off its top
rather than left standing on it. The limit is content because what counts as steep is a feel decision, not an engine
one.

## Query-spike finding

The Rapier parked-query fixture agreed for boxes, hulls and triangle mesh across
Node, Chromium and Firefox over repeated runs using the npm f32 build. It is a
test fixture rather than gameplay.

Hulls cost several times as much as boxes to build and detach. Hull rays land
millimetres outside part bounds. Boxes are not a superset of the drawn model,
and a triangle mesh has no solid interior.

The bench code for this finding lives at PR #1509's old head
`9f31f6d0e7507255071d1d20c03ea88353978d6d`.
