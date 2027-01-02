// 豆瓣热门电影电视剧推荐功能

// 豆瓣标签列表 - 修改为默认标签（内置 TOP250 与极米榜单对齐）
let defaultMovieTags = ['热门', 'TOP250', '最新', '经典', '豆瓣高分', '冷门佳片', '华语', '欧美', '韩国', '日本', '动作', '喜剧', '日综', '爱情', '科幻', '悬疑', '恐怖', '治愈'];
let defaultTvTags = ['热门', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片'];

// 用户标签列表 - 存储用户实际使用的标签（包含保留的系统标签和用户添加的自定义标签）
let movieTags = [];
let tvTags = [];

// 加载用户标签
function loadUserTags() {
    try {
        // 尝试从本地存储加载用户保存的标签
        const savedMovieTags = localStorage.getItem('userMovieTags');
        const savedTvTags = localStorage.getItem('userTvTags');
        
        // 如果本地存储中有标签数据，则使用它（老用户自动在电影标签第 2 位补上 TOP250）
        if (savedMovieTags) {
            movieTags = JSON.parse(savedMovieTags);
            if (Array.isArray(movieTags) && !movieTags.includes('TOP250') && localStorage.getItem('doubanTop250Migrated') !== '1') {
                movieTags.splice(Math.min(1, movieTags.length), 0, 'TOP250');
                localStorage.setItem('userMovieTags', JSON.stringify(movieTags));
                localStorage.setItem('doubanTop250Migrated', '1');
            }
        } else {
            // 否则使用默认标签
            movieTags = [...defaultMovieTags];
        }
        
        if (savedTvTags) {
            tvTags = JSON.parse(savedTvTags);
        } else {
            // 否则使用默认标签
            tvTags = [...defaultTvTags];
        }
    } catch (e) {
        console.error('加载标签失败：', e);
        // 初始化为默认值，防止错误
        movieTags = [...defaultMovieTags];
        tvTags = [...defaultTvTags];
    }
}

// 保存用户标签
function saveUserTags() {
    try {
        localStorage.setItem('userMovieTags', JSON.stringify(movieTags));
        localStorage.setItem('userTvTags', JSON.stringify(tvTags));
    } catch (e) {
        console.error('保存标签失败：', e);
        showToast('保存标签失败', 'error');
    }
}

let doubanMovieTvCurrentSwitch = 'movie';
let doubanCurrentTag = '热门';
let doubanPageStart = 0;
const doubanPageSize = 16; // 一次显示的项目数量

// 初始化豆瓣功能
function initDouban() {
    // 设置豆瓣开关的初始状态
    const doubanToggle = document.getElementById('doubanToggle');
    if (doubanToggle) {
        const isEnabled = localStorage.getItem('doubanEnabled') === 'true';
        doubanToggle.checked = isEnabled;
        
        // 设置开关外观
        const toggleBg = doubanToggle.nextElementSibling;
        const toggleDot = toggleBg.nextElementSibling;
        if (isEnabled) {
            toggleBg.classList.add('bg-pink-600');
            toggleDot.classList.add('translate-x-6');
        }
        
        // 添加事件监听
        doubanToggle.addEventListener('change', function(e) {
            const isChecked = e.target.checked;
            localStorage.setItem('doubanEnabled', isChecked);
            
            // 更新开关外观
            if (isChecked) {
                toggleBg.classList.add('bg-pink-600');
                toggleDot.classList.add('translate-x-6');
            } else {
                toggleBg.classList.remove('bg-pink-600');
                toggleDot.classList.remove('translate-x-6');
            }
            
            // 更新显示状态
            updateDoubanVisibility();
        });
        
        // 初始更新显示状态
        updateDoubanVisibility();

        // 滚动到页面顶部
        window.scrollTo(0, 0);
    }

    // 加载用户标签
    loadUserTags();

    // 渲染电影/电视剧切换
    renderDoubanMovieTvSwitch();
    
    // 渲染豆瓣标签
    renderDoubanTags();
    
    // 换一批按钮事件监听
    setupDoubanRefreshBtn();
    
    // 初始加载热门内容
    if (localStorage.getItem('doubanEnabled') === 'true') {
        renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
    }
}

// 根据设置更新豆瓣区域的显示状态
function updateDoubanVisibility() {
    const doubanArea = document.getElementById('doubanArea');
    if (!doubanArea) return;
    
    const isEnabled = localStorage.getItem('doubanEnabled') === 'true';
    const isSearching = document.getElementById('resultsArea') && 
        !document.getElementById('resultsArea').classList.contains('hidden');
    
    // 只有在启用且没有搜索结果显示时才显示豆瓣区域
    if (isEnabled && !isSearching) {
        doubanArea.classList.remove('hidden');
        // 如果豆瓣结果为空，重新加载
        if (document.getElementById('douban-results').children.length === 0) {
            renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
        }
    } else {
        doubanArea.classList.add('hidden');
    }
    if (window.Watchlist && typeof window.Watchlist.render === 'function') {
        window.Watchlist.render();
    }
}

// 只填充搜索框，不执行搜索，让用户自主决定搜索时机
function fillSearchInput(title) {
    if (!title) return;
    
    // 安全处理标题，防止XSS
    const safeTitle = title
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    
    const input = document.getElementById('searchInput');
    if (input) {
        input.value = safeTitle;
        
        // 聚焦搜索框，便于用户立即使用键盘操作
        input.focus();
        
        // 显示一个提示，告知用户点击搜索按钮进行搜索
        showToast('已填充搜索内容，点击搜索按钮开始搜索', 'info');
    }
}

// 填充搜索框并执行搜索
function fillAndSearch(title) {
    if (!title) return;
    
    // 安全处理标题，防止XSS
    const safeTitle = title
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    
    const input = document.getElementById('searchInput');
    if (input) {
        input.value = safeTitle;
        search(); // 使用已有的search函数执行搜索
        
        // 同时更新浏览器URL，使其反映当前的搜索状态
        try {
            // 使用URI编码确保特殊字符能够正确显示
            const encodedQuery = encodeURIComponent(safeTitle);
            // 使用HTML5 History API更新URL，不刷新页面
            window.history.pushState(
                { search: safeTitle }, 
                `搜索: ${safeTitle} - LiangTV`, 
                `/s=${encodedQuery}`
            );
            // 更新页面标题
            document.title = `搜索: ${safeTitle} - LiangTV`;
        } catch (e) {
            console.error('更新浏览器历史失败:', e);
        }
    }
}

// 填充搜索框，确保至少选中一个可用数据源，然后执行搜索
async function fillAndSearchWithDouban(title) {
    if (!title) return;
    
    // 安全处理标题，防止XSS
    const safeTitle = title
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    
    // 如果当前没有选中任何数据源，自动勾选默认可用源
    if (typeof selectedAPIs !== 'undefined' && selectedAPIs.length === 0) {
        const fallbackApis = (typeof DEFAULT_SELECTED_APIS !== 'undefined' && Array.isArray(DEFAULT_SELECTED_APIS))
            ? DEFAULT_SELECTED_APIS
            : Object.keys(API_SITES || {}).filter(key => !API_SITES[key]?.adult).slice(0, 5);

        fallbackApis.forEach(apiKey => {
            const cb = document.querySelector(`input[id="api_${apiKey}"]`);
            if (cb) cb.checked = true;
        });

        if (typeof updateSelectedAPIs === 'function') {
            updateSelectedAPIs();
        } else {
            selectedAPIs = [...fallbackApis];
            localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
            const countEl = document.getElementById('selectedApiCount');
            if (countEl) {
                countEl.textContent = selectedAPIs.length;
            }
        }
        showToast('已自动选择默认可用数据源', 'info');
    }
    
    // 填充搜索框并执行搜索
    const input = document.getElementById('searchInput');
    if (input) {
        input.value = safeTitle;
        await search(); // 使用已有的search函数执行搜索
        
        // 更新浏览器URL，使其反映当前的搜索状态
        try {
            // 使用URI编码确保特殊字符能够正确显示
            const encodedQuery = encodeURIComponent(safeTitle);
            // 使用HTML5 History API更新URL，不刷新页面
            window.history.pushState(
                { search: safeTitle }, 
                `搜索: ${safeTitle} - LiangTV`, 
                `/s=${encodedQuery}`
            );
            // 更新页面标题
            document.title = `搜索: ${safeTitle} - LiangTV`;
        } catch (e) {
            console.error('更新浏览器历史失败:', e);
        }

        if (window.innerWidth <= 768) {
          window.scrollTo({
              top: 0,
              behavior: 'smooth'
          });
        }
    }
}

// 渲染电影/电视剧切换器
function renderDoubanMovieTvSwitch() {
    // 获取切换按钮元素
    const movieToggle = document.getElementById('douban-movie-toggle');
    const tvToggle = document.getElementById('douban-tv-toggle');

    if (!movieToggle ||!tvToggle) return;

    movieToggle.addEventListener('click', function() {
        if (doubanMovieTvCurrentSwitch !== 'movie') {
            // 更新按钮样式
            movieToggle.classList.add('bg-pink-600', 'text-white');
            movieToggle.classList.remove('text-gray-300');
            
            tvToggle.classList.remove('bg-pink-600', 'text-white');
            tvToggle.classList.add('text-gray-300');
            
            doubanMovieTvCurrentSwitch = 'movie';
            doubanCurrentTag = '热门';

            // 重新加载豆瓣内容
            renderDoubanTags(movieTags);

            // 换一批按钮事件监听
            setupDoubanRefreshBtn();
            
            // 初始加载热门内容
            if (localStorage.getItem('doubanEnabled') === 'true') {
                renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
            }
        }
    });
    
    // 电视剧按钮点击事件
    tvToggle.addEventListener('click', function() {
        if (doubanMovieTvCurrentSwitch !== 'tv') {
            // 更新按钮样式
            tvToggle.classList.add('bg-pink-600', 'text-white');
            tvToggle.classList.remove('text-gray-300');
            
            movieToggle.classList.remove('bg-pink-600', 'text-white');
            movieToggle.classList.add('text-gray-300');
            
            doubanMovieTvCurrentSwitch = 'tv';
            doubanCurrentTag = '热门';

            // 重新加载豆瓣内容
            renderDoubanTags(tvTags);

            // 换一批按钮事件监听
            setupDoubanRefreshBtn();
            
            // 初始加载热门内容
            if (localStorage.getItem('doubanEnabled') === 'true') {
                renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
            }
        }
    });
}

// 渲染豆瓣标签选择器
function renderDoubanTags(tags) {
    const tagContainer = document.getElementById('douban-tags');
    if (!tagContainer) return;
    
    // 确定当前应该使用的标签列表
    const currentTags = doubanMovieTvCurrentSwitch === 'movie' ? movieTags : tvTags;
    
    // 清空标签容器
    tagContainer.innerHTML = '';

    // 先添加标签管理按钮
    const manageBtn = document.createElement('button');
    manageBtn.className = 'py-1.5 px-3.5 rounded text-sm font-medium transition-all duration-300 bg-[#1a1a1a] text-gray-300 hover:bg-pink-700 hover:text-white border border-[#333] hover:border-white';
    manageBtn.innerHTML = '<span class="flex items-center"><svg class="w-3 h-3 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6v6m0 0v6m0-6h6m-6 0H6"></path></svg>管理标签</span>';
    manageBtn.onclick = function() {
        showTagManageModal();
    };
    tagContainer.appendChild(manageBtn);

    // 添加所有标签
    currentTags.forEach(tag => {
        const btn = document.createElement('button');
        
        // 设置样式
        let btnClass = 'py-1.5 px-3.5 rounded text-sm font-medium transition-all duration-300 border ';
        
        // 当前选中的标签使用高亮样式
        if (tag === doubanCurrentTag) {
            btnClass += 'bg-pink-600 text-white shadow-md border-white';
        } else {
            btnClass += 'bg-[#1a1a1a] text-gray-300 hover:bg-pink-700 hover:text-white border-[#333] hover:border-white';
        }
        
        btn.className = btnClass;
        btn.textContent = tag;
        
        btn.onclick = function() {
            if (doubanCurrentTag !== tag) {
                doubanCurrentTag = tag;
                doubanPageStart = 0;
                renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
                renderDoubanTags();
            }
        };
        
        tagContainer.appendChild(btn);
    });
}

// 设置换一批按钮事件
function setupDoubanRefreshBtn() {
    // 修复ID，使用正确的ID douban-refresh 而不是 douban-refresh-btn
    const btn = document.getElementById('douban-refresh');
    if (!btn) return;
    
    btn.onclick = function() {
        const isTop250 = doubanMovieTvCurrentSwitch === 'movie' && doubanCurrentTag === 'TOP250';
        if (isTop250) {
            doubanPageStart += 20;
            if (doubanPageStart >= 250) {
                doubanPageStart = 0;
            }
            renderRecommend(doubanCurrentTag, 20, doubanPageStart);
            return;
        }
        doubanPageStart += doubanPageSize;
        if (doubanPageStart > 9 * doubanPageSize) {
            doubanPageStart = 0;
        }
        
        renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
    };
}

function fetchDoubanTags() {
    const movieTagsTarget = `https://movie.douban.com/j/search_tags?type=movie`
    fetchDoubanData(movieTagsTarget)
        .then(data => {
            movieTags = data.tags;
            if (doubanMovieTvCurrentSwitch === 'movie') {
                renderDoubanTags(movieTags);
            }
        })
        .catch(error => {
            console.error("获取豆瓣热门电影标签失败：", error);
        });
    const tvTagsTarget = `https://movie.douban.com/j/search_tags?type=tv`
    fetchDoubanData(tvTagsTarget)
       .then(data => {
            tvTags = data.tags;
            if (doubanMovieTvCurrentSwitch === 'tv') {
                renderDoubanTags(tvTags);
            }
        })
       .catch(error => {
            console.error("获取豆瓣热门电视剧标签失败：", error);
        });
}

// 豆瓣首页榜单本地缓存配置（30 分钟有效，二次打开秒出，过期先出旧缓存后台静默刷新）
const DOUBAN_LOCAL_CACHE_PREFIX = 'douban_cache_v1_';
const DOUBAN_LOCAL_CACHE_TTL_MS = 30 * 60 * 1000;
const DOUBAN_LOCAL_CACHE_MAX_KEYS = 20;

function getDoubanLocalCacheKey(mediaType, tag, pageLimit, pageStart) {
    return `${DOUBAN_LOCAL_CACHE_PREFIX}${mediaType}_${tag}_${pageLimit}_${pageStart}`;
}

function readDoubanLocalCache(cacheKey) {
    try {
        const raw = localStorage.getItem(cacheKey);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.data || !Array.isArray(parsed.data.subjects) || parsed.data.subjects.length === 0) {
            return null;
        }
        const age = Date.now() - (parsed.ts || 0);
        return { data: parsed.data, fresh: age >= 0 && age < DOUBAN_LOCAL_CACHE_TTL_MS };
    } catch {
        return null;
    }
}

