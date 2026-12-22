type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | EventListener | undefined>;

/** Creates an element: el("button", { class: "tape", onclick: … }, "Save"). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === "function") node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}
export const clear = (node: Element, ...children: Child[]) => node.replaceChildren(...children.filter((c): c is Node | string => !!c));

/** Puts the element's anchor point (as fractions of its size) at a screen position, inside the window. */
export function pin(node: HTMLElement, x: number, y: number, ax = 0.5, ay = 0.5, margin = 12, turn = 0) {
  const w = node.offsetWidth, h = node.offsetHeight;
  const left = Math.min(Math.max(x - w * ax, margin), innerWidth - w - margin), top = Math.min(Math.max(y - h * ay, margin), innerHeight - h - margin);
  const value = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)${turn ? ` rotate(${turn}deg)` : ""}`;
  if (node.dataset.at !== value) { node.dataset.at = value; node.style.transform = value; }
}
/** Lays an invisible touch area over something that is drawn in the room. */
export function cover(node: HTMLElement, x0: number, y0: number, x1: number, y1: number) {
  const w = Math.max(48, x1 - x0), h = Math.max(48, y1 - y0), x = (x0 + x1 - w) / 2, y = (y0 + y1 - h) / 2;
  const value = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`, size = `${w.toFixed(0)}x${h.toFixed(0)}`;
  if (node.dataset.at !== value) { node.dataset.at = value; node.style.transform = value; }
  if (node.dataset.size !== size) { node.dataset.size = size; node.style.width = `${w.toFixed(0)}px`; node.style.height = `${h.toFixed(0)}px`; }
}
