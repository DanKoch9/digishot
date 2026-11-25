import type { ServerEnv } from '../env.ts';

export const ADMIN_ORIGIN = 'https://admin.trydigishot.com';
export const DEV_ADMIN_ORIGIN = 'https://dev.admin.trydigishot.com';

/** Match each admin hostname to its environment; never expose production D1 on dev. */
export function hasAdminRequestHost(request: Request, env: Pick<ServerEnv, 'ENVIRONMENT'>): boolean {
    const url = new URL(request.url);
    if (env.ENVIRONMENT === 'local') {
        return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
            && ['http:', 'https:'].includes(url.protocol);
    }
    return (env.ENVIRONMENT === 'production' && url.origin === ADMIN_ORIGIN)
        || (env.ENVIRONMENT === 'preview' && url.origin === DEV_ADMIN_ORIGIN);
}

/** Separate secret bindings prevent a shared Preview secret from granting production access. */
export function adminPasswordHash(env: Pick<ServerEnv, 'ENVIRONMENT' | 'EMAIL_ADMIN_TOKEN' | 'EMAIL_ADMIN_TOKEN_DEV'>): string | undefined {
    if (env.ENVIRONMENT === 'production') return env.EMAIL_ADMIN_TOKEN;
    if (env.ENVIRONMENT === 'preview' || env.ENVIRONMENT === 'local') return env.EMAIL_ADMIN_TOKEN_DEV;
    return undefined;
}
