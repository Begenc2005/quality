/** Small building blocks of the modern interface. */
import { el } from "../dom.ts";
import { motion } from "../spring.ts";

const paths = {
  back: "M14.5 5.5 8 12l6.5 6.5",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  camera: "M4 8.5A1.5 1.5 0 0 1 5.5 7h2.3l1.4-2.2h5.6L16.2 7h2.3A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5zM12 16.2a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8z",
  photo: "M5.5 4.5h13a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V6a1.5 1.5 0 0 1 1.5-1.5zM4.5 16.5l4.7-4.7 4 4 2.3-2.3 4 4M15 9.3h.01",
  look: "M12 4a8 8 0 1 0 0 16zM12 4a8 8 0 0 1 0 16",
  swap: "M5 9.5a7.5 7.5 0 0 1 13.3-2.2M19 4v4h-4M19 14.5a7.5 7.5 0 0 1-13.3 2.2M5 20v-4h4",
  flash: "M13 3.5 6 13.5h5l-1 7 7-10h-5z",
  share: "M12 15V4.5M8 8l4-4 4 4M5.5 12v6A1.5 1.5 0 0 0 7 19.5h10a1.5 1.5 0 0 0 1.5-1.5v-6",
  bin: "M5 7h14M9.5 7V4.5h5V7M7 7l.8 12.5h8.4L17 7M10.5 10.5v5.5M13.5 10.5v5.5",
  plus: "M12 5v14M5 12h14",
  check: "M5.5 12.5l4.3 4.3L18.5 8",
  grips: "M9.5 7.5 5 12l4.5 4.5M14.5 7.5 19 12l-4.5 4.5",
};
export type IconName = keyof typeof paths;
export function icon(name: IconName): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("class", "icon");
  s.setAttribute("aria-hidden", "true");
  p.setAttribute("d", paths[name]);
  s.append(p);
  return s;
}

/** New words come into focus where the old ones were. */
export function words(node: HTMLElement, text: string) {
  if (node.textContent === text) return;
  const first = !node.textContent;
  node.textContent = text;
  if (!first && !motion.reduced) node.animate([{ opacity: 0.1, filter: "blur(5px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 300, easing: "ease-out" });
}

export interface Choice<T> { node: HTMLElement; set(value: T): void; settle(): void }
/** One of several: the highlight glides to the chosen one. */
export function choice<T extends string | number>(label: string, kind: string, options: { value: T; name: string; about?: string; say?: string }[], pick: (value: T) => void): Choice<T> {
  let now = 0;
  const pill = el("i", { class: "pill" });
  const buttons = options.map((o, i) => el("button", {
    role: "radio", "aria-label": o.say ?? (o.about ? `${o.name}. ${o.about}` : false),
    onclick: () => pick(o.value),
    onkeydown: (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[(e as KeyboardEvent).key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      const at = Math.min(Math.max(i + step, 0), options.length - 1);
      pick(options[at].value);
      buttons[at].focus();
    },
  }, el("b", {}, o.name), o.about && el("small", {}, o.about)));
  const node = el("div", { class: `choice ${kind}`, role: "radiogroup", "aria-label": label }, pill, ...buttons);
  const settle = () => {
    const b = buttons[now];
    if (!b.offsetWidth) return;
    pill.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
    pill.style.width = `${b.offsetWidth}px`;
    pill.style.height = `${b.offsetHeight}px`;
    requestAnimationFrame(() => pill.classList.add("ready"));      // the first time it is simply there
  };
  return {
    node, settle,
    set(value) {
      now = Math.max(0, options.findIndex((o) => o.value === value));
      buttons.forEach((b, i) => { b.setAttribute("aria-checked", String(i === now)); b.tabIndex = i === now ? 0 : -1; });
      settle();
    },
  };
}
