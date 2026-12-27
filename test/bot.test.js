import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../lib/app.js';
import { Bot } from '../lib/bot.js';
import { Facebook } from '../lib/facebook.js';
import { hasKeyword, pickReply } from '../lib/match.js';
import { Store } from '../lib/store.js';

const config = { pageId: '1', appSecret: 's3cret', verifyToken: 'verify', adminPassword: 'long-password' };
const base = { enabled: true, defaultMessage: 'عام', publicReply: '', priceKeywords: ['سعر', 'بكم'], priceTemplate: 'سعر المتر {price} دينار', rules: [] };

function setup(t, { settings = base, respond = () => [200, {}], dir } = {}) {
  dir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'bot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body ?? 'null'), auth: init.headers.authorization });
    const [code, data] = respond(calls.length, url);
    return new Response(JSON.stringify(data), { status: code });
  };
  const store = new Store(dir);
  store.saveSettings(settings);
  const facebook = new Facebook({ pageId: '1', token: 'tok', fetchImpl });
  const bot = new Bot({ store, facebook, delays: [1, 1] });
  return { dir, calls, store, bot, facebook };
}
const comment = (o = {}) => ({ id: '9_1', postId: '1_9', userId: '7', userName: 'x', text: 'السعر', isNested: false, ...o });

test('Arabic spelling variants match', () => {
  assert.ok(hasKeyword('بِكَم؟', 'بكم'));
  assert.ok(hasKeyword('شن السـعر يا خوي', 'سعر'));
  assert.ok(hasKeyword('PRICE pls', 'price'));
  assert.ok(hasKeyword('كم؟', 'كم'));
  assert.ok(!hasKeyword('السلام عليكم', 'كم'));
});

test('each post answers with its own price', () => {
  const s = {
    ...base,
    prices: { '1_9': { price: '850' }, '1_10': { price: '320' } },
    rules: [{ keywords: ['توصيل'], message: 'توصيل' }],
  };
  assert.equal(pickReply(s, { text: 'السعر', postId: '1_9' }), 'سعر المتر 850 دينار');
  assert.equal(pickReply(s, { text: 'بكم', postId: '1_10', isNested: true }), 'سعر المتر 320 دينار');
  assert.equal(pickReply(s, { text: 'السعر', postId: '1_11' }), 'عام');
  assert.equal(pickReply(s, { text: 'فيه توصيل', postId: '1_9' }), 'توصيل');
  assert.equal(pickReply(s, { text: 'بكم وفيه توصيل', postId: '1_9' }), 'سعر المتر 850 دينار\n\nتوصيل');
  assert.equal(pickReply(s, { text: 'حلو', postId: '1_9', isNested: true }), null);
  assert.equal(pickReply(s, { text: 'حلو', postId: '1_9' }), 'عام');
  const any = { ...s, anyComment: true };
  assert.equal(pickReply(any, { text: 'حلو', postId: '1_9' }), 'سعر المتر 850 دينار');
  assert.equal(pickReply(any, { text: '', postId: '1_9' }), 'سعر المتر 850 دينار');
  assert.equal(pickReply(any, { text: 'توصيل', postId: '1_9' }), 'توصيل');
  assert.equal(pickReply(any, { text: 'حلو', postId: '1_11' }), 'عام');
});

test('prices are saved one by one and survive a settings save', (t) => {
  const { store, dir } = setup(t);
  store.savePrice('1_9', '850');
  store.savePrice('1_10', '320');
  store.savePrice('1_10', '');
  store.saveSettings(base);
  assert.deepEqual(new Store(dir).settings.prices, { '1_9': { price: '850' } });
  assert.throws(() => store.savePrice('__proto__', '1'));
});

