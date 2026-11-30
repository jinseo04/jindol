const { toGoogle, fromGoogle } = require('./mapping');
const { GoneError } = require('./client');

const INITIAL_WINDOW_DAYS = 90;
const CONTENT_FIELDS = ['title', 'start', 'end', 'allDay', 'remindMinutes', 'notes'];

function sameContent(local, data) {
  return CONTENT_FIELDS.every((f) => local[f] === data[f]);
}

function isDirty(ev) {
  if (!ev.googleId) return true;
  return Date.parse(ev.updatedAt) > Date.parse(ev.syncedAt || 0);
}

function createSync({ store, client, now = () => new Date() }) {
  async function pullAll({ syncToken }) {
    const timeMin = new Date(now().getTime() - INITIAL_WINDOW_DAYS * 86400000).toISOString();
    const items = [];
    let pageToken;
    let nextSyncToken = null;
    do {
      const page = await client.listEvents(syncToken ? { syncToken, pageToken } : { timeMin, pageToken });
      items.push(...(page.items || []));
      pageToken = page.nextPageToken;
      if (page.nextSyncToken) nextSyncToken = page.nextSyncToken;
    } while (pageToken);
    return { items, nextSyncToken, timeMin };
  }

  function applyItems(items, result) {
    for (const g of items) {
      const existing = store.listEvents().find((e) => e.googleId === g.id);
      const data = fromGoogle(g);
      if (!data) {
        if (existing) {
          store.removeLocal(g.id);
          result.pulled++;
        }
        continue;
      }
      if (!existing) {
        store.upsertFromGoogle(data);
        result.pulled++;
        continue;
      }
      if (existing.readOnly || !isDirty(existing)) {
        // 내가 올린 변경이 되돌아온 경우(내용이 같으면)는 건너뛴다
        if (!sameContent(existing, data) || existing.readOnly !== data.readOnly) {
          store.upsertFromGoogle(data);
          result.pulled++;
        }
        continue;
      }
      // 로컬에 아직 올리지 않은 수정이 있다: 더 나중에 수정된 쪽이 이긴다 (동률이면 Google)
      if (Date.parse(g.updated) >= Date.parse(existing.updatedAt)) {
        store.upsertFromGoogle(data);
        result.pulled++;
      }
    }
  }

  async function sync() {
    const result = { pulled: 0, pushed: 0, deleted: 0, resynced: false };

    // 1) 로컬에서 지운 일정을 Google에서도 지운다
    for (const googleId of store.listPendingDeletes()) {
      await client.deleteEvent(googleId);
      store.clearPendingDelete(googleId);
      result.deleted++;
    }

    // 2) Google의 변경을 읽는다 (410이면 전체를 다시 읽는다)
    const token = store.getSyncState().syncToken;
    let pulled;
    let full = !token;
    try {
      pulled = await pullAll({ syncToken: token });
    } catch (e) {
      if (!(e instanceof GoneError) || !token) throw e;
      store.setSyncState({ syncToken: null });
      pulled = await pullAll({ syncToken: null });
      result.resynced = true;
      full = true;
    }

    // 전체 목록이면, 이미 연결된 일정 중 Google 목록에 없는 것은 Google에서 지워진 것이다
    if (full) {
      const seen = new Set(pulled.items.map((g) => g.id));
      const windowStart = Date.parse(pulled.timeMin);
      for (const ev of store.listEvents()) {
        if (ev.googleId && !seen.has(ev.googleId) && Date.parse(ev.start) >= windowStart && !isDirty(ev)) {
          store.removeLocal(ev.googleId);
          result.pulled++;
        }
      }
    }

    // 3) 읽은 변경을 반영한다
    applyItems(pulled.items, result);

    // 4) 아직 올리지 않은 로컬 변경을 올린다
    for (const ev of store.listEvents()) {
      if (ev.readOnly || !isDirty(ev)) continue;
      const body = toGoogle(ev);
      const res = ev.googleId ? await client.patchEvent(ev.googleId, body) : await client.insertEvent(body);
      if (!store.listEvents().some((e) => e.id === ev.id)) {
        // 올리는 사이에 사용자가 지운 일정이면 방금 만든 Google 일정도 지운다
        if (!ev.googleId) await client.deleteEvent(res.id);
        continue;
      }
      store.markSynced(ev.id, { googleId: res.id, syncedAt: ev.updatedAt });
      result.pushed++;
    }

    // 5) 모두 성공했을 때만 다음 증분 동기화 토큰을 저장한다
    if (pulled.nextSyncToken) store.setSyncState({ syncToken: pulled.nextSyncToken });
    return result;
  }

  return { sync };
}

module.exports = { createSync };
