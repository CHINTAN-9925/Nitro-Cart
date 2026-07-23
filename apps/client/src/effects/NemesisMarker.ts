import * as THREE from 'three';

/**
 * A red skull billboard hovering over your NEMESIS — the player who last
 * killed you. Purely visual, per-client (each player sees only their own
 * nemesis). The Engine moves it over the target kart each frame; killing
 * them (or them leaving) hides it.
 */
export class NemesisMarker {
  private readonly sprite: THREE.Sprite;
  private pulse = 0;

  constructor(scene: THREE.Scene) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.font = '96px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ff2233';
    ctx.shadowBlur = 18;
    ctx.fillStyle = '#ff3344';
    ctx.fillText('☠', 64, 70); // skull & crossbones

    const texture = new THREE.CanvasTexture(canvas);
    this.sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
    );
    this.sprite.scale.set(1.1, 1.1, 1);
    this.sprite.visible = false;
    scene.add(this.sprite);
  }

  /** Park the marker over a kart position (call each frame while tracking). */
  showAt(pos: THREE.Vector3): void {
    this.sprite.visible = true;
    this.sprite.position.set(pos.x, pos.y + 1.9 + Math.sin(this.pulse * 3) * 0.12, pos.z);
  }

  hide(): void {
    this.sprite.visible = false;
  }

  update(dt: number): void {
    this.pulse += dt;
    const s = 1.1 + Math.sin(this.pulse * 3) * 0.08;
    this.sprite.scale.set(s, s, 1);
  }
}
