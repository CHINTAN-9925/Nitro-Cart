/** Centered aim crosshair (CSS only). */
export function createCrosshair(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:50%;left:50%;width:18px;height:18px;' +
    'transform:translate(-50%,-50%);opacity:0.5;';
  el.innerHTML =
    '<div style="position:absolute;top:50%;left:0;width:100%;height:2px;background:#fff;transform:translateY(-50%)"></div>' +
    '<div style="position:absolute;left:50%;top:0;height:100%;width:2px;background:#fff;transform:translateX(-50%)"></div>';
  return el;
}
