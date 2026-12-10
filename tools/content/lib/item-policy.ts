// Fills the required item policy a source leaves out, so the compiled row stays explicit. Holds no product table,
// so any mod can import it.
export function itemPack<I extends object, C extends { items?: I[] }>(content: C): C {
  return content.items === undefined
    ? content
    : { ...content, items: content.items.map((item) => ({ workInProgress: false, ...item })) };
}
