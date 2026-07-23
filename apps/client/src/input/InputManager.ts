import type { PlayerInput } from '@nitro-clash/shared';

/**
 * Unified input: keyboard + gamepad, producing a normalized PlayerInput each
 * frame. Gamepad overrides keyboard when connected. Mouse position feeds
 * aimAngle (world-space) for later weapon aiming.
 */
export class InputManager {
  private keys = new Set<string>();
  private gamepadIndex: number | null = null;
  private inputSeq = 0;
  // Default to screen centre so a player who never touches the mouse (keyboard /
  // gamepad only) reports aimAngle 0 — i.e. "fire straight ahead" — instead of a
  // stray bearing toward the top-left corner (mouse 0,0).
  private mouseX = typeof window !== 'undefined' ? window.innerWidth / 2 : 0;
  private mouseY = typeof window !== 'undefined' ? window.innerHeight / 2 : 0;

  constructor() {
    window.addEventListener('keydown', (e) => {
      // Avoid page scroll on arrows/space.
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    window.addEventListener('gamepadconnected', (e: GamepadEvent) => {
      this.gamepadIndex = e.gamepad.index;
    });
    window.addEventListener('gamepaddisconnected', (e: GamepadEvent) => {
      if (this.gamepadIndex === e.gamepad.index) this.gamepadIndex = null;
    });

    window.addEventListener('mousemove', (e: MouseEvent) => {
      this.mouseX = e.clientX;
      this.mouseY = e.clientY;
    });
  }

  private getGamepad(): Gamepad | null {
    if (this.gamepadIndex === null) return null;
    const pads = navigator.getGamepads?.() ?? [];
    return pads[this.gamepadIndex] ?? null;
  }

  poll(): PlayerInput {
    this.inputSeq++;

    let throttle = 0;
    let steering = 0;
    let brake = false;
    let fire = false;
    let ult = false;

    // Keyboard
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) throttle = 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) throttle = -1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) steering = -1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) steering = 1;
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) brake = true;
    if (this.keys.has('KeyF') || this.keys.has('Space')) fire = true;
    if (this.keys.has('KeyQ')) ult = true; // Nitro Nova (when the meter is full)

    // Gamepad overrides keyboard when present
    const pad = this.getGamepad();
    if (pad) {
      const axes = pad.axes;
      const buttons = pad.buttons;
      if (Math.abs(axes[0] ?? 0) > 0.15) steering = clamp(axes[0], -1, 1);
      const rt = buttons[7]?.value ?? 0;
      const lt = buttons[6]?.value ?? 0;
      if (rt > 0.05) throttle = rt;
      else if (buttons[0]?.pressed) throttle = 1; // A as fallback accelerate
      if (lt > 0.5 || buttons[1]?.pressed) brake = true; // LT or B brakes
      if (buttons[5]?.pressed || buttons[2]?.pressed) fire = true; // RB / X fires
      if (buttons[3]?.pressed) ult = true; // Y unleashes the ultimate
    }

    return {
      seq: this.inputSeq,
      timestamp: Date.now(),
      throttle: clamp(throttle, -1, 1),
      steering: clamp(steering, -1, 1),
      brake,
      fire,
      ult,
      aimAngle: this.computeAimAngle(),
    };
  }

  /** World-space aim angle derived from mouse offset from screen center. */
  private computeAimAngle(): number {
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    return Math.atan2(this.mouseX - cx, -(this.mouseY - cy));
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
