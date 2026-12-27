export class GraphError extends Error {
  constructor(message, { code, transient }) {
    super(message);
    this.code = code;
    this.transient = transient;
  }
}

const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 341, 613, 80001, 80006]);

export class Facebook {
  constructor({ pageId, token, version = 'v26.0', fetchImpl = fetch }) {
    this.pageId = pageId;
    this.token = token;
    this.base = `https://graph.facebook.com/${version}`;
    this.fetch = fetchImpl;
  }

  async request(method, path, body) {
    let res, data;
    try {
      res = await this.fetch(`${this.base}/${path}`, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      data = await res.json();
    } catch (err) {
      throw new GraphError(`تعذر الاتصال بفيسبوك: ${err.message}`, { transient: true });
    }
    if (!res.ok || data.error) {
      const e = data.error ?? {};
      throw new GraphError(e.message ?? `HTTP ${res.status}`, {
        code: e.code,
        transient: res.status >= 500 || e.is_transient === true || TRANSIENT_CODES.has(e.code),
      });
    }
    return data;
  }

  post(path, body) {
    return this.request('POST', path, body);
  }

  /** One page of the Page's posts, newest first. */
  async posts(after = '') {
    const query = new URLSearchParams({ fields: 'id,message,full_picture,created_time', limit: '25' });
    if (after) query.set('after', after);
    const data = await this.request('GET', `${this.pageId}/posts?${query}`);
    return {
      posts: (data.data ?? []).map((p) => ({
        id: p.id, text: p.message ?? '', picture: p.full_picture ?? '', at: p.created_time,
      })),
      next: data.paging?.next ? data.paging.cursors?.after ?? '' : '',
    };
  }

  privateReply(commentId, text) {
    return this.post(`${this.pageId}/messages`, {
      recipient: { comment_id: commentId },
      message: { text },
    });
  }

  publicReply(commentId, message) {
    return this.post(`${commentId}/comments`, { message });
  }

  subscribe() {
    return this.post(`${this.pageId}/subscribed_apps`, { subscribed_fields: ['feed'] });
  }
}
