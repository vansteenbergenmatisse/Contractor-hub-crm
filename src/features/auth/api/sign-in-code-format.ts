// The sign-in code's shape, without node:crypto, so the /sign-in form can normalise what is typed.
// 8 characters from 31 (about 40 bits), uppercase only, without the look-alikes 0, O, 1, I and L.
// Shown as XXXX-XXXX.
export const SIGN_IN_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const SIGN_IN_CODE_LENGTH = 8;

const CODE_PATTERN = new RegExp(`^[${SIGN_IN_CODE_ALPHABET}]{${SIGN_IN_CODE_LENGTH}}$`);
// Spaces and any dash a phone keyboard may type (hyphen, non-breaking hyphen, en and em dash, minus).
const SEPARATORS = /[\s\-‐‑‒–—−]/g;

export const formatSignInCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

// What the person typed back to the stored form: uppercase, no spaces or dashes. Null when it cannot be
// a code (wrong length or a character outside the alphabet).
export function normalizeSignInCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.replace(SEPARATORS, "").toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}
