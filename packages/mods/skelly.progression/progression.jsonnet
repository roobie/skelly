{
  skills: [
    {
      id: 'inventory_management',
      capability: 'inventoryManagement',
      name: 'Inventory Management (IM)',
      training: { activities: { handling: { practice: 2.5 } } },
    },
    {
      id: 'athletics',
      capability: 'athletics',
      name: 'Athletics',
      detail: 'Climbing is quicker and high climbs take less stamina. Difficult climbs in different places give practice.',
      // The lower climbs stop teaching early, so only hard ones carry a survivor on.
      training: { activities: { climb: { practice: 1, tier: 3 }, high_climb: { practice: 2, tier: 10 } } },
    },
  ],
  skillProgression: [
    { id: 'core', capability: 'progression', practicePerLevel: 10, attributes: { practice: { intellect: { exponent: 1 } } } },
  ],
}
