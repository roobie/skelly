local base = import '../../../mods/skelly.graphics/look.jsonnet';
{ look: [row + { post: false, bloom: false, film: false, grade: 0 } for row in base.look] }