function writeDoubanLocalCache(cacheKey, data) {
    try {
        if (!data || !Array.isArray(data.subjects) || data.subjects.length === 0) return;
        localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data }));
        // 清理过多旧缓存，避免占用 localStorage
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith(DOUBAN_LOCAL_CACHE_PREFIX)) {
                try {
                    const item = JSON.parse(localStorage.getItem(k) || '{}');
                    keys.push({ k, ts: item.ts || 0 });
                } catch {
                    keys.push({ k, ts: 0 });
                }
            }
        }
        if (keys.length > DOUBAN_LOCAL_CACHE_MAX_KEYS) {
            keys.sort((a, b) => a.ts - b.ts);
            keys.slice(0, keys.length - DOUBAN_LOCAL_CACHE_MAX_KEYS).forEach(entry => {
                localStorage.removeItem(entry.k);
            });
        }
    } catch {
        // 忽略存储空间满等异常
    }
}

let doubanRenderToken = 0;
const TOP250_PAGE_SIZE = 20;
const TOP250_TOTAL = 250;
const TOP250_MAX_PAGE = Math.ceil(TOP250_TOTAL / TOP250_PAGE_SIZE);
let top250LoadedEndPage = 1;
let top250LoadingMore = false;

function ensureDoubanLoadMoreContainer() {
    const resultsEl = document.getElementById('douban-results');
    if (!resultsEl || !resultsEl.parentNode) return null;
    let wrap = document.getElementById('douban-load-more-wrap');
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = 'douban-load-more-wrap';
        wrap.className = 'mt-6 flex justify-center hidden';
        resultsEl.insertAdjacentElement('afterend', wrap);
    }
    return wrap;
}

