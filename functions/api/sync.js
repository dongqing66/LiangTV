// functions/api/sync.js
// 方案 B 私人暗号多端云同步接口：
// 1. 先校验全站访问密码哈希（与 /proxy/* 一致），拒绝未授权外网访问
// 2. 前端对个人暗号做加盐 SHA-256 得到 64 位 syncId，服务端再用 PASSWORD 二次加盐哈希作为 KV 键
// 3. 任何人不掌握对方暗号完全不可见、无法枚举，实现强隐私隔离
// 4. POST 时先读 KV 旧值再按时间戳 + 删除墓碑做无损合并，内容无变化不消耗 KV 写次数

const SYNC_ID_RE = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_HISTORY_ITEMS = 50;
const MAX_WATCHLIST_ITEMS = 100;
const MAX_INTRO_ITEMS = 100;
const MAX_TOMBSTONE_ITEMS = 150;
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-LiangTV-Auth, X-LiangTV-Sync-Id'
        }
    });
}

async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text));
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

function normalizeTitleKey(title) {
    return String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function historyIdentityKey(item) {
    const title = normalizeTitleKey(item && item.title);
    const ep = item && item.episodeIndex !== undefined && item.episodeIndex !== null ? String(item.episodeIndex) : '';
    if (title) return `t:${title}::${ep}`;
    return `u:${String((item && item.url) || '').trim()}`;
}

function sanitizeHistoryItem(item) {
    if (!item || typeof item !== 'object') return null;
    const url = String(item.url || '').trim();
    const title = String(item.title || '').trim();
    if (!url && !title) return null;
    const out = {
        url: url.slice(0, 2000),
        title: title.slice(0, 200),
        episodeIndex: typeof item.episodeIndex === 'number' && item.episodeIndex >= 0 ? Math.floor(item.episodeIndex) : 0,
        sourceName: String(item.sourceName || '').slice(0, 80),
        playbackPosition: typeof item.playbackPosition === 'number' && item.playbackPosition >= 0 ? Math.round(item.playbackPosition * 10) / 10 : 0,
        duration: typeof item.duration === 'number' && item.duration >= 0 ? Math.round(item.duration * 10) / 10 : 0,
        timestamp: typeof item.timestamp === 'number' && item.timestamp > 0 ? Math.floor(item.timestamp) : Date.now()
    };
    if (item.vod_id) out.vod_id = String(item.vod_id).slice(0, 120);
    if (item.sourceCode) out.sourceCode = String(item.sourceCode).slice(0, 80);
    if (Array.isArray(item.episodes) && item.episodes.length > 0) {
        out.episodes = item.episodes.slice(0, 150).map(e => String(e || '').slice(0, 500)).filter(Boolean);
    }
    return out;
}

function normalizeCoverUrl(rawCover) {
    let current = String(rawCover || '').trim();
    if (!current) return '';
    for (let i = 0; i < 4; i++) {
        const m = current.match(/(?:^|\/)tvbox\/img\?u=([^&]+)/i);
        if (!m) break;
        try {
            const decoded = decodeURIComponent(m[1]);
            if (!decoded || decoded === current) break;
            current = decoded;
        } catch {
            break;
        }
    }
    if (/doubanio\.com/i.test(current)) {
        return `/tvbox/img?u=${encodeURIComponent(current)}`;
    }
    return current;
}

function sanitizeWatchlistItem(item) {
    if (!item || typeof item !== 'object') return null;
    const title = String(item.title || '').trim();
    if (!title) return null;
    return {
        title: title.slice(0, 200),
        cover: normalizeCoverUrl(item.cover).slice(0, 1000),
        rate: String(item.rate || '').slice(0, 30),
        type: String(item.type || 'movie').slice(0, 20),
        addedAt: typeof item.addedAt === 'number' && item.addedAt > 0 ? Math.floor(item.addedAt) : Date.now()
    };
}

function sanitizeTombstones(obj, now) {
    const out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    const entries = Object.entries(obj)
        .filter(([k, v]) => typeof k === 'string' && k.length > 0 && k.length <= 2000 && typeof v === 'number' && v > 0 && (now - v) < TOMBSTONE_TTL_MS)
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_TOMBSTONE_ITEMS);
    for (const [k, v] of entries) {
        out[k] = Math.floor(v);
    }
    return out;
}

function mergeTombstones(a, b, now) {
    const merged = { ...sanitizeTombstones(a, now) };
    const cleanB = sanitizeTombstones(b, now);
    for (const [k, v] of Object.entries(cleanB)) {
        if (!merged[k] || v > merged[k]) {
            merged[k] = v;
        }
    }
    return sanitizeTombstones(merged, now);
}

