// Keep the app interactive while the React Markdown bundle downloads.
(() => {
  const pending = new Map();
  window.DigiMarkdown = {
    pending,
    render(element, text) { element.classList.add('markdown-content'); element.textContent = text; pending.set(element, text); },
    dispose(container) { for (const element of pending.keys()) if (container === element || container.contains(element)) pending.delete(element); },
  };
})();
