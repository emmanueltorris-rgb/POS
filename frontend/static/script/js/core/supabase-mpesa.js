/* Cloudstack Supabase M-Pesa browser client. Secrets never leave Edge Functions. */
(function (window) {
    'use strict';

    var cached = null;

    function configured() {
        if (cached) return Promise.resolve(cached);
        var inline = window.CLOUDSTACK_SUPABASE_CONFIG;
        if (inline && inline.url && inline.anonKey) {
            cached = inline;
            return Promise.resolve(cached);
        }
        var candidates = ['./supabase-config.json', '/public/supabase-config.json', 'static/supabase-config.json'];
        return (async function () {
            for (var i = 0; i < candidates.length; i++) {
                try {
                    var response = await fetch(candidates[i], { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
                    if (!response.ok) continue;
                    var settings = await response.json();
                    var url = String(settings.url || settings.SUPABASE_URL || '').trim();
                    var anonKey = String(settings.anonKey || settings.anon_key || settings.SUPABASE_ANON_KEY || '').trim();
                    if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
                    if (url && anonKey) return { url: url.replace(/\/$/, ''), anonKey: anonKey };
                } catch (error) {
                    console.error('[Cloudstack][Supabase] M-Pesa config candidate failed:', candidates[i], error);
                }
            }
            console.error('[Cloudstack][Supabase] Could not load supabase-config.json for M-Pesa.');
            return {};
        })().then(function (config) {
            cached = config || {};
            return cached;
        });
    }

    function branchId() {
        return String(localStorage.getItem('branch_id') || localStorage.getItem('branch_id_set') || 'default');
    }

    function accessToken() {
        if (window.CloudstackSupabaseAuth && window.CloudstackSupabaseAuth.getAccessToken) {
            return window.CloudstackSupabaseAuth.getAccessToken();
        }
        return Promise.resolve(null);
    }

    function edgeRequest(name, method, payload) {
        return Promise.all([configured(), accessToken()]).then(function (parts) {
            var config = parts[0];
            var token = parts[1];
            if (!config.url || !config.anonKey) {
                throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in supabase-config.json.');
            }
            if (!token) throw new Error('Please log in before using M-Pesa.');
            return fetch(config.url + '/functions/v1/' + name, {
                method: method,
                headers: {
                    'Content-Type': 'application/json',
                    'apikey': config.anonKey,
                    'Authorization': 'Bearer ' + token,
                    'x-cloudstack-branch-id': branchId()
                },
                body: method === 'GET' ? undefined : JSON.stringify(payload || {})
            }).then(function (response) {
                return response.json().catch(function () { return {}; }).then(function (data) {
                    if (!response.ok) throw new Error(data.error || data.message || 'Supabase M-Pesa request failed.');
                    return data;
                });
            });
        });
    }

    function transaction(checkoutRequestId) {
        return configured().then(function (config) {
            if (!config.url || !config.anonKey) throw new Error('Supabase is not configured.');
            var url = config.url + '/rest/v1/mpesa_transactions?checkout_request_id=eq.' + encodeURIComponent(checkoutRequestId) + '&select=*';
            return accessToken().then(function (token) {
                return fetch(url, {
                    headers: { 'apikey': config.anonKey, 'Authorization': 'Bearer ' + (token || config.anonKey) }
                }).then(function (response) {
                    return response.json().then(function (rows) {
                        if (!response.ok) throw new Error(rows.message || 'Could not read M-Pesa transaction status.');
                        return rows[0] || null;
                    });
                });
            });
        });
    }

    window.CloudstackSupabaseMpesa = {
        settingsGet: function () { return edgeRequest('mpesa-settings', 'GET', null); },
        settingsSave: function (payload) { return edgeRequest('mpesa-settings', 'POST', payload); },
        settingsTest: function (payload) { payload = payload || {}; payload.test = true; return edgeRequest('mpesa-settings', 'POST', payload); },
        stkPush: function (payload) { payload = payload || {}; payload.branchId = branchId(); return edgeRequest('mpesa-stk-push', 'POST', payload); },
        transaction: transaction,
        poll: function (checkoutRequestId, callback, interval, attempts) {
            interval = interval || 4000;
            attempts = attempts || 120;
            var count = 0;
            function next() {
                if (count++ >= attempts) { callback(null, 'timeout'); return; }
                transaction(checkoutRequestId).then(function (row) {
                    if (!row) { callback(null, 'pending'); setTimeout(next, interval); return; }
                    callback(row, row.status);
                    if (row.status === 'pending') setTimeout(next, interval);
                }).catch(function (error) {
                    callback(null, 'error', error);
                    setTimeout(next, interval);
                });
            }
            next();
        }
    };
})(window);
