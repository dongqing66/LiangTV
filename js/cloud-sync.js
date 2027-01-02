// js/cloud-sync.js
// 方案 B：私人暗号多端云同步 + 「想看清单」收藏管理
// 特点：
// 1. 不动原有进站密码，未开启者零打扰；开启者输入私人暗号，前端加盐 SHA-256 生成 syncId，彼此 100% 不可见
// 2. 严格节流 + 内容指纹去重 + pagehide/visibilitychange sendBeacon 兜底，一家多端每日写入远低于 KV 免费额度
// 3. 本地优先（0ms 响应），云端按时间戳 + 删除墓碑智能无损合并

(function () {
    const STORAGE_KEYS = {
        SYNC_ID: 'liangtv_sync_id',
        SYNC_HINT: 'liangtv_sync_hint',
        LAST_SYNC_AT: 'liangtv_last_sync_at',
        LAST_PUSH_FINGERPRINT: 'liangtv_last_push_fp',
        WATCHLIST: 'liangtv_watchlist',
        WATCHLIST_DELETED: 'liangtv_watchlist_deleted',
        HISTORY: 'viewingHistory',
        HISTORY_DELETED: 'liangtv_history_deleted',
        HISTORY_CLEARED_AT: 'liangtv_history_cleared_at',
        INTRO_SKIP_MAP: 'introSkipMap',
        INTRO_SKIP_UPDATED_AT: 'liangtv_intro_skip_updated_at',
        PREFERRED_RATE: 'preferredPlaybackRate',
        PREFERRED_RATE_UPDATED_AT: 'liangtv_preferred_rate_updated_at'
    };

    const SYNC_ENDPOINT = '/api/sync';
    const MAX_WATCHLIST = 100;
    const MAX_HISTORY = 50;
    const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
    const CODE_WORDS = ['星河', '清风', '朗月', '沧海', '晨露', '松涛', '晚霞', '流云', '听雨', '竹影', '青羽', '雪松', '南山', '白鹭', '银杏', '长风'];

    let pushTimer = null;
    let isSyncing = false;
    let lastPushSentAt = 0;

    function normalizeTitleKey(title) {
        return String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function readJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return fallback;
            const parsed = JSON.parse(raw);
            return parsed !== null && parsed !== undefined ? parsed : fallback;
        } catch {
            return fallback;
        }
    }

    function writeJson(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {}
    }

    async function sha256Hex(text) {
        const str = String(text);
        if (window.crypto && window.crypto.subtle && window.isSecureContext) {
            const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
            return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
        }
        if (typeof window._jsSha256 === 'function') {
            return window._jsSha256(str);
        }
        if (typeof window.sha256 === 'function') {
            return await window.sha256(str);
        }
        throw new Error('当前环境不支持 SHA-256');
    }

    async function deriveSyncId(passphrase) {
        const cleaned = String(passphrase || '').trim();
        return await sha256Hex('liangtv-sync-v1:' + cleaned);
    }

    function makeCodeHint(passphrase) {
        const cleaned = String(passphrase || '').trim();
        if (cleaned.length <= 2) return '••••';
        return cleaned.slice(0, 2) + '••••';
    }

    function generateRandomPassphrase() {
        const bytes = new Uint32Array(2);
        if (window.crypto && window.crypto.getRandomValues) {
            window.crypto.getRandomValues(bytes);
        } else {
            bytes[0] = Math.floor(Math.random() * 1e9);
            bytes[1] = Math.floor(Math.random() * 1e9);
        }
        const word = CODE_WORDS[bytes[0] % CODE_WORDS.length];
        const num = String(1000 + (bytes[1] % 9000));
        return `${word}-${num}`;
    }

    function getSyncId() {
        const id = (localStorage.getItem(STORAGE_KEYS.SYNC_ID) || '').trim();
        return /^[a-f0-9]{64}$/.test(id) ? id : '';
    }

    function isSyncEnabled() {
        return Boolean(getSyncId());
    }

    function isAppUnlocked() {
        if (typeof window.isPasswordProtected === 'function' && typeof window.isPasswordVerified === 'function') {
            return !window.isPasswordProtected() || window.isPasswordVerified();
        }
        return true;
    }

    function pruneTombstones(obj) {
        const now = Date.now();
        const out = {};
        if (!obj || typeof obj !== 'object') return out;
        Object.entries(obj)
            .filter(([k, v]) => typeof v === 'number' && (now - v) < TOMBSTONE_TTL_MS)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 150)
            .forEach(([k, v]) => { out[k] = v; });
        return out;
    }

    function normalizeCoverUrl(rawCover) {
        let current = String(rawCover || '').trim();
        if (!current) return '';
        // 自动解开任意多层 /tvbox/img?u=... 套娃（兼容历史脏数据自愈）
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

    // ==================== 想看清单（Watchlist） ====================

    function getWatchlist() {
        const list = readJson(STORAGE_KEYS.WATCHLIST, []);
        if (!Array.isArray(list)) return [];
        return list.map(item => (item && typeof item === 'object' ? { ...item, cover: normalizeCoverUrl(item.cover) } : item));
    }

    function isInWatchlist(title) {
        const targetKey = normalizeTitleKey(title);
        if (!targetKey) return false;
        return getWatchlist().some(item => normalizeTitleKey(item.title) === targetKey);
    }

    function saveWatchlist(list) {
        const safe = Array.isArray(list) ? list.slice(0, MAX_WATCHLIST) : [];
        writeJson(STORAGE_KEYS.WATCHLIST, safe);
    }

    function toggleWatchlist(item) {
        const title = String((item && item.title) || '').trim();
        if (!title) return false;

        const key = normalizeTitleKey(title);
        const list = getWatchlist();
        const idx = list.findIndex(x => normalizeTitleKey(x.title) === key);
        const deleted = pruneTombstones(readJson(STORAGE_KEYS.WATCHLIST_DELETED, {}));
        let added = false;

        if (idx !== -1) {
            list.splice(idx, 1);
            deleted[key] = Date.now();
            writeJson(STORAGE_KEYS.WATCHLIST_DELETED, deleted);
        } else {
            const safeCover = normalizeCoverUrl(item && item.cover);
            list.unshift({
                title: title.slice(0, 200),
                cover: safeCover.slice(0, 1000),
                rate: String((item && item.rate) || '').slice(0, 30),
                type: String((item && item.type) || 'movie').slice(0, 20),
                addedAt: Date.now()
            });
            if (deleted[key]) {
                delete deleted[key];
                writeJson(STORAGE_KEYS.WATCHLIST_DELETED, deleted);
            }
            added = true;
        }

        saveWatchlist(list);
        renderWatchlistArea();
        refreshAllWatchlistButtons();
        schedulePush('watchlist', 1200);

        if (typeof showToast === 'function') {
            showToast(added ? `已加入想看：${title}` : `已移出想看：${title}`, added ? 'success' : 'info');
        }
        return added;
    }

    function removeWatchlistByTitle(title) {
        const key = normalizeTitleKey(title);
        if (!key) return;
        const list = getWatchlist();
        const next = list.filter(x => normalizeTitleKey(x.title) !== key);
        if (next.length === list.length) return;
        saveWatchlist(next);
        const deleted = pruneTombstones(readJson(STORAGE_KEYS.WATCHLIST_DELETED, {}));
        deleted[key] = Date.now();
        writeJson(STORAGE_KEYS.WATCHLIST_DELETED, deleted);
        renderWatchlistArea();
        refreshAllWatchlistButtons();
        schedulePush('watchlist', 1200);
        if (typeof showToast === 'function') {
            showToast(`已移出想看：${title}`, 'info');
        }
    }

    function refreshAllWatchlistButtons() {
        document.querySelectorAll('[data-watchlist-title]').forEach(btn => {
            const title = btn.getAttribute('data-watchlist-title') || '';
            const active = isInWatchlist(title);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.title = active ? '已加入想看，点击移出' : '加入想看清单';
            const svg = btn.querySelector('svg');
            if (active) {
                btn.classList.add('bg-pink-600/90', 'text-white', 'border-pink-400/60');
                btn.classList.remove('bg-black/65', 'text-gray-200', 'border-white/15');
                if (svg) svg.setAttribute('fill', 'currentColor');
            } else {
                btn.classList.remove('bg-pink-600/90', 'text-white', 'border-pink-400/60');
                btn.classList.add('bg-black/65', 'text-gray-200', 'border-white/15');
                if (svg) svg.setAttribute('fill', 'none');
            }
        });
    }

    function playWatchlistItem(index) {
        const list = getWatchlist();
        const item = list[index];
        if (!item || !item.title) return;
        if (typeof fillAndSearchWithDouban === 'function') {
            fillAndSearchWithDouban(item.title);
        } else if (typeof fillAndSearch === 'function') {
            fillAndSearch(item.title);
        }
    }

    function renderWatchlistArea() {
        const area = document.getElementById('watchlistArea');
        const listEl = document.getElementById('watchlistGrid');
        const countEl = document.getElementById('watchlistCount');
        if (!area || !listEl) return;

        const resultsArea = document.getElementById('resultsArea');
        const isSearching = resultsArea && !resultsArea.classList.contains('hidden');
        if (isSearching || !isAppUnlocked()) {
            area.classList.add('hidden');
            return;
        }

        const list = getWatchlist();
        if (list.length === 0) {
            area.classList.add('hidden');
            listEl.innerHTML = '';
            return;
        }

        if (countEl) {
            countEl.textContent = `${list.length} 部`;
        }

        const fallbackSvg = "data:image/svg+xml," + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="200" height="300" fill="#18181b"/><text x="100" y="155" text-anchor="middle" fill="#71717a" font-size="16" font-family="sans-serif">想看</text></svg>'
        );

        listEl.innerHTML = list.slice(0, 12).map((item, idx) => {
            const safeTitle = escapeHtml(item.title);
            const safeRate = escapeHtml(item.rate || '');
            const coverUrl = normalizeCoverUrl(item.cover);
            const imgSrc = coverUrl ? escapeHtml(coverUrl) : fallbackSvg;

            return `
                <div onclick="window.Watchlist.playByIndex(${idx})"
                     class="group relative bg-[#111] hover:bg-[#1d1d24] border border-[#262a34] hover:border-pink-500/60 rounded-lg overflow-hidden cursor-pointer transition-all duration-200 flex flex-col">
                    <div class="relative w-full aspect-[2/3] overflow-hidden bg-[#18181b]">
                        <img src="${imgSrc}" alt="${safeTitle}"
                             class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                             onerror="this.onerror=null;this.src='${fallbackSvg}';"
                             loading="lazy" decoding="async" referrerpolicy="no-referrer">
                        <button onclick="event.stopPropagation(); window.Watchlist.removeByIndex(${idx})"
                                class="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/70 hover:bg-red-600 text-gray-200 hover:text-white flex items-center justify-center opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                                title="移出想看清单" aria-label="移出想看清单">
                            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                            </svg>
                        </button>
                        ${safeRate ? `<div class="absolute bottom-1.5 left-1.5 bg-black/75 text-white text-[10px] px-1.5 py-0.5 rounded"><span class="text-yellow-400">★</span> ${safeRate}</div>` : ''}
                    </div>
                    <div class="p-2 text-center">
                        <div class="text-xs font-medium text-white truncate group-hover:text-pink-400 transition-colors" title="${safeTitle}">${safeTitle}</div>
                    </div>
                </div>
            `;
        }).join('');

        area.classList.remove('hidden');
    }

    function removeWatchlistByIndex(idx) {
        const list = getWatchlist();
        if (list[idx]) removeWatchlistByTitle(list[idx].title);
    }

    // ==================== 本地状态打包与应用 ====================

    function buildLocalPayload() {
        const history = readJson(STORAGE_KEYS.HISTORY, []);
        const historyDeleted = pruneTombstones(readJson(STORAGE_KEYS.HISTORY_DELETED, {}));
        const historyClearedAt = parseInt(localStorage.getItem(STORAGE_KEYS.HISTORY_CLEARED_AT) || '0', 10) || 0;
        const watchlist = getWatchlist();
        const watchlistDeleted = pruneTombstones(readJson(STORAGE_KEYS.WATCHLIST_DELETED, {}));
        const introSkipMap = readJson(STORAGE_KEYS.INTRO_SKIP_MAP, {});
        const introSkipUpdatedAt = readJson(STORAGE_KEYS.INTRO_SKIP_UPDATED_AT, {});
        const rateNum = parseFloat(localStorage.getItem(STORAGE_KEYS.PREFERRED_RATE) || '1');
        const preferredPlaybackRate = (!isNaN(rateNum) && rateNum >= 0.5 && rateNum <= 3.0) ? rateNum : 1.0;
        const preferredRateUpdatedAt = parseInt(localStorage.getItem(STORAGE_KEYS.PREFERRED_RATE_UPDATED_AT) || '0', 10) || 0;

        return {
            version: 1,
            updatedAt: Date.now(),
            history: Array.isArray(history) ? history.slice(0, MAX_HISTORY) : [],
            historyDeleted,
            historyClearedAt,
            watchlist: Array.isArray(watchlist) ? watchlist.slice(0, MAX_WATCHLIST) : [],
            watchlistDeleted,
            introSkipMap: (introSkipMap && typeof introSkipMap === 'object' && !Array.isArray(introSkipMap)) ? introSkipMap : {},
            introSkipUpdatedAt: (introSkipUpdatedAt && typeof introSkipUpdatedAt === 'object' && !Array.isArray(introSkipUpdatedAt)) ? introSkipUpdatedAt : {},
            preferredPlaybackRate,
            preferredRateUpdatedAt
        };
    }

    function payloadFingerprint(payload) {
        const { updatedAt, ...rest } = payload || {};
        return JSON.stringify(rest);
    }

    function applyMergedStateToLocal(merged) {
        if (!merged || typeof merged !== 'object') return;
        if (Array.isArray(merged.history)) {
            writeJson(STORAGE_KEYS.HISTORY, merged.history.slice(0, MAX_HISTORY));
        }
        if (merged.historyDeleted && typeof merged.historyDeleted === 'object') {
            writeJson(STORAGE_KEYS.HISTORY_DELETED, merged.historyDeleted);
        }
        if (typeof merged.historyClearedAt === 'number') {
            localStorage.setItem(STORAGE_KEYS.HISTORY_CLEARED_AT, String(merged.historyClearedAt));
        }
        if (Array.isArray(merged.watchlist)) {
            saveWatchlist(merged.watchlist);
        }
        if (merged.watchlistDeleted && typeof merged.watchlistDeleted === 'object') {
            writeJson(STORAGE_KEYS.WATCHLIST_DELETED, merged.watchlistDeleted);
        }
        if (merged.introSkipMap && typeof merged.introSkipMap === 'object') {
            writeJson(STORAGE_KEYS.INTRO_SKIP_MAP, merged.introSkipMap);
        }
        if (merged.introSkipUpdatedAt && typeof merged.introSkipUpdatedAt === 'object') {
            writeJson(STORAGE_KEYS.INTRO_SKIP_UPDATED_AT, merged.introSkipUpdatedAt);
        }
        if (typeof merged.preferredPlaybackRate === 'number' && merged.preferredPlaybackRate >= 0.5 && merged.preferredPlaybackRate <= 3.0) {
            localStorage.setItem(STORAGE_KEYS.PREFERRED_RATE, String(merged.preferredPlaybackRate));
        }
        if (typeof merged.preferredRateUpdatedAt === 'number') {
            localStorage.setItem(STORAGE_KEYS.PREFERRED_RATE_UPDATED_AT, String(merged.preferredRateUpdatedAt));
        }

        localStorage.setItem(STORAGE_KEYS.LAST_SYNC_AT, String(Date.now()));
        localStorage.setItem(STORAGE_KEYS.LAST_PUSH_FINGERPRINT, payloadFingerprint(buildLocalPayload()));

        // 刷新界面
        if (typeof loadViewingHistory === 'function') loadViewingHistory();
        if (typeof renderContinueWatching === 'function') renderContinueWatching();
        renderWatchlistArea();
        refreshAllWatchlistButtons();
        if (typeof updateSkipIntroUI === 'function') updateSkipIntroUI();
        updateSyncIndicatorUI();
    }

    // ==================== 云端通讯核心 ====================

    async function getAuthHashSafe() {
        if (window.ProxyAuth && typeof window.ProxyAuth.getPasswordHash === 'function') {
            return await window.ProxyAuth.getPasswordHash();
        }
        return localStorage.getItem('passwordHash') || (window.__ENV__ && window.__ENV__.PASSWORD) || '';
    }

    async function syncNow(options = {}) {
        const { force = false, silent = true, reason = 'manual' } = options;
        const syncId = getSyncId();
        if (!syncId || !isAppUnlocked()) return { ok: false, skipped: true };
        if (isSyncing && !force) return { ok: false, busy: true };

        const authHash = await getAuthHashSafe();
        if (!authHash) return { ok: false, noAuth: true };

        const localPayload = buildLocalPayload();
        const fp = payloadFingerprint(localPayload);
        const lastFp = localStorage.getItem(STORAGE_KEYS.LAST_PUSH_FINGERPRINT) || '';

        // 如果本地内容没变且不是强制拉取/合并，只走低成本 GET（免费 10 万次/天）
        const shouldPost = force || reason === 'enable' || fp !== lastFp;

        isSyncing = true;
        updateSyncIndicatorUI(true);
        try {
            let resp;
            if (shouldPost) {
                resp = await fetch(SYNC_ENDPOINT, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-LiangTV-Auth': authHash,
                        'X-LiangTV-Sync-Id': syncId
                    },
                    body: JSON.stringify(localPayload),
                    keepalive: true
                });
                lastPushSentAt = Date.now();
            } else {
                resp = await fetch(`${SYNC_ENDPOINT}?syncId=${encodeURIComponent(syncId)}`, {
                    method: 'GET',
                    headers: {
                        'X-LiangTV-Auth': authHash,
                        'X-LiangTV-Sync-Id': syncId
                    }
                });
            }

            if (!resp.ok) {
                throw new Error(`HTTP ${resp.status}`);
            }

            const result = await resp.json();
            if (!result || result.ok !== true) {
                throw new Error((result && (result.error || result.msg)) || '同步响应无效');
            }
            if (result.enabled === false) {
                if (!silent && typeof showToast === 'function') {
                    showToast('云端同步存储未启用，已保存在本机', 'warning');
                }
                return { ok: false, enabled: false };
            }

            if (result.data) {
                // 若只是 GET 拉取且云端有更新数据，合并到本地
                if (!shouldPost && result.exists) {
                    applyMergedStateToLocal(result.data);
                } else if (shouldPost) {
                    applyMergedStateToLocal(result.data);
                } else {
                    localStorage.setItem(STORAGE_KEYS.LAST_SYNC_AT, String(Date.now()));
                }
            }

            if (!silent && typeof showToast === 'function') {
                showToast('云同步完成', 'success');
            }
            return { ok: true, enabled: true, written: Boolean(result.written) };
        } catch (err) {
            console.warn('[LiangSync] 同步失败:', err.message);
            if (!silent && typeof showToast === 'function') {
                showToast(`云同步暂时失败：${err.message}`, 'error');
            }
            return { ok: false, error: err.message };
        } finally {
            isSyncing = false;
            updateSyncIndicatorUI(false);
        }
    }

    function schedulePush(reason = 'change', delayMs = 1500) {
        if (!isSyncEnabled() || !isAppUnlocked()) return;
        // 播放暂停等高频操作设置最小 25 秒间隔，保护 KV 免费写额度
        if (reason === 'pause' && (Date.now() - lastPushSentAt) < 25000) {
            return;
        }
        if (pushTimer) clearTimeout(pushTimer);
        pushTimer = setTimeout(() => {
            pushTimer = null;
            syncNow({ force: false, silent: true, reason });
        }, delayMs);
    }

    function flushWithBeacon() {
        const syncId = getSyncId();
        if (!syncId || !isAppUnlocked()) return;
        const authHash = localStorage.getItem('proxyAuthHash') || localStorage.getItem('passwordHash') || (window.__ENV__ && window.__ENV__.PASSWORD) || '';
        if (!authHash) return;

        const payload = buildLocalPayload();
        const fp = payloadFingerprint(payload);
        const lastFp = localStorage.getItem(STORAGE_KEYS.LAST_PUSH_FINGERPRINT) || '';
        if (fp === lastFp) return;

        const url = `${SYNC_ENDPOINT}?auth=${encodeURIComponent(authHash)}&syncId=${encodeURIComponent(syncId)}`;
        const body = JSON.stringify(payload);
        try {
            if (navigator.sendBeacon) {
                const sent = navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }));
                if (sent) {
                    localStorage.setItem(STORAGE_KEYS.LAST_PUSH_FINGERPRINT, fp);
                    lastPushSentAt = Date.now();
                    return;
                }
            }
            fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, keepalive: true }).catch(() => {});
        } catch {}
    }

    // 墓碑与元数据变动记录助手
    function markHistoryDeleted(url, title, episodeIndex) {
        const deleted = pruneTombstones(readJson(STORAGE_KEYS.HISTORY_DELETED, {}));
        const now = Date.now();
        if (url) deleted[String(url).trim()] = now;
        const normTitle = normalizeTitleKey(title);
        if (normTitle) {
            const ep = episodeIndex !== undefined && episodeIndex !== null ? String(episodeIndex) : '';
            deleted[`t:${normTitle}::${ep}`] = now;
        }
        writeJson(STORAGE_KEYS.HISTORY_DELETED, deleted);
        schedulePush('history-delete', 1200);
    }

    function markHistoryCleared() {
        localStorage.setItem(STORAGE_KEYS.HISTORY_CLEARED_AT, String(Date.now()));
        schedulePush('history-clear', 800);
    }

    function markIntroSkipChanged(title) {
        if (!title) return;
        const map = readJson(STORAGE_KEYS.INTRO_SKIP_UPDATED_AT, {});
        map[title] = Date.now();
        writeJson(STORAGE_KEYS.INTRO_SKIP_UPDATED_AT, map);
        schedulePush('intro-skip', 1200);
    }

    function markPreferredRateChanged() {
        localStorage.setItem(STORAGE_KEYS.PREFERRED_RATE_UPDATED_AT, String(Date.now()));
        schedulePush('rate', 1500);
    }

    // ==================== 云同步弹窗 UI ====================

    function formatSyncTime(ts) {
        if (!ts) return '尚未同步';
        const diff = Math.floor((Date.now() - ts) / 1000);
        if (diff < 60) return '刚刚';
        if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
        if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
        const d = new Date(ts);
        return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }

    function updateSyncIndicatorUI(busy = false) {
        const dot = document.getElementById('syncStatusDot');
        const btn = document.getElementById('syncStatusBtn');
        const settingsBadge = document.getElementById('settingsSyncBadge');
        const enabled = isSyncEnabled();

        if (dot) {
            if (enabled) {
                dot.classList.remove('hidden');
                dot.classList.toggle('animate-pulse', Boolean(busy));
            } else {
                dot.classList.add('hidden');
            }
        }
        if (btn) {
            const hint = localStorage.getItem(STORAGE_KEYS.SYNC_HINT) || '';
            btn.title = enabled ? `云同步已开启（${hint}）` : '开启多端云同步';
            btn.classList.toggle('border-emerald-500/60', enabled);
        }
        if (settingsBadge) {
            settingsBadge.textContent = enabled ? '已开启' : '未开启';
            settingsBadge.className = enabled
                ? 'text-xs px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'text-xs px-2 py-0.5 rounded-full bg-[#222] text-gray-400 border border-[#333]';
        }
    }

    function openSyncModal() {
        const modal = document.getElementById('syncModal');
        if (!modal) return;
        renderSyncModalBody();
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function closeSyncModal() {
        const modal = document.getElementById('syncModal');
        if (!modal) return;
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }

    function renderSyncModalBody() {
        const body = document.getElementById('syncModalBody');
        if (!body) return;

        const enabled = isSyncEnabled();
        const hint = escapeHtml(localStorage.getItem(STORAGE_KEYS.SYNC_HINT) || '••••');
        const lastAt = parseInt(localStorage.getItem(STORAGE_KEYS.LAST_SYNC_AT) || '0', 10) || 0;
        const historyCount = readJson(STORAGE_KEYS.HISTORY, []).length;
        const watchCount = getWatchlist().length;

        if (enabled) {
            body.innerHTML = `
                <div class="space-y-4">
                    <div class="p-4 rounded-lg bg-[#18181b] border border-emerald-500/40">
                        <div class="flex items-center justify-between mb-2">
                            <span class="text-sm font-semibold text-emerald-300 flex items-center gap-2">
                                <span class="w-2 h-2 rounded-full bg-emerald-400 inline-block"></span>
                                云同步已开启
                            </span>
                            <span class="text-xs text-gray-400">上次同步：${formatSyncTime(lastAt)}</span>
                        </div>
                        <div class="text-xs text-gray-400 space-y-1">
                            <div>当前暗号：<span class="text-gray-200 font-mono">${hint}</span></div>
                            <div>已托管数据：观看历史 ${historyCount} 部 · 想看清单 ${watchCount} 部 · 跳片头与倍速偏好</div>
                        </div>
                    </div>

                    <p class="text-xs text-gray-400 leading-relaxed">
                        在另一台手机或电脑上填入相同暗号即可自动同步；不同暗号之间数据完全隔离，彼此不可见
                    </p>

                    <div class="flex gap-2">
                        <button id="syncNowBtn" type="button" onclick="window.LiangSync.manualSync()"
                                class="flex-1 py-2.5 bg-pink-600 hover:bg-pink-700 text-white text-sm font-medium rounded-lg transition-colors">
                            立即同步
                        </button>
                        <button type="button" onclick="window.LiangSync.disableSync()"
                                class="px-4 py-2.5 bg-[#222] hover:bg-red-900/50 border border-[#333] hover:border-red-500/50 text-gray-300 hover:text-red-300 text-sm rounded-lg transition-colors">
                            退出同步
                        </button>
                    </div>
                </div>
            `;
        } else {
            body.innerHTML = `
                <div class="space-y-4">
                    <p class="text-sm text-gray-300 leading-relaxed">
                        设一个只有你自己知道的私人同步暗号，在手机和电脑上填同一个暗号，就能自动同步观看进度、想看清单和跳过片头设置
                    </p>
                    <p class="text-xs text-gray-500">
                        暗号经本地加密后隔离存储，家人各自用自己的暗号，彼此完全看不到对方记录
                    </p>

                    <div>
                        <label for="syncPassphraseInput" class="block text-xs text-gray-400 mb-1.5">私人同步暗号（4～32 位，支持中文/字母/数字）</label>
                        <div class="flex gap-2">
                            <input type="password" id="syncPassphraseInput" autocomplete="off"
                                   placeholder="例如：星河-8429"
                                   class="flex-1 bg-[#18181b] border border-[#333] focus:border-pink-500 text-white px-3 py-2 rounded-lg text-sm focus:outline-none">
                            <button type="button" onclick="window.LiangSync.toggleInputVisible()"
                                    class="px-3 py-2 bg-[#222] hover:bg-[#333] border border-[#333] text-gray-300 text-xs rounded-lg">
                                显示
                            </button>
                        </div>
                        <div class="mt-2 flex items-center gap-2">
                            <button type="button" onclick="window.LiangSync.fillRandomCode()"
                                    class="text-xs px-2.5 py-1 bg-[#222] hover:bg-[#333] border border-[#333] text-gray-200 rounded transition-colors">
                                随机生成好记暗号
                            </button>
                            <button type="button" id="copySyncCodeBtn" onclick="window.LiangSync.copyInputCode()"
                                    class="hidden text-xs px-2.5 py-1 bg-[#222] hover:bg-[#333] border border-[#333] text-pink-300 rounded transition-colors">
                                复制暗号
                            </button>
                        </div>
                    </div>

                    <button id="enableSyncSubmitBtn" type="button" onclick="window.LiangSync.enableFromInput()"
                            class="w-full py-2.5 bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500 hover:from-indigo-600 hover:via-purple-600 hover:to-pink-600 text-white text-sm font-medium rounded-lg transition-all">
                        开启云同步并合并数据
                    </button>
                </div>
            `;
        }
    }

    function toggleInputVisible() {
        const input = document.getElementById('syncPassphraseInput');
        if (!input) return;
        input.type = input.type === 'password' ? 'text' : 'password';
    }

    function fillRandomCode() {
        const input = document.getElementById('syncPassphraseInput');
        const copyBtn = document.getElementById('copySyncCodeBtn');
        if (!input) return;
        input.value = generateRandomPassphrase();
        input.type = 'text';
        if (copyBtn) copyBtn.classList.remove('hidden');
        if (typeof showToast === 'function') {
            showToast('已生成暗号，记得复制保存到另一台设备', 'info');
        }
    }

    async function copyInputCode() {
        const input = document.getElementById('syncPassphraseInput');
        if (!input || !input.value.trim()) return;
        try {
            await navigator.clipboard.writeText(input.value.trim());
            if (typeof showToast === 'function') showToast('暗号已复制', 'success');
        } catch {
            input.select();
            document.execCommand('copy');
            if (typeof showToast === 'function') showToast('暗号已复制', 'success');
        }
    }

    async function enableFromInput() {
        const input = document.getElementById('syncPassphraseInput');
        const btn = document.getElementById('enableSyncSubmitBtn');
        if (!input) return;
        const code = input.value.trim();
        if (code.length < 4 || code.length > 64) {
            if (typeof showToast === 'function') showToast('暗号长度请设为 4～64 位', 'warning');
            input.focus();
            return;
        }
        if (btn) {
            btn.disabled = true;
            btn.textContent = '正在加密并同步...';
        }
        try {
            const syncId = await deriveSyncId(code);
            localStorage.setItem(STORAGE_KEYS.SYNC_ID, syncId);
            localStorage.setItem(STORAGE_KEYS.SYNC_HINT, makeCodeHint(code));
            localStorage.removeItem(STORAGE_KEYS.LAST_PUSH_FINGERPRINT);
            const res = await syncNow({ force: true, silent: false, reason: 'enable' });
            if (res && res.ok) {
                renderSyncModalBody();
                updateSyncIndicatorUI(false);
            } else {
                // 失败则回退未开启态，避免卡在半配置状态
                localStorage.removeItem(STORAGE_KEYS.SYNC_ID);
                localStorage.removeItem(STORAGE_KEYS.SYNC_HINT);
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = '开启云同步并合并数据';
                }
            }
        } catch (err) {
            if (typeof showToast === 'function') showToast(`开启失败：${err.message}`, 'error');
            if (btn) {
                btn.disabled = false;
                btn.textContent = '开启云同步并合并数据';
            }
        }
    }

    async function manualSync() {
        const btn = document.getElementById('syncNowBtn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '正在同步...';
        }
        await syncNow({ force: true, silent: false, reason: 'manual' });
        renderSyncModalBody();
    }

    function disableSync() {
        localStorage.removeItem(STORAGE_KEYS.SYNC_ID);
        localStorage.removeItem(STORAGE_KEYS.SYNC_HINT);
        localStorage.removeItem(STORAGE_KEYS.LAST_SYNC_AT);
        localStorage.removeItem(STORAGE_KEYS.LAST_PUSH_FINGERPRINT);
        updateSyncIndicatorUI(false);
        renderSyncModalBody();
        if (typeof showToast === 'function') {
            showToast('已退出云同步，本机观看记录与想看清单已保留', 'info');
        }
    }

    // ==================== 生命周期自动接入 ====================

    document.addEventListener('DOMContentLoaded', () => {
        updateSyncIndicatorUI(false);
        renderWatchlistArea();
        if (isSyncEnabled() && isAppUnlocked()) {
            // 延迟 400ms 后台静默同步，不抢首屏主线程
            setTimeout(() => {
                syncNow({ force: false, silent: true, reason: 'boot' });
            }, 400);
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            flushWithBeacon();
        } else {
            renderWatchlistArea();
            if (isSyncEnabled() && isAppUnlocked()) {
                syncNow({ force: false, silent: true, reason: 'resume' });
            }
        }
    });

    document.addEventListener('passwordVerified', () => {
        updateSyncIndicatorUI(false);
        renderWatchlistArea();
        if (isSyncEnabled()) {
            syncNow({ force: false, silent: true, reason: 'unlock' });
        }
    });

    window.addEventListener('pagehide', () => {
        flushWithBeacon();
    });

    window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEYS.WATCHLIST) {
            renderWatchlistArea();
            refreshAllWatchlistButtons();
        } else if (e.key === STORAGE_KEYS.SYNC_ID) {
            updateSyncIndicatorUI(false);
        }
    });

    window.LiangSync = {
        isEnabled: isSyncEnabled,
        deriveSyncId,
        syncNow,
        schedulePush,
        flushWithBeacon,
        markHistoryDeleted,
        markHistoryCleared,
        markIntroSkipChanged,
        markPreferredRateChanged,
        openModal: openSyncModal,
        closeModal: closeSyncModal,
        toggleInputVisible,
        fillRandomCode,
        copyInputCode,
        enableFromInput,
        manualSync,
        disableSync,
        updateIndicator: updateSyncIndicatorUI
    };

    window.Watchlist = {
        getAll: getWatchlist,
        has: isInWatchlist,
        toggle: toggleWatchlist,
        remove: removeWatchlistByTitle,
        removeByIndex: removeWatchlistByIndex,
        playByIndex: playWatchlistItem,
        render: renderWatchlistArea,
        refreshButtons: refreshAllWatchlistButtons
    };
})();
