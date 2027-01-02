// functions/tvbox/img.js
// 仅供影视仓与网页端加载豆瓣海报的只读白名单代理（严格限定 *.doubanio.com，带 Cloudflare 边缘缓存）

const ALLOWED_HOST_PATTERN = /(^|\.)doubanio\.com$/i;
const DEFAULT_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IMAGE_CACHE_TTL = 604800; // 7 天（豆瓣海报带唯一文件名）

function getEdgeCache() {
    return (typeof caches !== 'undefined' && caches && caches.default) ? caches.default : null;
}

export async function onRequest(context) {
    const { request, waitUntil } = context;
    const reqUrl = new URL(request.url);
    const targetParam = reqUrl.searchParams.get('u') || '';

    if (!targetParam) {
        return new Response('Missing u parameter', { status: 400 });
    }

    let targetUrl;
    try {
        targetUrl = new URL(targetParam);
    } catch {
        return new Response('Invalid URL', { status: 400 });
    }

    if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
        return new Response('Unsupported protocol', { status: 403 });
    }

    if (!ALLOWED_HOST_PATTERN.test(targetUrl.hostname)) {
        return new Response('Host not allowed', { status: 403 });
    }

    const edgeCache = getEdgeCache();
    const cacheKey = new Request(`${reqUrl.origin}/tvbox/img?u=${encodeURIComponent(targetUrl.toString())}`, {
        method: 'GET'
    });

    if (edgeCache && request.method === 'GET') {
        try {
            const cached = await edgeCache.match(cacheKey);
            if (cached) {
                const hitHeaders = new Headers(cached.headers);
                hitHeaders.set('X-Edge-Cache', 'HIT');
                return new Response(cached.body, { status: cached.status, headers: hitHeaders });
            }
        } catch {
            // 边缘缓存读取异常时降级回源
        }
    }

    try {
        const upstream = await fetch(targetUrl.toString(), {
            headers: {
                'User-Agent': DEFAULT_UA,
                'Referer': 'https://movie.douban.com/',
                'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            },
            redirect: 'follow',
            cf: {
                cacheEverything: true,
                cacheTtl: IMAGE_CACHE_TTL
            }
        });

        if (!upstream.ok) {
            return new Response(`Upstream error: ${upstream.status}`, { status: upstream.status });
        }

        const contentType = upstream.headers.get('Content-Type') || 'image/jpeg';
        const body = await upstream.arrayBuffer();

        const response = new Response(body, {
            status: 200,
            headers: {
                'Content-Type': contentType,
                'Cache-Control': `public, max-age=${IMAGE_CACHE_TTL}, s-maxage=${IMAGE_CACHE_TTL}, immutable`,
                'Access-Control-Allow-Origin': '*',
                'X-Edge-Cache': 'MISS'
            }
        });

        if (edgeCache && request.method === 'GET') {
            const putTask = edgeCache.put(cacheKey, response.clone()).catch(() => {});
            if (typeof waitUntil === 'function') {
                waitUntil(putTask);
            }
        }

        return response;
    } catch (err) {
        return new Response(`Image proxy error: ${err.message}`, { status: 502 });
    }
}
