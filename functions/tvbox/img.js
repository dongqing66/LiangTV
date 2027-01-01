// functions/tvbox/img.js
// 仅供影视仓加载豆瓣海报的只读白名单代理（严格限定 *.doubanio.com，防止被滥用）

const ALLOWED_HOST_PATTERN = /(^|\.)doubanio\.com$/i;
const DEFAULT_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function onRequest(context) {
    const { request } = context;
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

    try {
        const upstream = await fetch(targetUrl.toString(), {
            headers: {
                'User-Agent': DEFAULT_UA,
                'Referer': 'https://movie.douban.com/',
                'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            },
            redirect: 'follow'
        });

        if (!upstream.ok) {
            return new Response(`Upstream error: ${upstream.status}`, { status: upstream.status });
        }

        const contentType = upstream.headers.get('Content-Type') || 'image/jpeg';
        const body = await upstream.arrayBuffer();

        return new Response(body, {
            status: 200,
            headers: {
                'Content-Type': contentType,
                'Cache-Control': 'public, max-age=86400',
                'Access-Control-Allow-Origin': '*'
            }
        });
    } catch (err) {
        return new Response(`Image proxy error: ${err.message}`, { status: 502 });
    }
}
