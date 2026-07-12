// Small validation + sanitization helpers used across routes.

/** Strip markup-significant chars + control chars and clamp length so display
 *  names can't carry HTML into the kill feed / scoreboard (XSS-safe by
 *  construction). */
export function sanitizeDisplayName(raw: string): string {
  const noControl = Array.from(raw)
    .filter((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c >= 0x20 && c !== 0x7f; // drop C0 controls + DEL
    })
    .join('');
  return noControl.replace(/[<>&"'`]/g, '').trim().slice(0, 32);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isValidEmail(email: string): boolean {
  return typeof email === 'string' && email.length <= 255 && EMAIL_RE.test(email);
}

/** Password policy: 8+ chars (playbook 4.2). */
export function isValidPassword(pw: string): boolean {
  return typeof pw === 'string' && pw.length >= 8 && pw.length <= 200;
}

/** A short, friendly random guest name, e.g. "Racer4821". */
export function randomGuestName(): string {
  const adjectives = ['Racer', 'Nitro', 'Turbo', 'Drift', 'Blaze', 'Bolt', 'Ace', 'Rocket'];
  const a = adjectives[Math.floor(Math.random() * adjectives.length)];
  return `${a}${Math.floor(1000 + Math.random() * 9000)}`;
}

/** HTTP error with a status code, thrown by services and mapped by the error handler. */
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
