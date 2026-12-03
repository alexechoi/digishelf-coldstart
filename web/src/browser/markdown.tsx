import { createRoot, type Root } from "react-dom/client";
import { Markdown } from "./markdown-content";

const roots = new Map<HTMLElement, Root>();
const renderer = {
  render(element: HTMLElement, text: string) {
    element.classList.add("markdown-content");
    let root = roots.get(element);
    if (!root) { root = createRoot(element); roots.set(element, root); }
    root.render(<Markdown text={text} />);
  },
  dispose(container: HTMLElement) {
    for (const [element, root] of roots) if (container === element || container.contains(element)) { root.unmount(); roots.delete(element); }
  },
};
const waiting = (window as unknown as { DigiMarkdown?: { pending?: Map<HTMLElement, string> } }).DigiMarkdown?.pending;
Object.assign(window, { DigiMarkdown: renderer });
if (waiting) for (const [element, text] of waiting) if (element.isConnected) renderer.render(element, text);
document.addEventListener("willowbaypanelchange", () => {
  for (const [element, root] of roots) if (!element.isConnected) { root.unmount(); roots.delete(element); }
});
window.dispatchEvent(new Event("digishelf:markdown-ready"));
