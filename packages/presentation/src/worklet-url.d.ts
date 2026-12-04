// Vite bundles a module imported with `?worker&url` and gives its URL, which is how an audio worklet's module is loaded.
// biome-ignore lint/correctness/noUnresolvedImports: a wildcard module declaration is not a module to resolve
declare module '*?worker&url' {
  const url: string;
  // biome-ignore lint/style/noDefaultExport: the bundler's query module has a default export
  export default url;
}
