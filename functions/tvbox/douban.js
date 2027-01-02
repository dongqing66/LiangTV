// functions/tvbox/douban.js
// 为影视仓 / TVBox 提供标准 type: 1 (MacCMS JSON) 协议的「海东青┃豆瓣榜单」接口
// 分类：豆瓣热门、豆瓣高分、豆瓣经典、豆瓣TOP250、热门剧集、国产高分剧
// 点开详情页时自动并行匹配红牛 / 电影天堂 / 如意 / iKun 的 1080P m3u8 播放源，直接一键开播

const DEFAULT_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PAGE_LIMIT = 20;

const DOUBAN_CATEGORIES = [
    {
        type_id: '1',
        type_name: '豆瓣热门',
        kind: 'search_subjects',
        mediaType: 'movie',
        tag: '热门',
        sort: 'recommend',
        total: 200
    },
    {
        type_id: '2',
        type_name: '豆瓣高分',
        kind: 'search_subjects',
        mediaType: 'movie',
        tag: '豆瓣高分',
        sort: 'rank',
        total: 200
    },
    {
        type_id: '3',
        type_name: '豆瓣经典',
        kind: 'search_subjects',
        mediaType: 'movie',
        tag: '经典',
        sort: 'rank',
        total: 200
    },
    {
        type_id: '4',
        type_name: '豆瓣TOP250',
        kind: 'top250',
        total: 250
    },
    {
        type_id: '5',
        type_name: '热门剧集',
        kind: 'search_subjects',
        mediaType: 'tv',
        tag: '热门',
        sort: 'recommend',
        total: 200
    },
    {
        type_id: '6',
        type_name: '国产高分剧',
        kind: 'search_subjects',
        mediaType: 'tv',
        tag: '国产剧',
        sort: 'rank',
        total: 200
    }
];

// 详情页自动配源的主力高清站点（均实测支持直连 m3u8 秒播）
const RESOLVE_SOURCES = [
    { name: '红牛高清', api: 'https://www.hongniuzy2.com/api.php/provide/vod/' },
    { name: '电影天堂', api: 'http://caiji.dyttzyapi.com/api.php/provide/vod/' },
    { name: '如意高清', api: 'https://cj.rycjapi.com/api.php/provide/vod/' },
    { name: 'iKun高清', api: 'https://ikunzyapi.com/api.php/provide/vod/' }
];

function jsonResponse(data, cacheMaxAge = 1800, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status: 200,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': cacheMaxAge > 0 ? `public, max-age=${cacheMaxAge}, s-maxage=${cacheMaxAge}` : 'no-store',
            'Access-Control-Allow-Origin': '*',
            ...extraHeaders
        }
    });
}

function getEdgeCache() {
    return (typeof caches !== 'undefined' && caches && caches.default) ? caches.default : null;
}

function buildEdgeCacheKey(url) {
    // 规范化查询参数顺序，提升边缘缓存命中率
    const canonical = new URL(url.origin + url.pathname);
    const params = Array.from(url.searchParams.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [k, v] of params) {
        canonical.searchParams.append(k, v);
    }
    return new Request(canonical.toString(), { method: 'GET' });
}

