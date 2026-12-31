const skill = (id: string, name: string) => ({ id, capability: id, name, training: { craftingTierOffset: 1 } });

const category = (id: string, label: string, order: number, parent?: string) => ({
  id,
  label,
  ...(parent === undefined ? {} : { parent }),
  order,
});

const tag = (id: string, label: string, searchTerms: readonly string[] = []) => ({ id, label, searchTerms });

export default {
  skills: [skill('crafting', 'Crafting'), skill('mechanics', 'Mechanics'), skill('metalworking', 'Metalworking')],
  recipeCategories: [
    category('supplies', 'Supplies', 10),
    category('materials', 'Materials', 10, 'supplies'),
    category('tools', 'Tools and kits', 20, 'supplies'),
    category('lighting', 'Lighting', 30, 'supplies'),
    category('attachments', 'Weapon attachments', 40, 'supplies'),
    category('fixtures', 'Fixtures', 20),
    category('repairs', 'Repairs', 30),
    category('repair_tools', 'Tools and weapons', 10, 'repairs'),
    category('repair_clothing', 'Clothing and bags', 20, 'repairs'),
    category('repair_electrical', 'Electrical equipment', 30, 'repairs'),
    category('repair_structures', 'Walls and floors', 40, 'repairs'),
  ],
  recipeTags: [
    tag('wood', 'Wood', ['timber']),
    tag('metal', 'Metal'),
    tag('textile', 'Textiles', ['cloth', 'fabric']),
    tag('electrical', 'Electrical', ['wiring']),
    tag('edge', 'Sharpening', ['blade', 'edge']),
    tag('carpentry', 'Carpentry', ['joinery', 'woodwork']),
    tag('masonry', 'Masonry', ['brickwork', 'stonework']),
    tag('tailoring', 'Tailoring', ['sewing', 'needlework']),
    tag('cooking', 'Cooking', ['food', 'kitchen']),
    tag('smithing', 'Smithing', ['blacksmith', 'forging']),
    tag('casting', 'Casting', ['foundry', 'moulding']),
    tag('welding', 'Welding', ['welder']),
    tag('machining', 'Machining', ['lathe', 'milling']),
    tag('reloading', 'Reloading', ['ammunition', 'handloading']),
    tag('electronics', 'Electronics', ['circuits']),
  ],
};
