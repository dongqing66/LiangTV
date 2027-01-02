// 清理早期注册的空壳 Service Worker，避免无意义的 SW 启动开销
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.getRegistrations()
            .then(registrations => {
                registrations.forEach(reg => reg.unregister());
            })
            .catch(() => {});
    });
}
