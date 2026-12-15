---
read_if:
  - you're asking why first-party content is authored in TypeScript rather than Jsonnet
  - you're asking why mods from outside the repository stay data while repository content is code
  - you write or review a content module or a shared content library
  - you build or change the TypeScript content compile, its cache or its lint profile
  - you migrate a Jsonnet source to TypeScript or compare the two outputs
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
  default-exports a function of explicit arguments, never reading the environment. The
  compile passes arguments from the first source that needs them (#2536); until then it
  refuses a function as an output.
- It reads no clock, randomness, locale, environment, network or file system. At run time it
  imports only other content modules, shared content libraries and JSON documents, each by
  a relative path, so the closure holds every file that chose what an import reads; a
  type-only import, such as of the engine's types, is erased before it runs. The compile
  refuses any other run-time import. The content lint profile denies the globals that read
  the outside world, and the evaluator makes them throw and fixes the time zone, so a read
  the lint misses still fails the compile; see `tools/content/evaluate.mjs`, `RUNNABLE_ROOTS` and
  `denyOutsideReads`, and `tools/lint/content-purity.grit`.
- It uses only erasable TypeScript syntax, so Node can run it without a transpiler. One
  typecheck program covers every content module and library under the repository's strict
  options; see `tools/content/tsconfig.json`.
- Its output is printed with object keys sorted, as Jsonnet prints them, so the bytes do not
  depend on authoring order, and the compile refuses a value JSON cannot hold rather than
  dropping it; see `tools/content/canonical.mjs`, `canonical`.
- The compile records each module's import closure from Node's own module resolution, so
  no second resolver can disagree with the runtime about what a module read. That closure
  keys the compile cache, as the Jsonnet closure does in `docs/jsonnet.md`, "Compile cache".
- A compiled output has one writer. The compile writes every Jsonnet output before it
  evaluates TypeScript, so a TypeScript module may import a Jsonnet source's compiled JSON.
  Every TypeScript module evaluates before any TypeScript output is written, so a module
  imports another TypeScript source as a module, never its output, and a Jsonnet source that
  imports a TypeScript output fails the compile. One pass per
  language keeps the TypeScript evaluation in one process; ordering by imports in both
  directions waits for a migration that needs it (#2536). See `tools/jsonnet/compile.mjs`,
  `checkCompileOrder`.

## Migration

Sources move one at a time, because the game reads JSON and no consumer depends on which
language wrote it. A migration picks sources no open change is editing, so it never has to
be merged into someone else's work in progress, and among those the slowest first. Each
migration replaces its Jsonnet source in the same change. The TypeScript output must parse
to the same value as the Jsonnet output. Only number spelling may differ, because Jsonnet
prints floats with 17 significant digits. No source keeps a Jsonnet and a TypeScript copy.

A shared library is different. Neither language can import the other's code, and shared
libraries tie most Jsonnet sources into one import graph, so a source cannot move until every
library it reaches can. A library that a migrating source needs and Jsonnet sources still
import therefore keeps both copies, as a registered pair, until its last Jsonnet importer moves.
The pair test runs both copies on the same arguments and fails when their values differ, so
neither changes without the other; it also fails once no Jsonnet source imports the Jsonnet
copy, which is then deleted with its pair. See `test/content-library-pairs.test.mjs`, `PAIRS`.

## When

Revisit the choice of TypeScript (#2536) if Node's type stripping stops covering the syntax content modules need, or if
repository content must be evaluated where TypeScript cannot run safely, such as by the
authoring tool in the browser. Whether the repository keeps a Jsonnet compile once no
first-party source needs it depends on what the mod authoring tool writes, and is decided
in #2536.