function updateTop250LoadMoreUI(show, endPage = 1, loading = false) {
    const wrap = ensureDoubanLoadMoreContainer();
    if (!wrap) return;
    if (!show) {
        wrap.classList.add('hidden');
        wrap.innerHTML = '';
        return;
    }

    const shownCount = Math.min(TOP250_TOTAL, endPage * TOP250_PAGE_SIZE);
    wrap.classList.remove('hidden');

    if (endPage >= TOP250_MAX_PAGE) {
        wrap.innerHTML = `<span class="text-xs text-gray-500 py-2">已展示全部 ${TOP250_TOTAL} 部豆瓣经典</span>`;
        return;
    }

    const nextStart = endPage * TOP250_PAGE_SIZE + 1;
    const nextEnd = Math.min(TOP250_TOTAL, (endPage + 1) * TOP250_PAGE_SIZE);
    wrap.innerHTML = `
        <button type="button" onclick="loadMoreDoubanTop250()" ${loading ? 'disabled' : ''}
            class="px-6 py-2.5 bg-[#1a1a1a] hover:bg-pink-600 border border-[#333] hover:border-pink-500 text-sm font-medium text-gray-200 hover:text-white rounded-lg transition-all disabled:opacity-60">
            ${loading ? '正在加载下一批...' : `加载更多 TOP${nextStart}–${nextEnd}（已展示 ${shownCount} / ${TOP250_TOTAL}）`}
        </button>
    `;
}

