---
read_if:
  - you check the debug panel's attribute controls by eye
  - you change the debug attribute controls or this fixture
---

# Debug attributes look

Open `/?start-mod=skelly.deadvox.scenario.test-house.debug-attributes-look#{debug:true}`.

At noon, the spawn faces a shipped wooden table too heavy to lift at average attributes, with empty hands and every skill at 10.

1. Lift the table. It refuses as too heavy.
2. Open the debug panel and, in the Attributes group, set Strength to 1000.
3. Lift the table again. It comes up into the hands.

Entering 0, a negative number or nothing refuses: the field shows the value it held and the status line says it was refused. The rule and reason are in `packages/deadvox/DESIGN.md`, "Moving furniture".
