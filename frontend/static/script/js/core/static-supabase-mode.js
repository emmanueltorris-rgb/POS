/* Detect Cloudflare's static Supabase-hosted POS without affecting desktop/API installs. */
(function (window) {
    'use strict';

    function isActive() {
        if (window.CLOUDSTACK_STATIC_SUPABASE === true) return true;
        if (window.electronAPI) return false;
        var hostname = String(window.location && window.location.hostname || '').toLowerCase();
        return /(?:^|\.)(?:workers\.dev|pages\.dev)$/.test(hostname);
    }

    window.CloudstackStaticSupabaseMode = { isActive: isActive };
})(window);