// 将字符串编码为纯 ASCII 安全的 Base64URL（作为 vod_id 透传片名与封面，无需数据库）
function encodeVodPayload(payloadObj) {
    const jsonStr = JSON.stringify(payloadObj);
    const bytes = new TextEncoder().encode(jsonStr);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return 'db_' + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeVodPayload(vodId) {
    if (!vodId || !vodId.startsWith('db_')) return null;
    try {
        let b64 = vodId.slice(3).replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4 !== 0) b64 += '=';
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
}

function wrapCoverUrl(origin, rawCover) {
    if (!rawCover) return '';
    return `${origin}/tvbox/img?u=${encodeURIComponent(rawCover)}`;
}

function normalizeTitle(str) {
    return (str || '')
        .toString()
        .toLowerCase()
        .replace(/[\s·•:：\-_—()（）\[\]【】《》'"“”‘’,，.。!?！？]/g, '');
}

async function fetchDoubanCategory(cat, page, origin) {
    const start = Math.max(0, (page - 1) * PAGE_LIMIT);
    let apiUrl;
    let headers = {
        'User-Agent': DEFAULT_UA,
        'Referer': 'https://movie.douban.com/',
        'Accept': 'application/json, text/plain, */*'
    };

    if (cat.kind === 'top250') {
        apiUrl = `https://m.douban.com/rexxar/api/v2/subject_collection/movie_top250/items?start=${start}&count=${PAGE_LIMIT}`;
        headers['Referer'] = 'https://m.douban.com/subject_collection/movie_top250';
    } else {
        apiUrl = `https://movie.douban.com/j/search_subjects?type=${cat.mediaType}&tag=${encodeURIComponent(cat.tag)}&sort=${cat.sort}&page_limit=${PAGE_LIMIT}&page_start=${start}`;
    }

    const resp = await fetch(apiUrl, { headers, redirect: 'follow' });
    if (!resp.ok) {
        throw new Error(`Douban HTTP ${resp.status}`);
    }
    const data = await resp.json();

    if (cat.kind === 'top250') {
        const items = Array.isArray(data.subject_collection_items) ? data.subject_collection_items : [];
        return items.map((item, idx) => {
            const title = item.title || '';
            const rawCover = item.cover_url || (item.pic && (item.pic.normal || item.pic.large)) || (item.cover && item.cover.url) || '';
            const ratingVal = item.rating && item.rating.value ? Number(item.rating.value).toFixed(1) : '';
            const rankNum = start + idx + 1;
            const year = item.year || '';
            const subtitle = item.card_subtitle || '';
            return {
                vod_id: encodeVodPayload({ t: title, c: rawCover, r: ratingVal, y: year, s: subtitle.slice(0, 60) }),
                vod_name: title,
                type_id: Number(cat.type_id),
                type_name: cat.type_name,
                vod_pic: wrapCoverUrl(origin, rawCover),
                vod_remarks: ratingVal ? `TOP${rankNum} ★${ratingVal}` : `TOP${rankNum}`,
                vod_year: year,
                vod_time: ''
            };
        });
    }

    const subjects = Array.isArray(data.subjects) ? data.subjects : [];
    return subjects.map(item => {
        const title = item.title || '';
        const rawCover = item.cover || '';
        const rate = item.rate || '';
        return {
            vod_id: encodeVodPayload({ t: title, c: rawCover, r: rate }),
            vod_name: title,
            type_id: Number(cat.type_id),
            type_name: cat.type_name,
            vod_pic: wrapCoverUrl(origin, rawCover),
            vod_remarks: rate ? `豆瓣 ★${rate}` : cat.type_name,
            vod_year: '',
            vod_time: ''
        };
    });
}

// 从单个采集源中搜索并匹配目标片名的 m3u8 播放组
async function querySingleSource(source, title) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
        const searchUrl = `${source.api}?ac=videolist&wd=${encodeURIComponent(title)}`;
        const resp = await fetch(searchUrl, {
            headers: { 'User-Agent': DEFAULT_UA, 'Accept': 'application/json' },
            signal: controller.signal
        });
        clearTimeout(timer);
        if (!resp.ok) return null;
        const data = await resp.json();
        const list = Array.isArray(data.list) ? data.list : [];
        if (list.length === 0) return null;

        const targetNorm = normalizeTitle(title);
        // 优先完全匹配，其次去掉年份匹配，再次包含匹配
        let best = list.find(x => normalizeTitle(x.vod_name) === targetNorm);
        if (!best) {
            best = list.find(x => {
                const stripped = normalizeTitle((x.vod_name || '').replace(/[\s(（\[]*(19|20)\d{2}[\s)）\]]*$/g, ''));
                return stripped === targetNorm;
            });
        }
        if (!best) {
            best = list.find(x => normalizeTitle(x.vod_name).includes(targetNorm) || targetNorm.includes(normalizeTitle(x.vod_name)));
        }
        if (!best || !best.vod_play_url) return null;

        const groups = best.vod_play_url.split('$$$');
        const m3u8Group = groups.find(g => /\.m3u8/i.test(g)) || groups[0];
        if (!m3u8Group) return null;

        return {
            sourceName: source.name,
            playUrlGroup: m3u8Group,
            meta: best
        };
    } catch {
        clearTimeout(timer);
        return null;
    }
}

async function resolveDetailItem(vodId, origin) {
    const payload = decodeVodPayload(vodId);
    if (!payload || !payload.t) {
        return null;
    }

    const title = payload.t;
    const rawCover = payload.c || '';
    const rating = payload.r || '';

    const settled = await Promise.all(RESOLVE_SOURCES.map(src => querySingleSource(src, title)));
    const hits = settled.filter(Boolean);

    const firstMeta = hits[0]?.meta || {};
    const playFromList = hits.map(h => h.sourceName);
    const playUrlList = hits.map(h => h.playUrlGroup);

    const contentParts = [];
    if (rating) contentParts.push(`豆瓣评分：${rating}`);
    if (payload.s) contentParts.push(payload.s);
    if (firstMeta.vod_content) {
        contentParts.push(firstMeta.vod_content.replace(/<[^>]+>/g, '').trim());
    }
    if (hits.length === 0) {
        contentParts.push('主力高清线路暂未收录本片，可点「搜索」在其余 9 个源中查找。');
    }

    return {
        vod_id: vodId,
        vod_name: title,
        type_name: firstMeta.type_name || '豆瓣榜单',
        vod_pic: wrapCoverUrl(origin, rawCover) || firstMeta.vod_pic || '',
        vod_year: payload.y || firstMeta.vod_year || '',
        vod_area: firstMeta.vod_area || '',
        vod_director: firstMeta.vod_director || '',
        vod_actor: firstMeta.vod_actor || '',
        vod_remarks: firstMeta.vod_remarks || (rating ? `豆瓣 ★${rating}` : ''),
        vod_content: contentParts.join('\n'),
        vod_play_from: playFromList.join('$$$'),
        vod_play_url: playUrlList.join('$$$')
    };
}

export async function onRequest(context) {
    const { request, waitUntil } = context;
    const url = new URL(request.url);
    const origin = url.origin;
    const ids = url.searchParams.get('ids') || '';
    const wd = (url.searchParams.get('wd') || '').trim();
    const t = url.searchParams.get('t') || '1';
    const pg = Math.max(1, parseInt(url.searchParams.get('pg') || '1', 10) || 1);

    const edgeCache = getEdgeCache();
    const cacheKey = buildEdgeCacheKey(url);

    // 优先命中 Cloudflare 边缘缓存（大幅缩短榜单与详情响应，并降低豆瓣限流风险）
    if (edgeCache && request.method === 'GET') {
        try {
            const cached = await edgeCache.match(cacheKey);
            if (cached) {
                const hitHeaders = new Headers(cached.headers);
                hitHeaders.set('X-Edge-Cache', 'HIT');
                return new Response(cached.body, { status: cached.status, headers: hitHeaders });
            }
        } catch {
            // 边缘缓存读取异常时回源
        }
    }

    const writeEdgeCache = (response, shouldCache) => {
        if (shouldCache && edgeCache && request.method === 'GET') {
            const putTask = edgeCache.put(cacheKey, response.clone()).catch(() => {});
            if (typeof waitUntil === 'function') {
                waitUntil(putTask);
            }
        }
        return response;
    };

    const classList = DOUBAN_CATEGORIES.map(c => ({
        type_id: Number(c.type_id),
        type_name: c.type_name
    }));

    try {
        // 1. 详情请求（TVBox/影视仓点开某部电影时调用 ac=detail&ids=... 或 ac=videolist&ids=...）
        if (ids) {
            const idList = ids.split(',').map(s => s.trim()).filter(Boolean).slice(0, 5);
            const details = (await Promise.all(idList.map(id => resolveDetailItem(id, origin)))).filter(Boolean);
            const hasPlayable = details.some(d => d && d.vod_play_url);
            const resp = jsonResponse({
                code: 1,
                msg: '数据列表',
                page: 1,
                pagecount: 1,
                limit: String(details.length || 1),
                total: details.length,
                list: details
            }, hasPlayable ? 300 : 0, { 'X-Edge-Cache': 'MISS' });
            return writeEdgeCache(resp, hasPlayable);
        }

        // 2. 搜索请求兜底（若在豆瓣源下触发搜索，直接查红牛返回结果）
        if (wd) {
            const hit = await fetch(`${RESOLVE_SOURCES[0].api}?ac=videolist&wd=${encodeURIComponent(wd)}`, {
                headers: { 'User-Agent': DEFAULT_UA, 'Accept': 'application/json' }
            });
            if (hit.ok) {
                const data = await hit.json();
                const hasList = Array.isArray(data.list) && data.list.length > 0;
                const resp = jsonResponse(data, hasList ? 60 : 0, { 'X-Edge-Cache': 'MISS' });
                return writeEdgeCache(resp, hasList);
            }
            return jsonResponse({ code: 1, msg: '数据列表', page: 1, pagecount: 1, limit: '20', total: 0, list: [] }, 0, { 'X-Edge-Cache': 'BYPASS' });
        }

        // 3. 首页与分类榜单请求
        const cat = DOUBAN_CATEGORIES.find(c => c.type_id === String(t)) || DOUBAN_CATEGORIES[0];
        const list = await fetchDoubanCategory(cat, pg, origin);
        const pagecount = Math.ceil(cat.total / PAGE_LIMIT);
        const hasList = Array.isArray(list) && list.length > 0;

        const resp = jsonResponse({
            code: 1,
            msg: '数据列表',
            page: pg,
            pagecount,
            limit: String(PAGE_LIMIT),
            total: cat.total,
            class: classList,
            list
        }, hasList ? 1800 : 0, { 'X-Edge-Cache': 'MISS' });
        return writeEdgeCache(resp, hasList);
    } catch (err) {
        return jsonResponse({
            code: 1,
            msg: `豆瓣榜单暂时异常: ${err.message}`,
            page: 1,
            pagecount: 1,
            limit: '20',
            total: 0,
            class: classList,
            list: []
        }, 0, { 'X-Edge-Cache': 'ERROR' });
    }
}
