// Tiny DOM helpers to keep the menu screens terse (matching the project's
// hand-rolled, no-framework UI style).

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  css = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (css) node.style.cssText = css;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(label: string, onClick: () => void, css = ''): HTMLButtonElement {
  const b = el('button', BTN_CSS + css, label);
  b.onclick = onClick;
  return b;
}

export const BTN_CSS =
  'pointer-events:auto;padding:12px 22px;font-size:15px;font-weight:700;border:none;border-radius:10px;' +
  'background:#ffcc44;color:#181818;cursor:pointer;transition:transform .08s;';

export const GHOST_BTN_CSS =
  'pointer-events:auto;padding:10px 18px;font-size:14px;font-weight:600;border:1px solid rgba(255,255,255,0.2);' +
  'border-radius:10px;background:rgba(255,255,255,0.06);color:#eee;cursor:pointer;';

export const RARITY_COLORS: Record<string, string> = {
  common: '#9aa0aa',
  rare: '#4aa3ff',
  epic: '#c06bff',
  legendary: '#ffb534',
};

export function clear(node: HTMLElement): void {
  node.innerHTML = '';
}
