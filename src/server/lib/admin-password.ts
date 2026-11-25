import { deriveKey } from '@stablelib/pbkdf2';
import { SHA256 } from '@stablelib/sha256';
import { timingSafeEqual } from 'node:crypto';

export const ADMIN_PASSWORD_ITERATIONS = 600_000;

/** Format: pbkdf2-sha256:<iterations>:<hex salt>:<hex 32-byte digest>. */
export function parseAdminPasswordHash(encoded: string | undefined) {
    if (!encoded || encoded.length > 256) return null;
    const match = /^pbkdf2-sha256:([1-9][0-9]{5,6}):([0-9a-f]{32,64}):([0-9a-f]{64})$/.exec(encoded);
    if (!match) return null;
    const [, count, saltText, hashText] = match;
    const iterations = Number(count);
    if (!Number.isSafeInteger(iterations) || iterations < ADMIN_PASSWORD_ITERATIONS || iterations > 1_000_000
        || saltText.length % 2 !== 0) return null;
    const decode = (value: string) => Uint8Array.from(value.match(/../g)!, pair => parseInt(pair, 16));
    return { iterations, salt: decode(saltText), expected: decode(hashText) };
}

export function verifyAdminPassword(password: string, encoded: string): boolean {
    const parsed = parseAdminPasswordHash(encoded);
    if (!parsed) return false;
    const bytes = new TextEncoder().encode(password);
    let actual: Uint8Array | undefined;
    try {
        // Run only in the login DO. This avoids the native Workers PBKDF2
        // iteration ceiling without weakening the 600,000-iteration minimum.
        actual = deriveKey(SHA256, bytes, parsed.salt, parsed.iterations, 32);
        return timingSafeEqual(actual, parsed.expected);
    } finally {
        bytes.fill(0);
        actual?.fill(0);
    }
}
