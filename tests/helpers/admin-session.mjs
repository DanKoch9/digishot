import { createHash } from 'node:crypto';

// Independently generated with Node's native PBKDF2, not the application KDF.
export const PASSWORD_HASH = 'pbkdf2-sha256:600000:30313233343536373839616263646566:6c4a646aad10d067add5fb79d9078a16da83d50f81670a8e7593b249e6d94936';
export const PASSWORD = 'correct horse battery staple';
export const SESSION_TOKEN = 'a'.repeat(64);
export const DEV_SESSION_TOKEN = 'b'.repeat(64);
export const digest = value => createHash('sha256').update(value).digest('hex');

export function seedAdminSession(db, env, origin, token = SESSION_TOKEN) {
    const secret = env.ENVIRONMENT === 'production' ? env.EMAIL_ADMIN_TOKEN : env.EMAIL_ADMIN_TOKEN_DEV;
    db.sqlite.prepare(`INSERT OR REPLACE INTO admin_sessions (token_hash, environment, origin, credential_hash, expires_at)
        VALUES (?, ?, ?, ?, ?)`).run(digest(token), env.ENVIRONMENT, origin, digest(secret), Date.now() + 28_800_000);
    return `${env.ENVIRONMENT === 'local' ? 'digishot-admin-local' : '__Host-digishot-admin'}=${token}`;
}
