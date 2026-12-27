// Fold Arabic spelling variants so "بِكَم؟" and "بكم" compare equal.
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function hasKeyword(text, keyword) {
  const t = normalize(text);
  const k = normalize(keyword);
  if (!k) return false;
  // Very short words ("كم") would match inside unrelated words, so need a whole word.
  return k.length < 3 ? ` ${t} `.includes(` ${k} `) : t.includes(k);
}

const hasAny = (text, keywords) => keywords.some((k) => hasKeyword(text, k));

/**
 * Picks the private message for a comment, or null for no reply:
 * the post's price when asked for plus any keyword rule, then the post's price
 * for any other comment (if switched on), then the default message.
 */
export function pickReply(settings, { text, postId, isNested }) {
  const item = Object.hasOwn(settings.prices, postId) ? settings.prices[postId] : null;
  const priceMessage = item && settings.priceTemplate.replaceAll('{price}', () => item.price);
  const asked = priceMessage && hasAny(text, settings.priceKeywords) ? priceMessage : null;
  const rule = settings.rules.find((r) => hasAny(text, r.keywords));
  // Facebook allows one private message per comment, so "بكم وفيه توصيل؟"
  // gets both answers in the same message.
  const answers = [asked, rule?.message].filter(Boolean);
  if (answers.length) return answers.join('\n\n').slice(0, 2000);
  // Replies under other comments are often customers chatting to each other,
  // so those only get a message when they contain a keyword.
  if (isNested) return null;
  if (priceMessage && settings.anyComment) return priceMessage;
  return settings.defaultMessage || null;
}
