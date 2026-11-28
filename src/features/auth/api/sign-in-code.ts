import { createHmac, randomBytes } from "node:crypto";
import { SIGN_IN_CODE_ALPHABET, SIGN_IN_CODE_LENGTH } from "./sign-in-code-format";

export { formatSignInCode, normalizeSignInCode, SIGN_IN_CODE_ALPHABET, SIGN_IN_CODE_LENGTH } from "./sign-in-code-format";

// "Sign in with a code": a short code made together with a pairing link, for a device that cannot open
// the link. An iPhone or iPad Home Screen app has its own cookies and no address bar, so the person types
// the code on /sign-in instead. Only an HMAC of the code (keyed with the Better Auth secret) is stored, so
// a copy of the verification table alone does not let anyone test codes offline.

// Crypto-random with rejection sampling, so every character is equally likely (no modulo bias).
export function newSignInCode(): string {
  const limit = 256 - (256 % SIGN_IN_CODE_ALPHABET.length);
  let code = "";
  while (code.length < SIGN_IN_CODE_LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte >= limit) continue;
      code += SIGN_IN_CODE_ALPHABET[byte % SIGN_IN_CODE_ALPHABET.length];
      if (code.length === SIGN_IN_CODE_LENGTH) break;
    }
  }
  return code;
}

export const hashSignInCode = (code: string, secret: string) => createHmac("sha256", secret).update(`sign-in-code:${code}`).digest("hex");
