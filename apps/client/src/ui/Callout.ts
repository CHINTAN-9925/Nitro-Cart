/**
 * Big center-screen event banners ("ON FIRE", "REVENGE!", "NOVA READY") —
 * the celebration layer of the in-match loops. Queued so simultaneous events
 * play one after another instead of stacking into noise. Pure DOM.
 */

let container: HTMLDivElement | null = null;
const queue: { text: string; color: string }[] = [];
let showing = false;

function ensureContainer(): HTMLDivElement {
  if (container) return container;
  container = document.createElement('div');
  container.style.cssText =
    'position:fixed;top:26%;left:50%;transform:translateX(-50%);z-index:950;' +
    'pointer-events:none;display:flex;flex-direction:column;align-items:center;';
  document.body.append(container);
  return container;
}

function playNext(): void {
  const next = queue.shift();
  if (!next) {
    showing = false;
    return;
  }
  showing = true;
  const el = document.createElement('div');
  el.textContent = next.text;
  el.style.cssText =
    'font:900 34px/1.1 system-ui,sans-serif;letter-spacing:0.12em;text-transform:uppercase;' +
    `color:${next.color};text-shadow:0 0 18px ${next.color}aa,0 2px 8px rgba(0,0,0,0.8);` +
    'opacity:0;transform:scale(1.6);transition:opacity 0.12s ease-out,transform 0.18s cubic-bezier(0.2,1.6,0.4,1);';
  ensureContainer().append(el);

  requestAnimationFrame(() => {
    el.style.opacity = '1';
    el.style.transform = 'scale(1)';
  });
  setTimeout(() => {
    el.style.transition = 'opacity 0.3s ease-in,transform 0.3s ease-in';
    el.style.opacity = '0';
    el.style.transform = 'scale(0.9) translateY(-12px)';
  }, 950);
  setTimeout(() => {
    el.remove();
    playNext();
  }, 1250);
}

/** Enqueue a banner. Colors are CSS strings ('#ff9a3c'). */
export function showCallout(text: string, color = '#ffffff'): void {
  queue.push({ text, color });
  if (!showing) playNext();
}
