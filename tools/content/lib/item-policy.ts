// Keep item policy separate from the product's scarcity tables so any mod can use it.
export function itemPack<T extends object>(content: T & { items?: readonly object[] }) {
  if (content.items === undefined) {
    return content;
  }
  return { ...content, items: content.items.map((item) => ({ workInProgress: false, ...item })) };
}