export function createEmptySyncState() {
    return {
        version: 1,
        updatedAt: 0,
        history: [],
        historyDeleted: {},
        historyClearedAt: 0,
        watchlist: [],
        watchlistDeleted: {},
        introSkipMap: {},
        introSkipUpdatedAt: {},
        preferredPlaybackRate: 1.0,
        preferredRateUpdatedAt: 0
    };
}

export function mergeSyncPayloads(remoteRaw, incomingRaw, now = Date.now()) {
    const remote = remoteRaw && typeof remoteRaw === 'object' ? remoteRaw : createEmptySyncState();
    const incoming = incomingRaw && typeof incomingRaw === 'object' ? incomingRaw : createEmptySyncState();

    // 1. 合并删除墓碑与全局清空时间
    const historyClearedAt = Math.max(
        typeof remote.historyClearedAt === 'number' ? Math.floor(remote.historyClearedAt) : 0,
        typeof incoming.historyClearedAt === 'number' ? Math.floor(incoming.historyClearedAt) : 0
    );
    const historyDeleted = mergeTombstones(remote.historyDeleted, incoming.historyDeleted, now);
    const watchlistDeleted = mergeTombstones(remote.watchlistDeleted, incoming.watchlistDeleted, now);

    // 2. 合并观看历史（同片同集保留最新时间戳，过滤被删除/已清空条目）
    const historyMap = new Map();
    const allHistory = [
        ...(Array.isArray(remote.history) ? remote.history : []),
        ...(Array.isArray(incoming.history) ? incoming.history : [])
    ];
    for (const rawItem of allHistory) {
        const item = sanitizeHistoryItem(rawItem);
        if (!item) continue;
        if (historyClearedAt > 0 && item.timestamp <= historyClearedAt) continue;
        const idKey = historyIdentityKey(item);
        const delTs = Math.max(
            historyDeleted[item.url] || 0,
            historyDeleted[idKey] || 0
        );
        if (delTs >= item.timestamp) continue;

        const existing = historyMap.get(idKey);
        if (!existing || item.timestamp > existing.timestamp) {
            historyMap.set(idKey, item);
        }
    }
    const history = Array.from(historyMap.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, MAX_HISTORY_ITEMS);

    // 3. 合并想看片单（按标准化片名去重，过滤被移除条目）
    const watchMap = new Map();
    const allWatch = [
        ...(Array.isArray(remote.watchlist) ? remote.watchlist : []),
        ...(Array.isArray(incoming.watchlist) ? incoming.watchlist : [])
    ];
    for (const rawItem of allWatch) {
        const item = sanitizeWatchlistItem(rawItem);
        if (!item) continue;
        const key = normalizeTitleKey(item.title);
        const delTs = watchlistDeleted[key] || 0;
        if (delTs >= item.addedAt) continue;

        const existing = watchMap.get(key);
        if (!existing || item.addedAt > existing.addedAt) {
            watchMap.set(key, item);
        }
    }
    const watchlist = Array.from(watchMap.values())
        .sort((a, b) => b.addedAt - a.addedAt)
        .slice(0, MAX_WATCHLIST_ITEMS);

    // 4. 合并按剧跳过片头秒数（按每部剧的更新时间合并，sec===0 表示取消）
    const remoteSkip = (remote.introSkipMap && typeof remote.introSkipMap === 'object') ? remote.introSkipMap : {};
    const incomingSkip = (incoming.introSkipMap && typeof incoming.introSkipMap === 'object') ? incoming.introSkipMap : {};
    const remoteSkipTs = (remote.introSkipUpdatedAt && typeof remote.introSkipUpdatedAt === 'object') ? remote.introSkipUpdatedAt : {};
    const incomingSkipTs = (incoming.introSkipUpdatedAt && typeof incoming.introSkipUpdatedAt === 'object') ? incoming.introSkipUpdatedAt : {};

    const skipTitles = new Set([
        ...Object.keys(remoteSkip),
        ...Object.keys(incomingSkip),
        ...Object.keys(remoteSkipTs),
        ...Object.keys(incomingSkipTs)
    ]);
    const skipEntries = [];
    for (const title of skipTitles) {
        if (!title || title.length > 200) continue;
        const rTs = typeof remoteSkipTs[title] === 'number' ? Math.floor(remoteSkipTs[title]) : (title in remoteSkip ? 1 : 0);
        const iTs = typeof incomingSkipTs[title] === 'number' ? Math.floor(incomingSkipTs[title]) : (title in incomingSkip ? 1 : 0);
        const useIncoming = iTs >= rTs;
        const secVal = useIncoming ? incomingSkip[title] : remoteSkip[title];
        const tsVal = Math.max(rTs, iTs);
        const sec = parseInt(secVal, 10);
        skipEntries.push({
            title,
            sec: (!isNaN(sec) && sec >= 5 && sec <= 600) ? sec : 0,
            ts: tsVal
        });
    }
    skipEntries.sort((a, b) => b.ts - a.ts);
    const introSkipMap = {};
    const introSkipUpdatedAt = {};
    for (const entry of skipEntries.slice(0, MAX_INTRO_ITEMS)) {
        if (entry.sec > 0) {
            introSkipMap[entry.title] = entry.sec;
        }
        if (entry.ts > 0) {
            introSkipUpdatedAt[entry.title] = entry.ts;
        }
    }

    // 5. 合并偏好倍速
    const rRateTs = typeof remote.preferredRateUpdatedAt === 'number' ? Math.floor(remote.preferredRateUpdatedAt) : 0;
    const iRateTs = typeof incoming.preferredRateUpdatedAt === 'number' ? Math.floor(incoming.preferredRateUpdatedAt) : 0;
    const chosenRateRaw = iRateTs >= rRateTs ? incoming.preferredPlaybackRate : remote.preferredPlaybackRate;
    const chosenRateNum = parseFloat(chosenRateRaw);
    const preferredPlaybackRate = (!isNaN(chosenRateNum) && chosenRateNum >= 0.5 && chosenRateNum <= 3.0)
        ? Math.round(chosenRateNum * 100) / 100
        : 1.0;
    const preferredRateUpdatedAt = Math.max(rRateTs, iRateTs);

    return {
        version: 1,
        updatedAt: Math.max(
            typeof remote.updatedAt === 'number' ? remote.updatedAt : 0,
            typeof incoming.updatedAt === 'number' ? incoming.updatedAt : 0,
            now
        ),
        history,
        historyDeleted,
        historyClearedAt,
        watchlist,
        watchlistDeleted,
        introSkipMap,
        introSkipUpdatedAt,
        preferredPlaybackRate,
        preferredRateUpdatedAt
    };
}

