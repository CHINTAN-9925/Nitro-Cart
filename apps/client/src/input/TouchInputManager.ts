import type { PlayerInput } from '@nitro-clash/shared';

/**
 * On-screen touch controls for mobile (Feature 5.7): a dynamic left-side
 * steering/throttle joystick and right-side fire/brake buttons, producing the
 * same normalized `PlayerInput` the keyboard/gamepad manager does.
 *
 * NOTE: Phase-5 scaffold. The control layout, dead-zones, and aim-assist feel
 * are HUMAN sign-off on a real phone (PH-P5-mobile) and are not auto-evaluated.
 */
export function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
}

interface Joystick {
  x: number; // -1..1
  y: number; // -1..1 (up = -1)
}

export class TouchInputManager {
  private inputSeq = 0;
  private joystick: Joystick = { x: 0, y: 0 };
  private firePressed = false;
  private brakePressed = false;
  private origin: { x: number; y: number } | null = null;
  private readonly radius = 60; // px travel for full deflection

  constructor(private readonly container: HTMLElement) {
    container.addEventListener('touchstart', this.onStart, { passive: false });
    container.addEventListener('touchmove', this.onMove, { passive: false });
    container.addEventListener('touchend', this.onEnd, { passive: false });
  }

  private isLeftHalf(x: number): boolean {
    return x < window.innerWidth / 2;
  }

  private onStart = (e: TouchEvent): void => {
    for (const t of Array.from(e.changedTouches)) {
      if (this.isLeftHalf(t.clientX)) this.origin = { x: t.clientX, y: t.clientY };
      else this.firePressed = true;
    }
  };

  private onMove = (e: TouchEvent): void => {
    if (!this.origin) return;
    for (const t of Array.from(e.changedTouches)) {
      if (!this.isLeftHalf(t.clientX)) continue;
      const dx = (t.clientX - this.origin.x) / this.radius;
      const dy = (t.clientY - this.origin.y) / this.radius;
      this.joystick = { x: clamp(dx, -1, 1), y: clamp(dy, -1, 1) };
    }
  };

  private onEnd = (e: TouchEvent): void => {
    for (const t of Array.from(e.changedTouches)) {
      if (this.isLeftHalf(t.clientX)) {
        this.origin = null;
        this.joystick = { x: 0, y: 0 };
      } else {
        this.firePressed = false;
      }
    }
  };

  poll(): PlayerInput {
    this.inputSeq++;
    return {
      seq: this.inputSeq,
      timestamp: Date.now(),
      steering: this.joystick.x,
      throttle: -this.joystick.y, // up = forward
      brake: this.brakePressed,
      fire: this.firePressed,
      aimAngle: Math.atan2(this.joystick.x, -this.joystick.y),
    };
  }

  dispose(): void {
    this.container.removeEventListener('touchstart', this.onStart);
    this.container.removeEventListener('touchmove', this.onMove);
    this.container.removeEventListener('touchend', this.onEnd);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