async function loadMoreDoubanTop250() {
    if (top250LoadingMore || top250LoadedEndPage >= TOP250_MAX_PAGE) return;
    const container = document.getElementById('douban-results');
    if (!container) return;

    const nextPage = top250LoadedEndPage + 1;
    const currentToken = doubanRenderToken;
    top250LoadingMore = true;
    updateTop250LoadMoreUI(true, top250LoadedEndPage, true);

    const cacheKey = getDoubanLocalCacheKey('movie', 'TOP250', TOP250_PAGE_SIZE, (nextPage - 1) * TOP250_PAGE_SIZE);
    const cached = readDoubanLocalCache(cacheKey);
    try {
        let data;
        if (cached && cached.fresh) {
            data = cached.data;
        } else {
            data = await fetchDoubanTop250ByPage(nextPage);
            writeDoubanLocalCache(cacheKey, data);
        }
        if (currentToken !== doubanRenderToken) return;
        await renderDoubanCards(data, container, true);
        top250LoadedEndPage = nextPage;
        updateTop250LoadMoreUI(true, top250LoadedEndPage, false);
    } catch (err) {
        console.error('加载更多 TOP250 失败：', err);
        if (typeof showToast === 'function') showToast('加载下一页失败，请重试', 'error');
        updateTop250LoadMoreUI(true, top250LoadedEndPage, false);
    } finally {
        top250LoadingMore = false;
    }
}
window.loadMoreDoubanTop250 = loadMoreDoubanTop250;

