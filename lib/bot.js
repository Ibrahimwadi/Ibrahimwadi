import { pickReply } from './match.js';

const HOUR = 3_600_000;
// Facebook's rate limits can last an hour or more on a busy post, so keep
// trying for about a day. A private reply is allowed for 7 days.
const RETRY_DELAYS = [5_000, 30_000, 120_000, 600_000, HOUR, HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR];
const REPEAT_WINDOW = 10 * 60_000;

/** Turns a Page webhook body into plain comment objects, dropping everything else. */
export function extractComments(body, pageId) {
  if (body?.object !== 'page' || !Array.isArray(body.entry)) return [];
  const comments = [];
  for (const entry of body.entry) {
    if (String(entry?.id) !== pageId) continue;
    for (const change of entry.changes ?? []) {
      const v = change?.value;
      if (change?.field !== 'feed' || v?.item !== 'comment' || v.verb !== 'add') continue;
      if (!v.comment_id) continue;
      // The page's own replies come back as events too; answering them would loop.
      if (String(v.from?.id) === pageId) continue;
      comments.push({
        id: String(v.comment_id),
        postId: String(v.post_id ?? ''),
        userId: v.from?.id ? String(v.from.id) : '',
        userName: v.from?.name ?? '',
        text: v.message ?? '',
        isNested: Boolean(v.parent_id && v.post_id && v.parent_id !== v.post_id),
      });
    }
  }
  return comments;
}

export class Bot {
  constructor({ store, facebook, delays = RETRY_DELAYS }) {
    this.store = store;
    this.facebook = facebook;
    this.delays = delays;
  }

  /** Records new comments on disk, then sends in the background. */
  accept(comments) {
    const { settings, jobs } = this.store;
    if (!settings.enabled) return [];
    const added = [];
    for (const c of comments) {
      if (jobs.has(c.id)) continue;
      const message = pickReply(settings, c);
      if (!message || this.isRepeat(c, message)) continue;
      const job = {
        ...c,
        message,
        publicReply: settings.publicReply,
        status: 'pending',
        attempts: 0,
        error: '',
        at: Date.now(),
      };
      jobs.set(c.id, job);
      added.push(job);
    }
    if (added.length) this.store.saveJobs();
    return added.map((job) => this.run(job));
  }

  // The same person writing "السعر" three times in a row gets one message.
  isRepeat(c, message) {
    if (!c.userId) return false;
    for (const j of this.store.jobs.values()) {
      if (
        j.userId === c.userId && j.postId === c.postId && j.message === message &&
        j.status !== 'failed' && Date.now() - j.at < REPEAT_WINDOW
      ) return true;
    }
    return false;
  }

  resume() {
    return [...this.store.jobs.values()].filter((j) => j.status === 'pending').map((j) => this.run(j));
  }

  async run(job) {
    while (job.status === 'pending') {
      try {
        await this.facebook.privateReply(job.id, job.message);
        job.status = 'sent';
        job.error = '';
      } catch (err) {
        job.error = err.message;
        const delay = err.transient ? this.delays[job.attempts] : undefined;
        job.attempts += 1;
        if (delay === undefined) job.status = 'failed';
        else await new Promise((r) => setTimeout(r, delay));
      }
    }
    this.store.saveJobs();
    // Only claim "we messaged you" in public once the message really went out.
    if (job.status === 'sent' && job.publicReply) {
      try {
        await this.facebook.publicReply(job.id, job.publicReply);
      } catch (err) {
        job.error = `الرسالة وصلت، لكن الرد العلني فشل: ${err.message}`;
        this.store.saveJobs();
      }
    }
  }
}
