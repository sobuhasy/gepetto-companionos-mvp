import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

/** No CORS allowance. Check Host as well as Origin to block DNS rebinding. */
export function guardLocalRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const expectedPort = req.socket.localPort;
    const hosts = [`127.0.0.1:${expectedPort}`, `localhost:${expectedPort}`];
    const origin = req.headers.origin;
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
    let status = 403;
    let allowed = local && hosts.includes(req.headers.host || '')
        && (origin === undefined || origin === `http://${req.headers.host}`)
        && !['cross-site'].includes(String(req.headers['sec-fetch-site']));
    if (allowed && process.env['GEPETTO_DESKTOP'] === '1') {
        const expected = Buffer.from(process.env['GEPETTO_SESSION_TOKEN'] || '');
        const received = Buffer.from(String(req.headers['x-gepetto-session'] || ''));
        allowed = expected.length >= 32 && received.length === expected.length && timingSafeEqual(expected, received);
        status = 401;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (allowed) return true;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: status === 401 ? 'This private CompanionOS session requires authentication.' : 'Only the local CompanionOS workspace may access this server.' }));
    return false;
}
