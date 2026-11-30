const BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

class GoneError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GoneError';
  }
}

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

async function errorMessage(res) {
  try {
    const j = await res.json();
    return (j && j.error && j.error.message) || '';
  } catch {
    return '';
  }
}

function createGoogleClient({ getAccessToken, refresh, fetch: fetchImpl = fetch }) {
  async function request(method, url, body, { okStatuses = [] } = {}) {
    let token = await getAccessToken();
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 401) {
        if (attempt === 0) {
          token = await refresh();
          continue;
        }
        throw new AuthError('Google 인증이 만료됐어요. 다시 연결해 주세요');
      }
      if (okStatuses.includes(res.status)) return null;
      if (res.status === 410) throw new GoneError(await errorMessage(res));
      if (!res.ok) throw new Error(`Google 요청이 실패했어요 (${res.status}) ${await errorMessage(res)}`.trim());
      if (res.status === 204) return null;
      return res.json();
    }
    throw new AuthError('Google 인증이 만료됐어요. 다시 연결해 주세요');
  }

  return {
    listEvents({ syncToken, timeMin, pageToken } = {}) {
      const q = new URLSearchParams({ singleEvents: 'true', showDeleted: 'true', maxResults: '250' });
      if (syncToken) q.set('syncToken', syncToken);
      else if (timeMin) q.set('timeMin', timeMin);
      if (pageToken) q.set('pageToken', pageToken);
      return request('GET', `${BASE}?${q}`);
    },
    insertEvent(body) {
      return request('POST', BASE, body);
    },
    patchEvent(id, body) {
      return request('PATCH', `${BASE}/${encodeURIComponent(id)}`, body);
    },
    async deleteEvent(id) {
      await request('DELETE', `${BASE}/${encodeURIComponent(id)}`, undefined, { okStatuses: [404, 410] });
    },
  };
}

module.exports = { createGoogleClient, GoneError, AuthError };