function stableComparablePayload(state) {
    const { updatedAt, ...rest } = state || {};
    return JSON.stringify(rest);
}

export async function onRequest(context) {
    const { request, env } = context;

    if (request.method === 'OPTIONS') {
        return jsonResponse({ ok: true }, 204);
    }

    if (request.method !== 'GET' && request.method !== 'POST') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
    }

    const url = new URL(request.url);
    const serverPassword = env && env.PASSWORD;
    if (!serverPassword) {
        return jsonResponse({ ok: false, error: 'Server PASSWORD not configured' }, 503);
    }

    const authHash = request.headers.get('X-LiangTV-Auth') || url.searchParams.get('auth') || '';
    const expectedAuthHash = await sha256Hex(serverPassword);
    if (!authHash || authHash !== expectedAuthHash) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
    }

    const syncId = (request.headers.get('X-LiangTV-Sync-Id') || url.searchParams.get('syncId') || '').trim().toLowerCase();
    if (!SYNC_ID_RE.test(syncId)) {
        return jsonResponse({ ok: false, error: 'Invalid syncId' }, 400);
    }

    const kv = env && env.LIANGTV_SYNC_KV;
    if (!kv) {
        return jsonResponse({ ok: true, enabled: false, data: createEmptySyncState() }, 200);
    }

    // 二次加盐哈希作为 KV 键：不同暗号在 KV 层面完全隔离且不可反推
    const kvHash = await sha256Hex(`liangtv:kv:v1:${serverPassword}:${syncId}`);
    const kvKey = `sync:v1:${kvHash}`;

    try {
        if (request.method === 'GET') {
            const raw = await kv.get(kvKey);
            if (!raw) {
                return jsonResponse({ ok: true, enabled: true, exists: false, data: createEmptySyncState() }, 200);
            }
            const parsed = JSON.parse(raw);
            return jsonResponse({ ok: true, enabled: true, exists: true, data: parsed }, 200);
        }

        // POST: 合并写入（支持 application/json 和 sendBeacon 的 text/plain）
        const bodyText = await request.text();
        if (!bodyText || bodyText.length > MAX_BODY_BYTES) {
            return jsonResponse({ ok: false, error: 'Payload empty or too large' }, 400);
        }

        let incoming;
        try {
            incoming = JSON.parse(bodyText);
        } catch {
            return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
        }

        const existingRaw = await kv.get(kvKey);
        const existingState = existingRaw ? JSON.parse(existingRaw) : null;
        const merged = mergeSyncPayloads(existingState, incoming, Date.now());

        // 若合并结果与 KV 现有内容完全一致，跳过 KV.put 节省每日免费写额度
        const changed = !existingState || stableComparablePayload(existingState) !== stableComparablePayload(merged);
        if (changed) {
            await kv.put(kvKey, JSON.stringify(merged));
        }

        return jsonResponse({ ok: true, enabled: true, written: changed, data: merged }, 200);
    } catch (err) {
        return jsonResponse({ ok: false, error: `Sync error: ${err.message}` }, 500);
    }
}
