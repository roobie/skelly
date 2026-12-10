---
read_if:
  - you're asking why first-party content is authored in TypeScript rather than Jsonnet
  - you're asking why mods from outside the repository stay data while repository content is code
  - you write or review a content module or a shared content library
  - you build or change the TypeScript content compile, its cache or its lint profile
  - you migrate a Jsonnet source to TypeScript
  - "you're taking up the content-language work in #2536"
tags: [adr, content, mods, build, performance]
---

# 11. Author first-party content in TypeScript

## Decision

Content in this repository is authored as TypeScript modules and compiled to JSON at build
time. The game reads only JSON, so nothing past the compile changes: a source becomes a
different program that writes the same document. The compile evaluates every content module
in one Node process, which runs TypeScript by stripping its types, so no transpiler or
bundler stands between a source and its output.

Content from outside the repository stays data. The mod authoring tool writes Jsonnet as
`docs/decisions/0008-mod-authoring-tool.md`, "Direction" says, and the game admits only
compiled JSON as before.

## Reasons

- **Compile time.** go-jsonnet spends most of every content compile evaluating a few large
  sources, and Deadvox's local build, dev server and test scripts wait on that compile. One
  Node process compiles the same outputs from TypeScript orders of magnitude
  faster than go-jsonnet (#2536). The faster Rust runtimes are not an option:
  their values do not match go-jsonnet on every source; see `docs/jsonnet.md`, "Reasons".
- **One language.** Content code, tools and the engine share a language, a type checker,
  an editor and a formatter. A content module can type its output against the engine's own
  types instead of meeting a schema mismatch only at validation.
- **Eager evaluation.** A TypeScript module evaluates every value it exports, so an invalid
  value fails at the compile without forcing assertions, which Jsonnet's lazy evaluation
  needs.
- **No pinned compiler binary.** Node is already the project's toolchain; the content
  compile adds no runtime download to setup.
- **Untrusted source stays out.** Jsonnet can evaluate source from an unknown author
  safely; TypeScript cannot without a sandbox the project would have to own. Repository
  content is reviewed code, so it can be code; a mod from a URL or a folder is not, so it
  stays data, and the browser never runs a mod's TypeScript.

## Content module rules

A content module must be a pure function of the files it imports, so identical sources give
identical outputs and a cached output can stand in for a cold compile.

- Its default export is its output document. A module that needs build-specific settings
  default-exports a function of explicit arguments, never reading the environment.
- It reads no clock, randomness, environment, network or file system. At run time it
  imports only other content modules, shared content libraries and JSON documents; a
  type-only import, such as of the engine's types, is erased before it runs.
- It uses only erasable TypeScript syntax, so Node can run it without a transpiler.
- A content lint profile enforces the import and global restrictions, and a typecheck
  program covers every content module and library. Both are delivered with the compile.
- The compile records each module's import closure from Node's own module resolution, so
  no second resolver can disagree with the runtime about what a module read. That closure
  keys the compile cache, as the Jsonnet closure does in `docs/jsonnet.md`, "Compile cache".
- A compiled output has one writer. A TypeScript module may import a Jsonnet source's
  compiled JSON and the reverse, and the content compile orders the two compilers by those
  imports.

## Migration

Sources move one at a time, slowest first, because the game reads JSON and no consumer
depends on which language wrote it. Each migration replaces its Jsonnet source in the same
change and shows the new output equal to the old after sorting keys, since Jsonnet sorts
object keys and TypeScript keeps insertion order. No source keeps a Jsonnet and a TypeScript
copy, so no change has to keep two in step.

Until #2536 delivers the TypeScript compile, new content follows `docs/jsonnet.md`.

## When

Revisit the choice of TypeScript (#2536) if Node's type stripping stops covering the syntax content modules need, or if
repository content must be evaluated where TypeScript cannot run safely, such as by the
authoring tool in the browser. Whether the repository keeps a Jsonnet compile once no
first-party source needs it depends on what the mod authoring tool writes, and is decided
in #2536.
