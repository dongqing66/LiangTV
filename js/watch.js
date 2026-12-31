// 兼容旧书签或历史记录里的 watch.html 链接：0 秒立刻透传参数跳转到 player.html
(function () {
    const currentParams = new URLSearchParams(window.location.search);
    const playerUrlObj = new URL('player.html', window.location.origin);

    currentParams.forEach((value, key) => {
        playerUrlObj.searchParams.set(key, value);
    });

    const referrer = document.referrer;
    const backUrl = currentParams.get('back');
    let returnUrl = '/';
    if (backUrl) {
        returnUrl = decodeURIComponent(backUrl);
    } else if (referrer && referrer.trim() !== '') {
        returnUrl = referrer;
    }

    if (!playerUrlObj.searchParams.has('returnUrl')) {
        playerUrlObj.searchParams.set('returnUrl', encodeURIComponent(returnUrl));
    }

    try {
        localStorage.setItem('lastPageUrl', returnUrl);
        if (returnUrl.includes('/s=') || returnUrl.includes('?s=')) {
            localStorage.setItem('cameFromSearch', 'true');
            localStorage.setItem('searchPageUrl', returnUrl);
        }
    } catch (e) {}

    window.location.replace(playerUrlObj.toString());
})();