// 渲染热门推荐内容
function renderRecommend(tag, pageLimit, pageStart) {
    const container = document.getElementById("douban-results");
    if (!container) return;

    const currentToken = ++doubanRenderToken;
    const isTop250 = doubanMovieTvCurrentSwitch === 'movie' && tag === 'TOP250';
    const effectiveLimit = isTop250 ? TOP250_PAGE_SIZE : pageLimit;
    const top250Page = isTop250 ? Math.max(1, Math.min(TOP250_MAX_PAGE, Math.floor(pageStart / TOP250_PAGE_SIZE) + 1)) : 1;
    if (isTop250) {
        top250LoadedEndPage = top250Page;
        top250LoadingMore = false;
    }
    updateTop250LoadMoreUI(false);

    const cacheKey = getDoubanLocalCacheKey(doubanMovieTvCurrentSwitch, tag, effectiveLimit, pageStart);
    const cached = readDoubanLocalCache(cacheKey);

    // 命中本地缓存时立刻秒出卡片（无黑屏转圈等待）
    if (cached) {
        renderDoubanCards(cached.data, container, false).then(() => {
            if (currentToken === doubanRenderToken && isTop250) {
                updateTop250LoadMoreUI(true, top250LoadedEndPage, false);
            }
        });
        if (cached.fresh) {
            return;
        }
    } else {
        const loadingOverlayHTML = `
            <div class="absolute inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-10">
                <div class="flex items-center justify-center">
                    <div class="w-6 h-6 border-2 border-pink-500 border-t-transparent rounded-full animate-spin inline-block"></div>
                    <span class="text-pink-500 ml-4">加载中...</span>
                </div>
            </div>
        `;
        container.classList.add("relative");
        container.insertAdjacentHTML('beforeend', loadingOverlayHTML);
    }

    // 电影 TOP250 直接复用带 CF 边缘缓存的 /tvbox/douban?t=4 接口（带排名与高分角标）
    const requestPromise = isTop250
        ? fetchDoubanTop250ByPage(top250Page)
        : fetchDoubanData(`https://movie.douban.com/j/search_subjects?type=${doubanMovieTvCurrentSwitch}&tag=${tag}&sort=recommend&page_limit=${effectiveLimit}&page_start=${pageStart}`);

    // 使用通用请求函数（若已展示过期缓存，则在后台静默刷新）
    requestPromise
        .then(async data => {
            if (currentToken !== doubanRenderToken) return;
            writeDoubanLocalCache(cacheKey, data);
            await renderDoubanCards(data, container, false);
            if (currentToken === doubanRenderToken && isTop250) {
                updateTop250LoadMoreUI(true, top250LoadedEndPage, false);
            }
        })
        .catch(error => {
            console.error("获取豆瓣数据失败：", error);
            if (currentToken !== doubanRenderToken) return;
            if (cached) return; // 已有缓存兜底，不覆盖为报错
            container.innerHTML = `
                <div class="col-span-full text-center py-8">
                    <div class="text-red-400">❌ 获取豆瓣数据失败，请稍后重试</div>
                    <div class="text-gray-500 text-sm mt-2">提示：使用VPN可能有助于解决此问题</div>
                </div>
            `;
        });
}

// 复用 Cloudflare 边缘缓存的豆瓣 TOP250 接口，适配网页卡片数据结构
async function fetchDoubanTop250ByPage(pg) {
    const safePg = Math.max(1, Math.min(TOP250_MAX_PAGE, parseInt(pg, 10) || 1));
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    try {
        const resp = await fetch(`/tvbox/douban?t=4&pg=${safePg}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        const list = Array.isArray(json.list) ? json.list : [];
        const subjects = list.map(item => {
            const remarks = String(item.vod_remarks || '');
            const scoreMatch = remarks.match(/★\s*([\d.]+)/);
            const rankMatch = remarks.match(/(TOP\d+)/i);
            let cover = item.vod_pic || '';
            // 去掉同域前缀，统一走相对路径 /tvbox/img?u=...，兼容所有域名且避免重复编码
            cover = cover.replace(/^https?:\/\/[^/]+(?=\/tvbox\/img\?u=)/i, '');
            return {
                title: item.vod_name || '',
                cover,
                rate: scoreMatch ? scoreMatch[1] : '',
                rankBadge: rankMatch ? rankMatch[1] : '',
                url: `https://search.douban.com/movie/subject_search?search_text=${encodeURIComponent(item.vod_name || '')}`
            };
        });
        return { subjects };
    } catch (err) {
        clearTimeout(timeoutId);
        throw err;
    }
}

// 卡片想看收藏按钮点击处理（通过 dataset 传递，避免片名含引号出错）
function toggleDoubanWatchlistBtn(btn, event) {
    if (event) event.stopPropagation();
    if (!btn || !window.Watchlist) return;
    window.Watchlist.toggle({
        title: btn.dataset.watchlistTitle || '',
        cover: btn.dataset.watchlistCover || '',
        rate: btn.dataset.watchlistRate || '',
        type: btn.dataset.watchlistType || 'movie'
    });
}
window.toggleDoubanWatchlistBtn = toggleDoubanWatchlistBtn;

