---
read_if:
  - you review by eye how a vehicle part shows its condition, fitted or loose
  - you tune the colours or strengths of a part's marks
---

# Part wear look

Open the [start](/?start-mod=skelly.deadvox.scenario.part-wear-look#{debug:true}).

Mid-morning on a hardstand, five saloons stand side by side from pristine to ruined, with a loose door, wheel and seat
of the same condition near each and a loose windscreen at both ends. You start on the sunlit side of the row, with a
badly damaged headlamp in your hand to throw. Next to you are small spares, a factory-clean and a badly damaged door,
tools, and a worn saloon with one clean replacement door and its bonnet up to start work on. Behind you stand two cargo trucks, a
tactical vehicle and a crane truck. Past one end of the row, a mixed pair of saloons and two ruined cars of other
colours stand apart, and farther out is a vehicle shed whose wrecks wear as the world draws them. See
`layouts.content.ts` and `starts.content.ts`.

Judge by eye:

- whether the five conditions can be told apart from a walk up, and two parts of one condition look alike in
  strength without repeating each other;
- whether the marks read as interrupted chips and dull oxide inside each part's outline, never an even tint, polka
  dots or orange;
- whether a ruined car keeps its shape in shade and two ruined cars keep their colours;
- whether a part looks the same fitted, on the ground, in your hand and in your inventory.

The values are in `packages/mods/skelly.inventory/item-wear.jsonnet`.
