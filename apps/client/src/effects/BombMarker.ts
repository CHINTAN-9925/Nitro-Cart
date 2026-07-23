import * as THREE from 'three';

/**
 * The Timebomb carrier's tell: a bomb billboard hovering over whoever is "it",
 * pulsing faster (and redder) as the fuse runs down. Everyone sees the same
 * marker — the carrier is public information, that's what makes people scatter.
 * The Engine parks it over the carrier kart each frame (NemesisMarker pattern).
 */
export class BombMarker {
  private readonly sprite: THREE.Sprite;
  private pulse = 0;
  /** 0..1 fraction of fuse remaining (drives pulse rate + tint). */
  private urgency = 0;

  constructor(scene: THREE.Scene) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.font = '92px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ff5522';
    ctx.shadowBlur = 20;
    ctx.fillText('💣', 64, 70);

    const texture = new THREE.CanvasTexture(canvas);
    this.sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
    );
    this.sprite.scale.set(1.2, 1.2, 1);
    this.sprite.visible = false;
    scene.add(this.sprite);
  }

  /** Park the marker over a kart (call each frame while the bomb is armed). */
  showAt(pos: THREE.Vector3, fuseRemainingMs: number, fuseTotalMs: number): void {
    this.sprite.visible = true;
    this.urgency = 1 - Math.max(0, Math.min(1, fuseRemainingMs / fuseTotalMs));
    this.sprite.position.set(pos.x, pos.y + 2.0 + Math.sin(this.pulse * 4) * 0.1, pos.z);
  }

  hide(): void {
    this.sprite.visible = false;
  }

  update(dt: number): void {
    // Pulse 3 Hz cold → ~9 Hz in the final seconds, blinking red-hot.
    this.pulse += dt * (1 + this.urgency * 2);
    const s = 1.2 + Math.sin(this.pulse * 6) * (0.1 + this.urgency * 0.18);
    this.sprite.scale.set(s, s, 1);
    const mat = this.sprite.material as THREE.SpriteMaterial;
    mat.color.setHSL(0, this.urgency, 1 - this.urgency * 0.25);
  }
}
