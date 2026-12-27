import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { extractComments } from './bot.js';

const PAGE = fs.readFileSync(new URL('../public/admin.html', import.meta.url));
const MAX_BODY = 1024 * 1024;

function safeEqual(a, b) {
  const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

export function createApp({ config, store, bot, facebook, status }) {
  const send = (res, code, body, headers = {}) => {
    const isJson = typeof body === 'object' && !Buffer.isBuffer(body);
    res.writeHead(code, {
      'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  };

  const isAdmin = (req) => {
    const [scheme, value = ''] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Basic') return false;
    const decoded = Buffer.from(value, 'base64').toString('utf8');
    return safeEqual(decoded.slice(decoded.indexOf(':') + 1), config.adminPassword);
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;

    if (route === 'GET /health') return send(res, 200, 'ok');

    if (route === 'GET /webhook') {
      const q = url.searchParams;
      const ok = q.get('hub.mode') === 'subscribe' &&
        safeEqual(q.get('hub.verify_token') ?? '', config.verifyToken);
      return ok ? send(res, 200, q.get('hub.challenge') ?? '') : send(res, 403, 'Forbidden');
    }

    if (route === 'POST /webhook') {
      const raw = await readBody(req);
      const expected = `sha256=${crypto.createHmac('sha256', config.appSecret).update(raw).digest('hex')}`;
      if (!safeEqual(req.headers['x-hub-signature-256'] ?? '', expected)) {
        return send(res, 403, 'Bad signature');
      }
      status.lastWebhook = Date.now();
      // accept() has saved the jobs by the time it returns, so a crash after
      // this acknowledgement loses nothing.
      bot.accept(extractComments(parseJson(raw), config.pageId));
      return send(res, 200, 'EVENT_RECEIVED');
    }

    if (url.pathname === '/' || url.pathname.startsWith('/api/')) {
      if (!isAdmin(req)) {
        return send(res, 401, 'Login required', { 'www-authenticate': 'Basic realm="admin", charset="UTF-8"' });
      }
      if (route === 'GET /') {
        return send(res, 200, PAGE, {
          'content-type': 'text/html; charset=utf-8',
          'x-frame-options': 'DENY',
        });
      }
      if (route === 'GET /api/state') {
        const jobs = [...store.jobs.values()].slice(-50).reverse()
          .map(({ userName, text, status: s, error, at }) => ({ userName, text, status: s, error, at }));
        return send(res, 200, { settings: store.settings, status, jobs });
      }
      if (route === 'GET /api/posts') {
        try {
          return send(res, 200, await facebook.posts(url.searchParams.get('after') ?? ''));
        } catch (err) {
          return send(res, 502, { error: err.message });
        }
      }
      if (route === 'PUT /api/settings' || route === 'PUT /api/price') {
        // Another website cannot send this header without a CORS preflight we never grant.
        if (req.headers['x-admin'] !== '1') return send(res, 403, 'Forbidden');
        const input = parseJson(await readBody(req));
        try {
          if (url.pathname === '/api/price') store.savePrice(String(input?.postId), input?.price);
          else store.saveSettings(input);
        } catch (err) {
          return send(res, 400, { error: err.message });
        }
        return send(res, 200, { settings: store.settings });
      }
    }
    return send(res, 404, 'Not found');
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) console.error(err);
      if (!res.headersSent) send(res, err.status ?? 500, err.status ? err.message : 'Server error');
    });
  });
}