async function fetchDoubanData(url) {
    // 添加超时控制
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10秒超时
    
    // 设置请求选项，包括信号和头部
    const fetchOptions = {
        signal: controller.signal,
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
            'Referer': 'https://movie.douban.com/',
            'Accept': 'application/json, text/plain, */*',
        }
    };

    try {
        // 添加鉴权参数到代理URL
        const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
            await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(url)) :
            PROXY_URL + encodeURIComponent(url);
            
        // 尝试直接访问（豆瓣API可能允许部分CORS请求）
        const response = await fetch(proxiedUrl, fetchOptions);
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }
        
        return await response.json();
    } catch (err) {
        console.error("豆瓣 API 请求失败（直接代理）：", err);
        
        // 失败后尝试备用方法：作为备选
        const fallbackUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`;
        
        try {
            const fallbackResponse = await fetch(fallbackUrl);
            
            if (!fallbackResponse.ok) {
                throw new Error(`备用API请求失败! 状态: ${fallbackResponse.status}`);
            }
            
            const data = await fallbackResponse.json();
            
            // 解析原始内容
            if (data && data.contents) {
                return JSON.parse(data.contents);
            } else {
                throw new Error("无法获取有效数据");
            }
        } catch (fallbackErr) {
            console.error("豆瓣 API 备用请求也失败：", fallbackErr);
            throw fallbackErr; // 向上抛出错误，让调用者处理
        }
    }
}

// 抽取渲染豆瓣卡片的逻辑到单独函数（支持 append 追加模式）
async function renderDoubanCards(data, container, append = false) {
    // 创建文档片段以提高性能
    const fragment = document.createDocumentFragment();
    
    // 如果没有数据
    if (!data.subjects || data.subjects.length === 0) {
        const emptyEl = document.createElement("div");
        emptyEl.className = "col-span-full text-center py-8";
        emptyEl.innerHTML = `
            <div class="text-pink-500">❌ 暂无数据，请尝试其他分类或刷新</div>
        `;
        fragment.appendChild(emptyEl);
    } else {
        // 预先为所有卡片生成稳定可缓存的海报地址
        // 豆瓣图片走白名单边缘缓存代理 /tvbox/img?u=...（无变动毫秒时间戳，浏览器+CF 边缘 7 天强缓存秒出）
        const subjectsWithCover = await Promise.all(data.subjects.map(async item => {
            const originalCoverUrl = item.cover || '';
            if (originalCoverUrl.startsWith('/tvbox/img') || originalCoverUrl.startsWith('https://video.520326.xyz/tvbox/img')) {
                return { item, originalCoverUrl, primaryCoverUrl: originalCoverUrl, fallbackCoverUrl: originalCoverUrl };
            }
            const isDoubanImg = /doubanio\.com/i.test(originalCoverUrl);
            if (isDoubanImg) {
                const stableCoverUrl = `/tvbox/img?u=${encodeURIComponent(originalCoverUrl)}`;
                return { item, originalCoverUrl, primaryCoverUrl: stableCoverUrl, fallbackCoverUrl: originalCoverUrl };
            }
            const rawProxyUrl = PROXY_URL + encodeURIComponent(originalCoverUrl);
            const proxiedCoverUrl = window.ProxyAuth?.addAuthToProxyUrl
                ? await window.ProxyAuth.addAuthToProxyUrl(rawProxyUrl)
                : rawProxyUrl;
            return { item, originalCoverUrl, primaryCoverUrl: originalCoverUrl, fallbackCoverUrl: proxiedCoverUrl };
        }));

        // 循环创建每个影视卡片
        subjectsWithCover.forEach(({ item, primaryCoverUrl, fallbackCoverUrl }, index) => {
            const card = document.createElement("div");
            card.className = "bg-[#111] hover:bg-[#222] transition-all duration-300 rounded-lg overflow-hidden flex flex-col transform hover:scale-105 shadow-md hover:shadow-lg";
            
            // 生成卡片内容，确保安全显示（防止XSS）
            const safeTitle = (item.title || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
            const jsSafeTitle = (item.title || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            
            const safeRate = (item.rate || "暂无")
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            const safeRank = (item.rankBadge || '')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            const safeCoverAttr = (primaryCoverUrl || '').replace(/"/g, '&quot;');
            const inWatchlist = window.Watchlist && typeof window.Watchlist.has === 'function' && window.Watchlist.has(item.title);
            const wishBtnClass = inWatchlist
                ? 'bg-pink-600/90 text-white border-pink-400/60'
                : 'bg-black/65 text-gray-200 border-white/15 hover:bg-pink-600/80 hover:text-white';
            
            const loadingAttr = index < 8 ? 'eager' : 'lazy';
            const priorityAttr = index < 4 ? 'fetchpriority="high"' : '';
            
            // 为不同设备优化卡片布局
            card.innerHTML = `
                <div class="relative w-full aspect-[2/3] overflow-hidden cursor-pointer" onclick="fillAndSearchWithDouban('${jsSafeTitle}')">
                    <img src="${primaryCoverUrl}" alt="${safeTitle}" 
                        class="w-full h-full object-cover transition-transform duration-500 hover:scale-110"
                        onerror="this.onerror=null; this.src='${fallbackCoverUrl}';"
                        loading="${loadingAttr}" decoding="async" ${priorityAttr} referrerpolicy="no-referrer">
                    <div class="absolute inset-0 bg-gradient-to-t from-black to-transparent opacity-60"></div>
                    ${safeRank ? `<div class="absolute top-2 left-2 bg-amber-500/90 text-black text-[10px] font-bold px-1.5 py-0.5 rounded">${safeRank}</div>` : ''}
                    <button type="button"
                        data-watchlist-title="${safeTitle}"
                        data-watchlist-cover="${safeCoverAttr}"
                        data-watchlist-rate="${safeRate === '暂无' ? '' : safeRate}"
                        data-watchlist-type="${doubanMovieTvCurrentSwitch}"
                        aria-pressed="${inWatchlist ? 'true' : 'false'}"
                        title="${inWatchlist ? '已加入想看，点击移出' : '加入想看清单'}"
                        onclick="toggleDoubanWatchlistBtn(this, event)"
                        class="absolute top-2 right-2 w-7 h-7 rounded-full border backdrop-blur-sm flex items-center justify-center transition-all ${wishBtnClass}">
                        <svg class="w-3.5 h-3.5" fill="${inWatchlist ? 'currentColor' : 'none'}" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path>
                        </svg>
                    </button>
                    <div class="absolute bottom-2 left-2 bg-black/70 text-white text-xs px-2 py-1 rounded-sm">
                        <span class="text-yellow-400">★</span> ${safeRate}
                    </div>
                    <div class="absolute bottom-2 right-2 bg-black/70 text-white text-xs px-2 py-1 rounded-sm hover:bg-[#333] transition-colors">
                        <a href="${item.url}" target="_blank" rel="noopener noreferrer" title="在豆瓣查看" onclick="event.stopPropagation();">
                            🔗
                        </a>
                    </div>
                </div>
                <div class="p-2 text-center bg-[#111]">
                    <button onclick="fillAndSearchWithDouban('${jsSafeTitle}')" 
                            class="text-sm font-medium text-white truncate w-full hover:text-pink-400 transition"
                            title="${safeTitle}">
                        ${safeTitle}
                    </button>
                </div>
            `;
            
            fragment.appendChild(card);
        });
    }
    
    // 清空（非追加模式）并添加所有新元素
    if (!append) {
        container.innerHTML = "";
    }
    container.appendChild(fragment);
}

// 重置到首页
function resetToHome() {
    resetSearchArea();
    updateDoubanVisibility();
}

// 加载豆瓣首页内容
document.addEventListener('DOMContentLoaded', initDouban);

// 显示标签管理模态框
function showTagManageModal() {
    // 确保模态框在页面上只有一个实例
    let modal = document.getElementById('tagManageModal');
    if (modal) {
        document.body.removeChild(modal);
    }
    
    // 创建模态框元素
    modal = document.createElement('div');
    modal.id = 'tagManageModal';
    modal.className = 'fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-40';
    
    // 当前使用的标签类型和默认标签
    const isMovie = doubanMovieTvCurrentSwitch === 'movie';
    const currentTags = isMovie ? movieTags : tvTags;
    const defaultTags = isMovie ? defaultMovieTags : defaultTvTags;
    
    // 模态框内容
    modal.innerHTML = `
        <div class="bg-[#191919] rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto relative">
            <button id="closeTagModal" class="absolute top-4 right-4 text-gray-400 hover:text-white text-xl">&times;</button>
            
            <h3 class="text-xl font-bold text-white mb-4">标签管理 (${isMovie ? '电影' : '电视剧'})</h3>
            
            <div class="mb-4">
                <div class="flex justify-between items-center mb-2">
                    <h4 class="text-lg font-medium text-gray-300">标签列表</h4>
                    <button id="resetTagsBtn" class="text-xs px-2 py-1 bg-gray-700 hover:bg-gray-600 text-white rounded">
                        恢复默认标签
                    </button>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4" id="tagsGrid">
                    ${currentTags.length ? currentTags.map(tag => {
                        // "热门"标签不能删除
                        const canDelete = tag !== '热门';
                        return `
                            <div class="bg-[#1a1a1a] text-gray-300 py-1.5 px-3 rounded text-sm font-medium flex justify-between items-center group">
                                <span>${tag}</span>
                                ${canDelete ? 
                                    `<button class="delete-tag-btn text-gray-500 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity" 
                                        data-tag="${tag}">✕</button>` : 
                                    `<span class="text-gray-500 text-xs italic opacity-0 group-hover:opacity-100">必需</span>`
                                }
                            </div>
                        `;
                    }).join('') : 
                    `<div class="col-span-full text-center py-4 text-gray-500">无标签，请添加或恢复默认</div>`}
                </div>
            </div>
            
            <div class="border-t border-gray-700 pt-4">
                <h4 class="text-lg font-medium text-gray-300 mb-3">添加新标签</h4>
                <form id="addTagForm" class="flex items-center">
                    <input type="text" id="newTagInput" placeholder="输入标签名称..." 
                           class="flex-1 bg-[#222] text-white border border-gray-700 rounded px-3 py-2 focus:outline-none focus:border-pink-500">
                    <button type="submit" class="ml-2 bg-pink-600 hover:bg-pink-700 text-white px-4 py-2 rounded">添加</button>
                </form>
                <p class="text-xs text-gray-500 mt-2">提示：标签名称不能为空，不能重复，不能包含特殊字符</p>
            </div>
        </div>
    `;
    
    // 添加模态框到页面
    document.body.appendChild(modal);
    
    // 焦点放在输入框上
    setTimeout(() => {
        document.getElementById('newTagInput').focus();
    }, 100);
    
    // 添加事件监听器 - 关闭按钮
    document.getElementById('closeTagModal').addEventListener('click', function() {
        document.body.removeChild(modal);
    });
    
    // 添加事件监听器 - 点击模态框外部关闭
    modal.addEventListener('click', function(e) {
        if (e.target === modal) {
            document.body.removeChild(modal);
        }
    });
    
    // 添加事件监听器 - 恢复默认标签按钮
    document.getElementById('resetTagsBtn').addEventListener('click', function() {
        resetTagsToDefault();
        showTagManageModal(); // 重新加载模态框
    });
    
    // 添加事件监听器 - 删除标签按钮
    const deleteButtons = document.querySelectorAll('.delete-tag-btn');
    deleteButtons.forEach(btn => {
        btn.addEventListener('click', function() {
            const tagToDelete = this.getAttribute('data-tag');
            deleteTag(tagToDelete);
            showTagManageModal(); // 重新加载模态框
        });
    });
    
    // 添加事件监听器 - 表单提交
    document.getElementById('addTagForm').addEventListener('submit', function(e) {
        e.preventDefault();
        const input = document.getElementById('newTagInput');
        const newTag = input.value.trim();
        
        if (newTag) {
            addTag(newTag);
            input.value = '';
            showTagManageModal(); // 重新加载模态框
        }
    });
}

// 添加标签
function addTag(tag) {
    // 安全处理标签名，防止XSS
    const safeTag = tag
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    
    // 确定当前使用的是电影还是电视剧标签
    const isMovie = doubanMovieTvCurrentSwitch === 'movie';
    const currentTags = isMovie ? movieTags : tvTags;
    
    // 检查是否已存在（忽略大小写）
    const exists = currentTags.some(
        existingTag => existingTag.toLowerCase() === safeTag.toLowerCase()
    );
    
    if (exists) {
        showToast('标签已存在', 'warning');
        return;
    }
    
    // 添加到对应的标签数组
    if (isMovie) {
        movieTags.push(safeTag);
    } else {
        tvTags.push(safeTag);
    }
    
    // 保存到本地存储
    saveUserTags();
    
    // 重新渲染标签
    renderDoubanTags();
    
    showToast('标签添加成功', 'success');
}

// 删除标签
function deleteTag(tag) {
    // 热门标签不能删除
    if (tag === '热门') {
        showToast('热门标签不能删除', 'warning');
        return;
    }
    
    // 确定当前使用的是电影还是电视剧标签
    const isMovie = doubanMovieTvCurrentSwitch === 'movie';
    const currentTags = isMovie ? movieTags : tvTags;
    
    // 寻找标签索引
    const index = currentTags.indexOf(tag);
    
    // 如果找到标签，则删除
    if (index !== -1) {
        currentTags.splice(index, 1);
        
        // 保存到本地存储
        saveUserTags();
        
        // 如果当前选中的是被删除的标签，则重置为"热门"
        if (doubanCurrentTag === tag) {
            doubanCurrentTag = '热门';
            doubanPageStart = 0;
            renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
        }
        
        // 重新渲染标签
        renderDoubanTags();
        
        showToast('标签删除成功', 'success');
    }
}

// 重置为默认标签
function resetTagsToDefault() {
    // 确定当前使用的是电影还是电视剧
    const isMovie = doubanMovieTvCurrentSwitch === 'movie';
    
    // 重置为默认标签
    if (isMovie) {
        movieTags = [...defaultMovieTags];
    } else {
        tvTags = [...defaultTvTags];
    }
    
    // 设置当前标签为热门
    doubanCurrentTag = '热门';
    doubanPageStart = 0;
    
    // 保存到本地存储
    saveUserTags();
    
    // 重新渲染标签和内容
    renderDoubanTags();
    renderRecommend(doubanCurrentTag, doubanPageSize, doubanPageStart);
    
    showToast('已恢复默认标签', 'success');
}
