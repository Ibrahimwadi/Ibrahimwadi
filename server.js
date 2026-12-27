import { createApp } from './lib/app.js';
import { Bot } from './lib/bot.js';
import { Facebook } from './lib/facebook.js';
import { Store } from './lib/store.js';

const env = process.env;
const missing = ['PAGE_ID', 'PAGE_ACCESS_TOKEN', 'APP_SECRET', 'VERIFY_TOKEN', 'ADMIN_PASSWORD'].filter((k) => !env[k]);
if (missing.length) {
  console.error(`ناقص في ملف .env: ${missing.join(', ')}`);
  process.exit(1);
}
if (env.ADMIN_PASSWORD.length < 10) {
  console.error('ADMIN_PASSWORD لازم تكون 10 حروف على الأقل');
  process.exit(1);
}

const store = new Store(env.DATA_DIR || 'data');
const facebook = new Facebook({
  pageId: env.PAGE_ID,
  token: env.PAGE_ACCESS_TOKEN,
  version: env.GRAPH_VERSION || undefined,
});
const bot = new Bot({ store, facebook });
const status = { connected: false, connectionError: '', lastWebhook: null };
const config = {
  pageId: env.PAGE_ID,
  appSecret: env.APP_SECRET,
  verifyToken: env.VERIFY_TOKEN,
  adminPassword: env.ADMIN_PASSWORD,
};

const port = Number(env.PORT) || 3000;
createApp({ config, store, bot, facebook, status }).listen(port, async () => {
  console.log(`المنظومة خدامة على المنفذ ${port}`);
  bot.resume();
  try {
    await facebook.subscribe();
    status.connected = true;
    console.log('تم ربط الصفحة بفيسبوك');
  } catch (err) {
    status.connectionError = err.message;
    console.error(`فشل ربط الصفحة: ${err.message}`);
  }
});