test('sends private reply, then public reply, once per comment', async (t) => {
  const { bot, calls, store } = setup(t, { settings: { ...base, publicReply: 'تم' } });
  await Promise.all(bot.accept([comment()]));
  await Promise.all(bot.accept([comment(), comment({ id: '9_2' })]));
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/1\/messages$/);
  assert.deepEqual(calls[0].body, { recipient: { comment_id: '9_1' }, message: { text: 'عام' } });
  assert.equal(calls[0].auth, 'Bearer tok');
  assert.match(calls[1].url, /\/9_1\/comments$/);
  assert.equal(store.jobs.get('9_1').status, 'sent');
});

test('retries temporary errors, not permanent ones, and never posts publicly on failure', async (t) => {
  const a = setup(t, { respond: (n) => (n === 1 ? [500, { error: { code: 2, message: 'tmp' } }] : [200, {}]) });
  await Promise.all(a.bot.accept([comment()]));
  assert.equal(a.calls.length, 2);
  assert.equal(a.store.jobs.get('9_1').status, 'sent');

  const b = setup(t, { settings: { ...base, publicReply: 'تم' }, respond: () => [400, { error: { code: 10, message: 'no permission' } }] });
  await Promise.all(b.bot.accept([comment()]));
  assert.equal(b.calls.length, 1);
  assert.equal(b.store.jobs.get('9_1').error, 'no permission');
});

test('pending jobs survive a restart', async (t) => {
  const a = setup(t);
  a.store.jobs.set('9_1', { ...comment(), message: 'عام', publicReply: '', status: 'pending', attempts: 0, error: '', at: Date.now() });
  a.store.saveJobs();
  const b = setup(t, { dir: a.dir });
  await Promise.all(b.bot.resume());
  assert.equal(b.calls.length, 1);
});

test('HTTP: webhook verification, signature, page loop guard, admin login', async (t) => {
  const { store, bot, facebook, calls } = setup(t);
  const server = createApp({ config, store, bot, facebook, status: {} });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const url = `http://localhost:${server.address().port}`;

  const verify = (tok) => fetch(`${url}/webhook?hub.mode=subscribe&hub.verify_token=${tok}&hub.challenge=42`);
  assert.equal(await (await verify('verify')).text(), '42');
  assert.equal((await verify('bad')).status, 403);

  const value = (from, id) => ({ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: id, post_id: '1_9', parent_id: '1_9', from: { id: from }, message: 'بكم' } });
  const body = JSON.stringify({ object: 'page', entry: [{ id: '1', changes: [value('7', '9_1'), value('1', '9_2')] }] });
  const sig = `sha256=${crypto.createHmac('sha256', 's3cret').update(body).digest('hex')}`;
  const hook = (s) => fetch(`${url}/webhook`, { method: 'POST', body, headers: { 'x-hub-signature-256': s } });
  assert.equal((await hook('sha256=bad')).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await hook(sig)).status, 200);
  assert.deepEqual(calls.map((c) => c.body.recipient.comment_id), ['9_1']);

  assert.equal((await fetch(`${url}/api/state`)).status, 401);
  const authorization = `Basic ${Buffer.from('admin:long-password').toString('base64')}`;
  assert.equal((await fetch(url, { headers: { authorization } })).status, 200);
  const put = (headers, b) => fetch(`${url}/api/settings`, { method: 'PUT', headers: { authorization, ...headers }, body: JSON.stringify(b) });
  assert.equal((await put({}, base)).status, 403);
  assert.equal((await put({ 'x-admin': '1' }, { ...base, priceTemplate: 'بدون سعر' })).status, 400);
  assert.equal((await put({ 'x-admin': '1' }, { ...base, defaultMessage: 'جديد' })).status, 200);
  assert.equal(store.settings.defaultMessage, 'جديد');
  const price = await fetch(`${url}/api/price`, { method: 'PUT', headers: { authorization, 'x-admin': '1' }, body: JSON.stringify({ postId: '1_9', price: '850' }) });
  assert.equal(price.status, 200);
  assert.equal(store.settings.prices['1_9'].price, '850');
});
