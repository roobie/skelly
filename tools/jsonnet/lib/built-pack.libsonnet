local built = import 'packages/skelly-assets/built/manifest.json';
local rows(id) = [model for model in built.models if model.pack == id];
local credit(row) = row.credits.author + '\n' + row.credits.licence;
local references(value) =
  if std.isString(value) then [value]
  else if std.isArray(value) then std.flattenArrays([references(entry) for entry in value])
  else if std.isObject(value) then std.flattenArrays([references(value[key]) for key in std.objectFields(value)])
  else [];
// Membership by object key: a list test scans and a set test searches by comparison, and these lists run to thousands.
local lookup(values) = { [value]: true for value in std.set(values) };
{
  consumed(id, consumers, release=built)::
    local declared = if std.objectHas(release.packs, id) then release.packs[id].files else [];
    local models = std.flattenArrays([consumer.models for consumer in consumers if std.objectHas(consumer, 'models')]);
    local sidecarNames = lookup([model.id + '.model.json' for model in models]);
    local wanted = lookup(references(consumers));
    local files = [
      path
      for path in declared
      if std.objectHas(wanted, path) || std.objectHas(sidecarNames, std.split(path, '/')[std.length(std.split(path, '/')) - 1])
    ];
    local selectedFiles = lookup(files);
    // Each selected released file with the credit of the row that ships it: a model's mesh or a sound's takes.
    local selected = [
      { path: row.path, credits: row.credits }
      for row in release.models
      if row.pack == id && std.objectHas(selectedFiles, row.path)
    ] + [
      { path: variant.path, credits: row.credits }
      for row in release.sounds
      if row.pack == id
      for variant in row.variants
      if std.objectHas(selectedFiles, variant.path)
    ];
    {
      files: files,
      sources: [
        local matching = [row for row in selected if credit(row) == key];
        {
          title: 'skelly-assets built assets',
          url: 'https://github.com/roobie/skelly-assets',
          author: matching[0].credits.author,
          licence: matching[0].credits.licence,
          download: null,
          files: std.sort([row.path for row in matching]),
          changes: null,
        }
        for key in std.set([credit(row) for row in selected])
      ],
    },
  // One actor figure row per built model with a body: its key and the declared files holding its body, clips and mesh.
  figures(id):: [
    { id: row.id, body: row.body, clips: row.clips, mesh: row.path }
    for row in rows(id)
    if std.objectHas(row, 'body')
  ],
  // The pack's released motions entry `motions`: its key and the declared files holding the rig and the clips.
  motions(id, motions):: [
    { id: entry.id, rig: entry.rig, clips: entry.path }
    for entry in built.motions
    if entry.pack == id && entry.id == motions
  ],
}
