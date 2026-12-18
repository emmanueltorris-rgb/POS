/* Shared data access for the static Supabase-hosted POS. */
(function (window) {
    'use strict';

    function isStaticMode() {
        if (window.CloudstackStaticSupabaseMode) return window.CloudstackStaticSupabaseMode.isActive();
        return !window.electronAPI && /(?:^|\.)(?:workers\.dev|pages\.dev)$/i.test(window.location.hostname || '');
    }

    function client() {
        var auth = window.CloudstackSupabaseAuth;
        if (!auth || typeof auth.client !== 'function') return Promise.reject(new Error('Supabase is unavailable.'));
        return auth.client();
    }

    function normalizeItem(row) {
        if (!row || typeof row !== 'object') return null;
        var id = row.id == null ? row._id : row.id;
        if (id == null) return null;
        return Object.assign({}, row, {
            id: id,
            _id: String(id),
            name: row.name == null ? '' : String(row.name),
            item_type: row.item_type == null ? (row.item_kind || '') : row.item_type,
            selling_price: row.selling_price == null ? 0 : row.selling_price,
            track_inventory: row.track_inventory == null ? row.track_stock === true : row.track_inventory === true,
            available_quantity: row.available_quantity == null
                ? (row.opening_stock == null ? 0 : row.opening_stock)
                : row.available_quantity,
            itemid: row.itemid == null ? (row.sku_id == null ? '' : row.sku_id) : row.itemid,
            tax_id: row.tax_id == null ? (row.tax_rate_id == null ? '' : row.tax_rate_id) : row.tax_id,
            category_name: row.category_name == null ? '' : row.category_name,
            supplier_name: row.supplier_name == null ? '' : row.supplier_name,
            unit: row.unit == null ? 'qty' : row.unit,
            image: row.image == null ? '' : row.image
        });
    }

    function writeItem(values) {
        values = values || {};
        var allowed = {
            name: 'name',
            selling_price: 'selling_price',
            item_type: 'item_type',
            item_kind: 'item_type',
            track_stock: 'track_stock',
            track_inventory: 'track_stock',
            inventory: 'track_stock',
            opening_stock: 'opening_stock',
            available_quantity: 'opening_stock',
            tax_rate_id: 'tax_rate_id',
            tax_id: 'tax_rate_id'
        };
        var result = {};
        Object.keys(values).forEach(function (key) {
            if (!Object.prototype.hasOwnProperty.call(allowed, key)) {
                if (values[key] !== undefined) throw new Error('The current Supabase items schema does not support editing "' + key + '".');
                return;
            }
            if (values[key] !== undefined) result[allowed[key]] = values[key];
        });
        if (Object.prototype.hasOwnProperty.call(result, 'name')) {
            result.name = String(result.name == null ? '' : result.name).trim();
            if (!result.name) throw new Error('An item name is required.');
        }
        if (Object.prototype.hasOwnProperty.call(result, 'track_stock')) result.track_stock = result.track_stock === true;
        if (Object.prototype.hasOwnProperty.call(result, 'tax_rate_id') && !result.tax_rate_id) result.tax_rate_id = null;
        return result;
    }

    function getItem(id) {
        if (id == null || String(id).trim() === '') return Promise.reject(new Error('An item ID is required.'));
        return client().then(function (supabase) {
            return supabase.from('items').select('*').eq('id', id).maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var item = normalizeItem(result.data);
            if (!item) throw new Error('Item not found.');
            return item;
        });
    }

    function listItems(options) {
        options = options || {};
        var page = Math.max(1, Number(options.page) || 1);
        var pageSize = Math.min(500, Math.max(1, Number(options.pageSize) || 25));
        var filters = options.filters || {};
        return client().then(function (supabase) {
            var query = supabase.from('items')
                .select('id,name,item_type,selling_price,track_stock,opening_stock,tax_rate_id', { count: 'exact' });
            if (filters.pickedId) query = query.eq('id', filters.pickedId);
            var search = String(filters.search || '').trim();
            if (!filters.pickedId && search && (!filters.field || filters.field === 'all' || filters.field === 'name')) {
                if (filters.exact || filters._picked) query = query.ilike('name', search);
                else search.split(/\s+/).filter(Boolean).forEach(function (token) {
                    query = query.ilike('name', '%' + token.replace(/[\\%_]/g, '\\$&') + '%');
                });
            }
            var extra = filters.extra || {};
            [['selling_price', 'selling_price'], ['available_quantity', 'opening_stock']].forEach(function (pair) {
                var range = extra[pair[0]];
                if (!range) return;
                if (range.$gte != null) query = query.gte(pair[1], range.$gte);
                if (range.$lte != null) query = query.lte(pair[1], range.$lte);
            });
            if (extra.stockLevel === 'out') query = query.eq('track_stock', true).lte('opening_stock', 0);
            else if (extra.stockLevel === 'in') query = query.eq('track_stock', true).gt('opening_stock', 0);
            var sort = options.sort;
            var order = sort === 'price_desc' ? ['selling_price', false]
                : sort === 'price_asc' ? ['selling_price', true]
                : sort === 'stock_desc' ? ['opening_stock', false]
                : sort === 'stock_asc' ? ['opening_stock', true]
                : ['name', true];
            return query.order(order[0], { ascending: order[1] })
                .range((page - 1) * pageSize, page * pageSize - 1);
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = (result.data || []).map(normalizeItem).filter(Boolean);
            return { list: rows, total: result.count == null ? rows.length : result.count };
        });
    }

    function createItem(values) {
        var payload = writeItem(values);
        return client().then(function (supabase) {
            return supabase.from('items').insert(payload).select('*').single();
        }).then(function (result) {
            if (result.error) throw result.error;
            var item = normalizeItem(result.data);
            if (!item) throw new Error('Supabase did not return the saved item.');
            return item;
        });
    }

    function updateItem(id, values) {
        var payload = writeItem(values);
        if (!Object.keys(payload).length) return getItem(id);
        return client().then(function (supabase) {
            return supabase.from('items').update(payload).eq('id', id).select('*').maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var item = normalizeItem(result.data);
            if (!item) throw new Error('Item not found.');
            return item;
        });
    }

    function deleteItems(ids) {
        ids = Array.isArray(ids) ? ids.filter(function (id) { return id != null && String(id) !== ''; }) : [];
        if (!ids.length) return Promise.reject(new Error('Select at least one item to delete.'));
        return client().then(function (supabase) {
            return supabase.from('items').delete().in('id', ids).select('id');
        }).then(function (result) {
            if (result.error) throw result.error;
            return result.data || [];
        });
    }

    function requestError(message) {
        return {
            status: 501,
            responseJSON: { type: 'error', message: message },
            responseText: JSON.stringify({ type: 'error', message: message }),
            getResponseHeader: function () { return null; }
        };
    }

    function parseData(value) {
        if (typeof value !== 'string') return value || {};
        try { return JSON.parse(value); } catch (_) { return {}; }
    }

    function respond(promise, callback, failure, map) {
        promise.then(function (data) {
            if (typeof callback === 'function') callback(map(data));
        }).catch(function (error) {
            var xhr = requestError(error && error.message ? error.message : 'Supabase request failed.');
            if (typeof failure === 'function') failure(xhr);
            else if (window.PosnicPro && typeof window.PosnicPro.alert === 'function') {
                window.PosnicPro.alert('error', xhr.responseJSON.message);
            }
        });
    }

    function staticRequest(params, callback, failure) {
        var method = String(params.method || 'GET').toUpperCase();
        var path = String(params.url || '').replace(/^\/+/, '').split('?')[0].replace(/\/+$/, '');
        var parts = path.split('/');
        var data = parseData(params.data);

        if (path === 'sales/pendingOnlineOrders' && method === 'GET') {
            if (typeof callback === 'function') callback({ type: 'success', data: [], calls: [] });
            return true;
        }

        if (path === 'store/status' && method === 'GET') {
            if (typeof callback === 'function') callback({ type: 'success', data: { status: 'online' } });
            return true;
        }

        if (path === 'items' && method === 'GET') {
            var filters = {};
            try {
                filters = window.PosnicPro.listFilter.state('items');
            } catch (_) {}
            respond(listItems({
                page: data.page,
                pageSize: data.limit,
                filters: filters,
                sort: window.PosnicPro.listSort && window.PosnicPro.listSort.value('items')
            }), callback, failure, function (result) { return { type: 'success', data: result }; });
            return true;
        }

        if (parts[0] === 'items' && parts.length === 2 && method === 'GET'
            && !/^(?:aiAvailability|aiSpend|gstReadiness|catalogue-sharing|stockPreference|icon-suggestion|pricePreview|getJSON)/.test(parts[1])) {
            respond(getItem(decodeURIComponent(parts[1])), callback, failure, function (item) {
                return { type: 'success', data: item };
            });
            return true;
        }

        if (path === 'items' && method === 'POST') {
            respond(createItem(data), callback, failure, function (item) {
                return { type: 'success', data: item, message: 'Item saved.' };
            });
            return true;
        }

        if (parts[0] === 'items' && parts.length === 3 && parts[2] === 'details' && method === 'PUT') {
            respond(updateItem(decodeURIComponent(parts[1]), data), callback, failure, function (item) {
                return { type: 'success', data: item, message: 'Item saved.' };
            });
            return true;
        }

        if (path === 'items' && method === 'DELETE') {
            respond(deleteItems(data.data), callback, failure, function (rows) {
                return { type: 'success', data: rows, message: 'Item deleted.' };
            });
            return true;
        }

        var message = 'This feature is not connected to Supabase yet (' + method + ' ' + path + '). No legacy server request was sent.';
        if (typeof failure === 'function') failure(requestError(message));
        else if (window.PosnicPro && typeof window.PosnicPro.alert === 'function') window.PosnicPro.alert('error', message);
        return true;
    }

    var api = {
        getItem: getItem,
        listItems: listItems,
        createItem: createItem,
        updateItem: updateItem,
        deleteItems: deleteItems,
        normalizeItem: normalizeItem,
        _staticRequest: staticRequest
    };
    window.CloudstackSupabaseApi = api;

    if (window.PosnicPro && typeof window.PosnicPro.request === 'function') {
        var legacyRequest = window.PosnicPro.request;
        window.PosnicPro.request = function (params, callback, failure) {
            if (isStaticMode()) return staticRequest(params || {}, callback, failure);
            return legacyRequest.apply(this, arguments);
        };
    }

    if (typeof module === 'object' && module.exports) module.exports = { normalizeItem: normalizeItem, writeItem: writeItem };
})(typeof window === 'undefined' ? globalThis : window);
