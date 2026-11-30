local officer = [row for row in (import '../skelly.deadvox.rural-sites/rural-police.jsonnet').furniture if row.id == 'dead_officer_body'][0];
{
  furniture: [officer + {
    id: 'dressed_corpses_fixture_body', name: 'Dead body',
    corpse: { figure: officer.corpse.figure, worn: ['jacket', 'jeans', 'rubber_boots'] },
  }],
}
