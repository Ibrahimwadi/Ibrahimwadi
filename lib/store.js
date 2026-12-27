import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_SETTINGS = {
  enabled: false,
  anyComment: true,
  defaultMessage: '',
  publicReply: 'بعتنالك التفاصيل على الخاص',
  priceKeywords: ['سعر', 'بكم', 'كم', 'قداش', 'بقداش', 'ثمن', 'price'],
  priceTemplate: 'سعر المتر {price} دينار',
  rules: [
    { keywords: ['توصيل', 'توصلوا'], message: 'بخصوص التوصيل: اكتب لنا مدينتك ونعطوك التفاصيل.' },
    { keywords: ['مقاس', 'قياس'], message: 'بخصوص المقاسات: اكتب لنا مقاس المكان ونحسبوها لك.' },
  ],
  prices: {},
};
const MAX_JOBS = 5000;

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function text(v, max, label) {
  if (typeof v !== 'string') throw new Error(`${label}: قيمة غير صحيحة`);
  if (v.trim().length > max) throw new Error(`${label}: النص أطول من ${max} حرف`);
  return v.trim();
}

function words(list, label) {
  if (!Array.isArray(list)) throw new Error(`${label}: الكلمات غير صحيحة`);
  return list.map((k) => text(k, 100, label)).filter(Boolean);
}

/** Validates everything except prices, which are saved one at a time. */
export function cleanSettings(input) {
  if (!input || !Array.isArray(input.rules) || input.rules.length > 200) {
    throw new Error('الإعدادات غير صحيحة');
  }
  const settings = {
    enabled: input.enabled === true,
    anyComment: input.anyComment === true,
    defaultMessage: text(input.defaultMessage, 2000, 'الرسالة العامة'),
    publicReply: text(input.publicReply, 1000, 'الرد العلني'),
    priceKeywords: words(input.priceKeywords, 'كلمات السعر'),
    priceTemplate: text(input.priceTemplate, 1500, 'رسالة السعر'),
    rules: input.rules.map((r, i) => {
      const label = `القاعدة ${i + 1}`;
      const rule = {
        keywords: words(r?.keywords, label),
        message: text(r?.message, 2000, label),
      };
      if (!rule.message) throw new Error(`${label}: اكتب نص الرسالة`);
      if (!rule.keywords.length) throw new Error(`${label}: اكتب كلمة واحدة على الأقل`);
      return rule;
    }),
  };
  if (!settings.priceTemplate.includes('{price}')) {
    throw new Error('رسالة السعر لازم يكون فيها {price} في مكان السعر');
  }
  return settings;
}

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.settingsFile = path.join(dir, 'settings.json');
    this.jobsFile = path.join(dir, 'jobs.json');
    this.settings = readJson(this.settingsFile, DEFAULT_SETTINGS);
    this.jobs = new Map(readJson(this.jobsFile, []).map((j) => [j.id, j]));
  }

  saveSettings(input) {
    const settings = { ...cleanSettings(input), prices: this.settings.prices };
    writeJson(this.settingsFile, settings);
    this.settings = settings;
  }

  /** An empty price removes the post from the list. */
  savePrice(postId, value) {
    if (!/^\d+_\d+$/.test(postId)) throw new Error('رقم المنشور غير صحيح');
    const price = text(value, 100, 'السعر');
    const prices = { ...this.settings.prices };
    if (price) prices[postId] = { price };
    else delete prices[postId];
    const settings = { ...this.settings, prices };
    writeJson(this.settingsFile, settings);
    this.settings = settings;
  }

  saveJobs() {
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= MAX_JOBS) break;
      if (job.status !== 'pending') this.jobs.delete(id);
    }
    writeJson(this.jobsFile, [...this.jobs.values()]);
  }
}
