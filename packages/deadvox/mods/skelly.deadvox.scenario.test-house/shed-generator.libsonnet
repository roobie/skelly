// The shed generator that supplies the test house's grid, as a start's `switchedOn` row: a found generator starts off,
// so a look that needs the house lit at night switches it on. The cell is its origin in world blocks, from
// `layouts-test-house.jsonnet`, `test_house_shed`; start admission refuses the row if the shed moves.
{ furniture: 'fuel_generator', at: [-9, 42, -13] }
