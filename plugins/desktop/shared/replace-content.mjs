export function replaceContent(container, ...children) {
  container.textContent = ''
  container.append(...children)
}
