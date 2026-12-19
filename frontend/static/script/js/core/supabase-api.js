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
        var name = row.name == null ? (row.item_name == null ? '' : row.item_name) : row.name;
        var sellingPrice = row.selling_price == null ? 0 : row.selling_price;
        var item = Object.assign({}, row, {
            id: id,
            _id: String(id),
            name: String(name),
            item_type: row.item_type == null ? (row.item_kind || '') : row.item_type,
            price: sellingPrice,
            selling_price: sellingPrice,
            unit_price: sellingPrice,
            rate: sellingPrice,
            tax_rate: 0,
            tax_percentage: 0,
            tax: 0,
            track_inventory: row.track_inventory == null ? row.track_stock === true : row.track_inventory === true,
            available_quantity: row.available_quantity == null
                ? (row.opening_stock == null ? 0 : row.opening_stock)
                : row.available_quantity,
            itemid: row.itemid == null ? (row.sku_id == null ? (row.sku == null ? '' : row.sku) : row.sku_id) : row.itemid,
            tax_id: row.tax_id == null ? (row.tax_rate_id == null ? '' : row.tax_rate_id) : row.tax_id,
            category_id: row.category_id == null ? '' : String(row.category_id),
            category_name: row.category_name == null ? '' : row.category_name,
            supplier_name: row.supplier_name == null ? '' : row.supplier_name,
            unit: row.unit == null ? 'qty' : row.unit,
            image: row.image == null ? '' : row.image
        });
        item.item_id = String(id);
        item.product_id = String(id);
        item.item_name = item.name;
        item.negative_stock = row.negative_stock === true || row.negative_stock === 'true';
        item.available_for_sale = row.available_for_sale !== false;
        item.barcode_id = row.barcode_id == null ? '' : String(row.barcode_id);
        item.items_expiry_date = row.items_expiry_date == null ? null : row.items_expiry_date;
        item.tax_name = row.tax_name == null ? '' : row.tax_name;
        item.tax_fields = Array.isArray(row.tax_fields) ? row.tax_fields : [];
        return item;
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
            tax_id: 'tax_rate_id',
            category_id: 'category_id'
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
        if (typeof value !== 'string') return value && typeof value === 'object' ? value : {};
        try { return JSON.parse(value); } catch (_) {
            return parseQuery(value);
        }
    }

    function parseQuery(value) {
        var result = {};
        String(value || '').replace(/^\?/, '').split('&').forEach(function (pair) {
            if (!pair) return;
            var split = pair.indexOf('=');
            var key = split < 0 ? pair : pair.slice(0, split);
            var entry = split < 0 ? '' : pair.slice(split + 1);
            key = decodeURIComponent(key.replace(/\+/g, ' '));
            result[key] = decodeURIComponent(entry.replace(/\+/g, ' '));
        });
        return result;
    }

    function requestData(params) {
        var query = String(params.url || '').split('?')[1] || '';
        return Object.assign(parseQuery(query), parseData(params.data));
    }

    function escapedSearch(value) {
        return String(value || '').replace(/[\\%_]/g, '\\$&');
    }

    function currentBranchId() {
        return window.PosnicPro && window.PosnicPro.local
            ? String(window.PosnicPro.local.get('branch_id_set') || '')
            : '';
    }

    function saleItems(options) {
        options = options || {};
        var limit = Math.min(100, Math.max(1, Number(options.limit) || 20));
        var offset = Math.max(0, Number(options.offset) || 0);
        var search = String(options.query || '').trim();
        var barcodeSearch = options.type === 'barcode';
        return client().then(function (supabase) {
            var query = supabase.from('items').select('*', { count: 'exact' });
            if (search && !barcodeSearch) query = query.ilike('name', '%' + escapedSearch(search) + '%');
            if (options.categoryId) query = query.eq('category_id', options.categoryId);
            query = query.order('name', { ascending: true });
            if (barcodeSearch) return query.limit(2000);
            if (options.paginate) return query.range(offset, offset + limit - 1);
            return query.limit(Math.min(2000, Math.max(limit, Number(options.maxRows) || limit)));
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = (result.data || []).map(normalizeItem).filter(Boolean);
            if (barcodeSearch && search) {
                var normalized = search.toLowerCase();
                rows = rows.filter(function (row) {
                    var values = [row.barcode_id, row.barcode, row.itemid, row.sku, row.plu_code];
                    return values.some(function (value) { return String(value || '').toLowerCase() === normalized; });
                });
            }
            return { rows: rows, total: result.count == null ? rows.length : result.count };
        });
    }

    function listCategories() {
        return client().then(function (supabase) {
            return supabase.from('categories').select('*');
        }).then(function (result) {
            if (result.error) throw result.error;
            return (result.data || []).map(normalizeCategory).filter(Boolean)
                .sort(function (a, b) { return a.sort_order - b.sort_order || a.category_name.localeCompare(b.category_name); });
        });
    }

    function searchCategories(query) {
        query = String(query || '').trim();
        return client().then(function (supabase) {
            var request = supabase.from('categories').select('*').order('sort_order', { ascending: true })
                .order('name', { ascending: true }).limit(200);
            if (query) request = request.ilike('name', '%' + escapedSearch(query) + '%');
            return request;
        }).then(function (result) {
            if (result.error) throw result.error;
            return (result.data || []).map(normalizeCategory).filter(Boolean);
        });
    }

    function normalizeCategory(row) {
        if (!row || typeof row !== 'object') return null;
        var id = row.id == null ? row._id : row.id;
        var name = row.name == null ? (row.category_name || '') : row.name;
        if (id == null || !String(name).trim()) return null;
        var image = row.image == null ? (row.category_img || row.category_image || 'category.svg') : row.image;
        return Object.assign({}, row, {
            id: String(id),
            _id: String(id),
            name: String(name),
            category_name: String(name),
            image: String(image || 'category.svg'),
            category_img: String(image || 'category.svg'),
            sort_order: Number(row.sort_order) || 0,
            discount_amount: Number(row.discount_amount) || 0,
            discount_percentage: Number(row.discount_percentage) || 0,
            description: row.description == null ? '' : String(row.description),
            created_date: row.created_date == null ? (row.created_at || '') : row.created_date,
            updated_date: row.updated_date == null ? (row.updated_at || '') : row.updated_date,
            tile_color: row.tile_color == null ? '' : String(row.tile_color),
            tile_shape: row.tile_shape == null ? '' : String(row.tile_shape),
            items_count: row.items_count == null ? 0 : Number(row.items_count) || 0
        });
    }

    function writeCategory(values, requireName) {
        values = values || {};
        var payload = {};
        var name = values.name == null ? values.category_name : values.name;
        var image = values.image == null
            ? (values.category_image == null ? (values.category_img == null ? values.category_logo : values.category_img) : values.category_image)
            : values.image;
        if (name !== undefined) payload.name = String(name == null ? '' : name).trim();
        if (image !== undefined) payload.image = String(image == null ? '' : image);
        if (values.sort_order !== undefined) payload.sort_order = Number(values.sort_order) || 0;
        if (requireName && !payload.name) throw new Error('A category name is required.');
        if (Object.prototype.hasOwnProperty.call(payload, 'name') && !payload.name) throw new Error('A category name is required.');
        return payload;
    }

    function categoryFilterTerms(value) {
        if (value && typeof value === 'object' && value.$regex != null) {
            var pattern = String(value.$regex);
            var lookaheads = pattern.match(/\(\?=\.\*[^)]*\)/g);
            if (lookaheads && lookaheads.length) {
                return lookaheads.map(function (part) {
                    return part.replace(/^\(\?=\.\*/, '').replace(/\)$/, '').replace(/\\(.)/g, '$1');
                }).filter(Boolean);
            }
            return [pattern.replace(/^\^|\$$/g, '').replace(/\\(.)/g, '$1')].filter(Boolean);
        }
        return value == null ? [] : [String(value)].filter(Boolean);
    }

    function applyEntityFilters(query, filters, columns) {
        filters = typeof filters === 'string' ? parseData(filters) : filters;
        if (!filters || typeof filters !== 'object' || Array.isArray(filters)) return query;
        if (filters._id != null && String(filters._id)) return query.eq('id', filters._id);
        Object.keys(columns).forEach(function (key) {
            if (filters[key] == null || filters[key] === '') return;
            var terms = categoryFilterTerms(filters[key]);
            terms.forEach(function (term) {
                var exact = filters[key] && typeof filters[key] === 'object'
                    && String(filters[key].$regex || '').charAt(0) === '^'
                    && String(filters[key].$regex || '').slice(-1) === '$';
                query = query.ilike(columns[key], exact ? term : '%' + escapedSearch(term) + '%');
            });
        });
        return query;
    }

    function listCategoryRecords(options) {
        options = options || {};
        var page = Math.max(1, Number(options.page) || 1);
        var limit = Math.min(500, Math.max(1, Number(options.limit) || 25));
        return client().then(function (supabase) {
            var query = supabase.from('categories').select('*', { count: 'exact' });
            query = applyEntityFilters(query, options.filters, { name: 'name' });
            return query.order('sort_order', { ascending: true })
                .order('name', { ascending: true })
                .range((page - 1) * limit, page * limit - 1);
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = (result.data || []).map(normalizeCategory).filter(Boolean);
            return { list: rows, total: result.count == null ? rows.length : result.count };
        });
    }

    function getCategory(id) {
        if (id == null || String(id).trim() === '') return Promise.reject(new Error('A category ID is required.'));
        return client().then(function (supabase) {
            return supabase.from('categories').select('*').eq('id', id).maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var category = normalizeCategory(result.data);
            if (!category) throw new Error('Category not found.');
            return category;
        });
    }

    function createCategory(values) {
        var payload = writeCategory(values, true);
        return client().then(function (supabase) {
            return supabase.from('categories').insert(payload).select('*').single();
        }).then(function (result) {
            if (result.error) throw result.error;
            var category = normalizeCategory(result.data);
            if (!category) throw new Error('Supabase did not return the saved category.');
            return category;
        });
    }

    function updateCategory(id, values) {
        if (id == null || String(id).trim() === '') return Promise.reject(new Error('A category ID is required.'));
        var payload = writeCategory(values, false);
        if (!Object.keys(payload).length) return getCategory(id);
        return client().then(function (supabase) {
            return supabase.from('categories').update(payload).eq('id', id).select('*').maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var category = normalizeCategory(result.data);
            if (!category) throw new Error('Category not found.');
            return category;
        });
    }

    function deleteCategories(ids) {
        ids = Array.isArray(ids) ? ids.filter(function (id) { return id != null && String(id) !== ''; }) : [];
        if (!ids.length) return Promise.reject(new Error('Select at least one category to delete.'));
        return client().then(function (supabase) {
            return supabase.from('categories').delete().in('id', ids).select('id');
        }).then(function (result) {
            if (result.error) throw result.error;
            return result.data || [];
        });
    }

    function normalizeCustomer(row) {
        if (!row || typeof row !== 'object') return null;
        var id = row.id == null ? row._id : row.id;
        if (id == null) return null;
        var balance = Number(row.balance) || 0;
        return Object.assign({}, row, {
            id: String(id),
            _id: String(id),
            customer_id: String(id),
            name: String(row.name || ''),
            phone: row.phone == null ? '' : String(row.phone),
            email: row.email == null ? '' : String(row.email),
            address: row.address == null ? '' : String(row.address),
            balance: balance,
            partial_balance: balance > 0,
            state: row.state == null ? '' : String(row.state),
            country: row.country == null ? '' : String(row.country),
            gst_type: row.gst_type == null ? '' : String(row.gst_type),
            gst_number: row.gst_number == null ? '' : String(row.gst_number)
        });
    }

    function writeCustomer(values, requireName) {
        values = values || {};
        var payload = {};
        ['name', 'phone', 'email', 'address'].forEach(function (key) {
            if (values[key] !== undefined) payload[key] = String(values[key] == null ? '' : values[key]).trim();
        });
        if (values.balance !== undefined) {
            var balance = Number(values.balance);
            if (!Number.isFinite(balance)) throw new Error('Customer balance must be a valid number.');
            payload.balance = balance;
        }
        if (requireName && !payload.name) throw new Error('A customer name is required.');
        if (Object.prototype.hasOwnProperty.call(payload, 'name') && !payload.name) throw new Error('A customer name is required.');
        return payload;
    }

    function listCustomers(options) {
        options = options || {};
        var page = Math.max(1, Number(options.page) || 1);
        var limit = Math.min(500, Math.max(1, Number(options.limit) || 25));
        return client().then(function (supabase) {
            var query = supabase.from('customers').select('*', { count: 'exact' });
            query = applyEntityFilters(query, options.filters, {
                name: 'name',
                phone: 'phone',
                email: 'email',
                address: 'address'
            });
            return query.order('name', { ascending: true })
                .range((page - 1) * limit, page * limit - 1);
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = (result.data || []).map(normalizeCustomer).filter(Boolean);
            return { list: rows, total: result.count == null ? rows.length : result.count };
        });
    }

    function getCustomer(id) {
        if (id == null || String(id).trim() === '') return Promise.reject(new Error('A customer ID is required.'));
        return client().then(function (supabase) {
            return supabase.from('customers').select('*').eq('id', id).maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var customer = normalizeCustomer(result.data);
            if (!customer) throw new Error('Customer not found.');
            return customer;
        });
    }

    function createCustomer(values) {
        var payload = writeCustomer(values, true);
        return client().then(function (supabase) {
            return supabase.from('customers').insert(payload).select('*').single();
        }).then(function (result) {
            if (result.error) throw result.error;
            var customer = normalizeCustomer(result.data);
            if (!customer) throw new Error('Supabase did not return the saved customer.');
            return customer;
        });
    }

    function updateCustomer(id, values) {
        if (id == null || String(id).trim() === '') return Promise.reject(new Error('A customer ID is required.'));
        var payload = writeCustomer(values, false);
        if (!Object.keys(payload).length) return getCustomer(id);
        return client().then(function (supabase) {
            return supabase.from('customers').update(payload).eq('id', id).select('*').maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var customer = normalizeCustomer(result.data);
            if (!customer) throw new Error('Customer not found.');
            return customer;
        });
    }

    function deleteCustomers(ids) {
        ids = Array.isArray(ids) ? ids.filter(function (id) { return id != null && String(id) !== ''; }) : [];
        if (!ids.length) return Promise.reject(new Error('Select at least one customer to delete.'));
        return client().then(function (supabase) {
            return supabase.from('customers').delete().in('id', ids).select('id');
        }).then(function (result) {
            if (result.error) throw result.error;
            return result.data || [];
        });
    }

    function searchCustomers(query) {
        query = String(query || '').trim();
        return client().then(function (supabase) {
            var request = supabase.from('customers').select('*').order('name', { ascending: true })
                .limit(20);
            if (query) {
                var pattern = '%' + escapedSearch(query) + '%';
                request = request.or('name.ilike.' + pattern + ',phone.ilike.' + pattern + ',email.ilike.' + pattern);
            }
            return request;
        }).then(function (result) {
            if (result.error) throw result.error;
            return (result.data || []).map(normalizeCustomer).filter(function (row) { return row && row.name; });
        });
    }

    function saleNumberOrZero(value) {
        var number = Number(value);
        return Number.isFinite(number) ? number : 0;
    }

    function applySalesFilters(query, data) {
        var filters = data.filters || {};
        if (typeof filters === 'string') filters = parseData(filters);
        if (!filters || typeof filters !== 'object' || Array.isArray(filters)) filters = {};

        var columns = {
            _id: 'id',
            sales_id: 'sales_id',
            customer_id: 'customer_id',
            customer_name: 'customer_name',
            payment_status: 'payment_status',
            sale_process: 'sale_process',
            table_number: 'table_number'
        };
        Object.keys(columns).forEach(function (key) {
            var value = filters[key];
            if (value == null || typeof value === 'object') {
                if (!value || typeof value !== 'object' || !value.$regex) return;
                var pattern = String(value.$regex).replace(/^\^|\$$/g, '');
                var exact = String(value.$regex).charAt(0) === '^' && String(value.$regex).slice(-1) === '$';
                query = query.ilike(columns[key], exact ? pattern : '%' + pattern + '%');
                return;
            }
            query = query.ilike(columns[key], String(value));
        });

        var dateFilter = filters.date || filters.created_at;
        if (dateFilter && typeof dateFilter === 'object') {
            if (dateFilter.$gte != null) query = query.gte('created_at', dateFilter.$gte);
            if (dateFilter.$lte != null) query = query.lte('created_at', dateFilter.$lte);
        }
        if (data.customerLookup) query = query.eq('customer_id', data.customerLookup);
        if (data.tender) query = query.ilike('payment_mode', '%' + String(data.tender) + '%');
        if (data.table_number) query = query.eq('table_number', data.table_number);
        return query;
    }

    function mapSaleHistoryRow(row, items) {
        var payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
        var saleItems = Array.isArray(items) ? items : (Array.isArray(payload.items) ? payload.items : []);
        var createdAt = row.created_at || row.sale_date || null;
        return Object.assign({}, row, {
            id: String(row.id || row.sales_id || ''),
            _id: String(row.id || row.sales_id || ''),
            sales_id: String(row.sales_id || row.id || ''),
            customer_name: String(row.customer_name || ''),
            sold_by: String(row.sold_by || payload.sold_by || payload.created_by || ''),
            date: row.sale_date || createdAt,
            string_date: row.sale_date || createdAt,
            created_date: createdAt,
            updated_date: row.updated_at || createdAt,
            table_number: String(row.table_number || ''),
            number_of_items: Number(row.number_of_items) || saleItems.length,
            sales_total: saleNumberOrZero(row.sales_total),
            payment_status: String(row.payment_status || 'unpaid'),
            sale_process: String(row.sale_process || 'Add'),
            currencyDigits: Number.isInteger(Number(row.currencyDigits)) ? Number(row.currencyDigits) : 2,
            items: saleItems
        });
    }

    function attachSaleItems(supabase, rows) {
        var ids = rows.map(function (row) { return row.id; }).filter(Boolean);
        if (!ids.length) return Promise.resolve([]);
        return supabase.from('sale_items').select('*').in('sale_id', ids).then(function (result) {
            if (result.error) throw result.error;
            var bySale = Object.create(null);
            (result.data || []).forEach(function (line) {
                var saleId = String(line.sale_id || '');
                if (!bySale[saleId]) bySale[saleId] = [];
                bySale[saleId].push(Object.assign({}, line, {
                    item_id: line.item_id == null ? '' : String(line.item_id),
                    item_name: String(line.item_name || ''),
                    name: String(line.item_name || ''),
                    item_quantity: saleNumberOrZero(line.item_quantity),
                    quantity: saleNumberOrZero(line.item_quantity),
                    item_price: saleNumberOrZero(line.item_price),
                    unit_price: saleNumberOrZero(line.item_price),
                    total_amount: saleNumberOrZero(line.total_amount)
                }));
            });
            return rows.map(function (row) { return mapSaleHistoryRow(row, bySale[String(row.id)] || []); });
        });
    }

    function listSales(data) {
        data = data || {};
        var page = Math.max(1, Number(data.page) || 1);
        var pageSize = Math.min(500, Math.max(1, Number(data.limit) || 25));
        return client().then(function (supabase) {
            var query = supabase.from('sales').select('*', { count: 'exact' });
            var branchId = currentBranchId();
            if (branchId) query = query.eq('branch_id', branchId);
            query = applySalesFilters(query, data);
            query = query.order('created_at', { ascending: false })
                .range((page - 1) * pageSize, page * pageSize - 1);
            return query;
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = result.data || [];
            var total = result.count == null ? rows.length : result.count;
            var includeItems = data.include_items === true || data.include_items === 'true'
                || data.includeItems === true || data.includeItems === 'true';
            var mapped = rows.map(function (row) { return mapSaleHistoryRow(row); });
            var mappedPromise = includeItems
                ? client().then(function (supabase) { return attachSaleItems(supabase, rows); })
                : Promise.resolve(mapped);
            return mappedPromise.then(function (list) {
                var payments = Object.create(null);
                var totalAmount = 0;
                var cancelled = 0;
                list.forEach(function (sale) {
                    totalAmount += sale.sales_total;
                    if (/^(cancel|cancelled|canceled)$/i.test(sale.sale_process)) cancelled++;
                    var method = String(sale.payment_mode || 'Other');
                    payments[method] = (payments[method] || 0) + sale.sales_total;
                });
                var currencySymbol = window.PosnicPro && window.PosnicPro.local
                    ? String(window.PosnicPro.local.get('currencySign') || '') : '';
                return {
                    list: list,
                    total: total,
                    summary: {
                        count: total,
                        cancelled: cancelled,
                        currencies: [{
                            currencyCode: '',
                            currencySymbol: currencySymbol,
                            currencyDigits: 2,
                            total: totalAmount,
                            payments: Object.keys(payments).map(function (method) {
                                return { method: method, amount: payments[method] };
                            })
                        }]
                    }
                };
            });
        });
    }

    function latestSales(data) {
        data = data || {};
        var holdOnly = String(data.type || '') === 'hold';
        return client().then(function (supabase) {
            var query = supabase.from('sales').select('*');
            var branchId = currentBranchId();
            if (branchId) query = query.eq('branch_id', branchId);
            query = holdOnly ? query.eq('sale_process', 'Hold')
                : query.in('sale_process', ['Add', 'Edit', 'Hold']);
            return query.order('created_at', { ascending: false }).limit(holdOnly ? 20 : 6);
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = (result.data || []).map(function (row) {
                var sale = mapSaleHistoryRow(row);
                return {
                    sales_document_id: sale.id,
                    sales_id: sale.sales_id,
                    customer_name: sale.customer_name,
                    sale_process: sale.sale_process,
                    number_of_items: sale.number_of_items,
                    total_amount: sale.sales_total,
                    payment_status: sale.payment_status,
                    parked_at: row.updated_at || row.created_at || null
                };
            });
            return JSON.stringify(rows);
        });
    }

    function localDateParts(value, endOfDay) {
        var text = String(value || '').trim();
        if (!text) return null;
        var match = text.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i);
        var date;
        if (match) {
            var hour = Number(match[4] || 0);
            if (match[7]) {
                if (match[7].toUpperCase() === 'PM' && hour < 12) hour += 12;
                if (match[7].toUpperCase() === 'AM' && hour === 12) hour = 0;
            }
            date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]),
                hour, Number(match[5] || 0), Number(match[6] || 0), 0);
            if (!match[4] && endOfDay) date.setDate(date.getDate() + 1);
        } else {
            date = new Date(text);
            if (!Number.isFinite(date.getTime())) return null;
            if (endOfDay && /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/.test(text)) {
                date.setHours(0, 0, 0, 0);
                date.setDate(date.getDate() + 1);
            }
        }
        return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }

    function reportDateRange(data) {
        data = data || {};
        var start = localDateParts(data.starting_date || data.start_date, false);
        var end = localDateParts(data.ending_date || data.end_date, true);
        return { start: start, end: end };
    }

    function dashboardDateRange(filter) {
        var start = new Date();
        start.setHours(0, 0, 0, 0);
        var end = new Date(start);
        if (filter === 'week') {
            start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
            end = new Date(start);
            end.setDate(end.getDate() + 7);
        } else if (filter === 'month') {
            start.setDate(1);
            end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
        } else if (filter === 'year') {
            start.setMonth(0, 1);
            end = new Date(start.getFullYear() + 1, 0, 1);
        } else {
            end.setDate(end.getDate() + 1);
        }
        return { start: start.toISOString(), end: end.toISOString() };
    }

    function applySalesReportScope(query, data, range) {
        data = data || {};
        range = range || reportDateRange(data);
        var branch = data.branch == null ? currentBranchId() : data.branch;
        var branches = Array.isArray(branch) ? branch.map(String).filter(Boolean)
            : String(branch || '').split(',').map(function (value) { return value.trim(); }).filter(Boolean);
        branches = branches.filter(function (value) { return value !== 'all' && value !== 'all_branches'; });
        if (branches.length === 1) query = query.eq('branch_id', branches[0]);
        else if (branches.length > 1) query = query.in('branch_id', branches);
        if (range.start) query = query.gte('created_at', range.start);
        if (range.end) query = query.lt('created_at', range.end);
        if (data.customerLookup) query = query.eq('customer_id', data.customerLookup);
        if (data.tender) query = query.ilike('payment_mode', '%' + escapedSearch(data.tender) + '%');
        if (data.receipt) query = query.ilike('sales_id', '%' + escapedSearch(data.receipt) + '%');
        return query;
    }

    function fetchAllSales(supabase, data, range) {
        var pageSize = 1000;
        var rows = [];
        function fetchPage(offset) {
            var query = applySalesReportScope(
                supabase.from('sales').select('*').order('created_at', { ascending: true }).order('id', { ascending: true }),
                data,
                range
            ).range(offset, offset + pageSize - 1);
            return query.then(function (result) {
                if (result.error) throw result.error;
                var page = result.data || [];
                rows = rows.concat(page);
                return page.length === pageSize ? fetchPage(offset + pageSize) : rows;
            });
        }
        return fetchPage(0);
    }

    function fetchSaleItems(supabase, sales) {
        var ids = (sales || []).map(function (sale) { return sale.id; }).filter(Boolean);
        if (!ids.length) return Promise.resolve([]);
        var batches = [];
        for (var i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
        return Promise.all(batches.map(function (batch) {
            return supabase.from('sale_items').select('*').in('sale_id', batch).then(function (result) {
                if (result.error) throw result.error;
                return result.data || [];
            });
        })).then(function (results) {
            return [].concat.apply([], results);
        });
    }

    function salesItemGroups(lines) {
        var grouped = Object.create(null);
        (lines || []).forEach(function (line) {
            var key = String(line.sale_id || '');
            if (!grouped[key]) grouped[key] = [];
            var payload = line.payload && typeof line.payload === 'object' ? line.payload : {};
            grouped[key].push(Object.assign({}, payload, line, {
                item_id: line.item_id == null ? '' : String(line.item_id),
                item_name: String(line.item_name || payload.item_name || payload.name || ''),
                name: String(line.item_name || payload.item_name || payload.name || ''),
                item_quantity: saleNumberOrZero(line.item_quantity),
                item_price: saleNumberOrZero(line.item_price),
                item_discount: saleNumberOrZero(line.item_discount),
                item_discount_percentage: saleNumberOrZero(line.item_discount_percentage),
                tax: saleNumberOrZero(line.gst == null ? payload.tax : line.gst),
                total_amount: saleNumberOrZero(line.total_amount)
            }));
        });
        return grouped;
    }

    function completedSales(rows) {
        return (rows || []).filter(function (row) {
            return !/^(?:hold|cancel(?:led|ed)?|void|deleted)$/i.test(String(row.sale_process || '').trim());
        });
    }

    function aggregateTopItems(lines, saleIds, limit) {
        var allowed = Object.create(null);
        (saleIds || []).forEach(function (id) { allowed[String(id)] = true; });
        var grouped = Object.create(null);
        (lines || []).forEach(function (line) {
            if (allowed[String(line.sale_id || '')] !== true) return;
            var key = String(line.item_id || line.item_name || '');
            if (!key) return;
            if (!grouped[key]) grouped[key] = {
                item_name: String(line.item_name || 'Item'),
                total_qty: 0,
                total_amount: 0
            };
            grouped[key].total_qty += saleNumberOrZero(line.item_quantity);
            grouped[key].total_amount += saleNumberOrZero(line.total_amount);
        });
        return Object.keys(grouped).map(function (key) { return grouped[key]; })
            .sort(function (a, b) { return b.total_qty - a.total_qty || b.total_amount - a.total_amount; })
            .slice(0, limit || 5);
    }

    function summarizeSales(rows) {
        var summary = {
            sales_count: 0,
            total_revenue: 0,
            total_tax: 0,
            total_cash: 0,
            total_upi: 0,
            total_card: 0
        };
        completedSales(rows).forEach(function (row) {
            var total = saleNumberOrZero(row.sales_total);
            var method = String(row.payment_mode || '').toLowerCase();
            summary.sales_count++;
            summary.total_revenue += total;
            summary.total_tax += saleNumberOrZero(row.tax);
            if (method.indexOf('cash') >= 0) summary.total_cash += total;
            else if (method.indexOf('mpesa') >= 0 || method.indexOf('m-pesa') >= 0 || method.indexOf('upi') >= 0) summary.total_upi += total;
            else if (method.indexOf('card') >= 0) summary.total_card += total;
        });
        return summary;
    }

    function salesByDate(rows) {
        var days = Object.create(null);
        completedSales(rows).forEach(function (row) {
            var rawDate = row.sale_date || row.created_at || '';
            var key = String(rawDate).slice(0, 10);
            if (!key) return;
            if (!days[key]) days[key] = { date: key, sales_count: 0, total_sales: 0, total_revenue: 0 };
            days[key].sales_count++;
            days[key].total_sales += saleNumberOrZero(row.sales_total);
            days[key].total_revenue += saleNumberOrZero(row.sales_total);
        });
        return Object.keys(days).sort().map(function (key) { return days[key]; });
    }

    function getDashboardOverview(filter) {
        var selectedRange = dashboardDateRange(String(filter || 'day'));
        var todayRange = dashboardDateRange('day');
        var data = { branch: currentBranchId() };
        var supabaseClient;
        return client().then(function (supabase) {
            supabaseClient = supabase;
            var recentQuery = supabase.from('sales').select('*').order('created_at', { ascending: false }).limit(8);
            if (currentBranchId()) recentQuery = recentQuery.eq('branch_id', currentBranchId());
            return Promise.all([
                fetchAllSales(supabase, data, selectedRange),
                selectedRange.start === todayRange.start
                    ? Promise.resolve(null)
                    : fetchAllSales(supabase, data, todayRange),
                recentQuery,
                supabase.from('items').select('id', { count: 'exact', head: true }),
                supabase.from('items').select('id', { count: 'exact', head: true })
                    .eq('track_stock', true).lte('opening_stock', 5),
                supabase.from('customers').select('id', { count: 'exact', head: true })
            ]);
        }).then(function (results) {
            results.slice(2).forEach(function (result) {
                if (result.error) throw result.error;
            });
            var sales = results[0] || [];
            var todaySales = results[1] || sales;
            var recent = (results[2].data || []).map(function (row) { return mapSaleHistoryRow(row); });
            var periodSummary = summarizeSales(sales);
            var todaySummary = summarizeSales(todaySales);
            return fetchSaleItems(supabaseClient, completedSales(sales)).then(function (lines) {
                var topItems = aggregateTopItems(lines, completedSales(sales).map(function (row) { return row.id; }), 5);
                return {
                    kpis: {
                        total_sales: periodSummary.total_revenue,
                        total_purchase: 0,
                        total_expenses: 0,
                        total_tax: periodSummary.total_tax,
                        total_upi: periodSummary.total_upi,
                        total_cash: periodSummary.total_cash,
                        total_card: periodSummary.total_card
                    },
                    sales_count: todaySummary.sales_count,
                    total_revenue: todaySummary.total_revenue,
                    today: {
                        sales_count: todaySummary.sales_count,
                        total_revenue: todaySummary.total_revenue
                    },
                    items_count: results[3].count || 0,
                    low_stock_count: results[4].count || 0,
                    customers_count: results[5].count || 0,
                    recent_sales: recent,
                    recentSales: recent,
                    topItems: topItems,
                    sales_by_date: salesByDate(sales),
                    profit: null
                };
            });
        });
    }

    function reportSalesPage(data, instant) {
        data = data || {};
        var page = Math.max(1, Number(data.page) || 1);
        var pageSize = Math.min(2000, Math.max(1, Number(data.limit) || 25));
        var range = reportDateRange(data);
        return client().then(function (supabase) {
            var query = applySalesReportScope(
                supabase.from('sales').select('*', { count: 'exact' })
                    .order('created_at', { ascending: false }),
                data,
                range
            ).range((page - 1) * pageSize, page * pageSize - 1);
            return query.then(function (result) {
                if (result.error) throw result.error;
                var rows = completedSales(result.data || []);
                var total = result.count == null ? rows.length : result.count;
                return fetchSaleItems(supabase, rows).then(function (lines) {
                    var grouped = salesItemGroups(lines);
                    var list = rows.map(function (row) {
                        var payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
                        var items = grouped[String(row.id)] || [];
                        var qty = items.reduce(function (sum, line) { return sum + saleNumberOrZero(line.item_quantity); }, 0);
                        var amount = saleNumberOrZero(row.sales_sub_total);
                        if (!amount) amount = items.reduce(function (sum, line) { return sum + saleNumberOrZero(line.total_amount); }, 0);
                        var mapped = mapSaleHistoryRow(row, items);
                        mapped.customer_phone = String(row.customer_phone || '');
                        mapped.number_of_items = Number(row.number_of_items) || qty;
                        mapped.total_qty = qty;
                        mapped.items_total = amount;
                        mapped.extra_discount = saleNumberOrZero(row.discount);
                        mapped.user_name = String(row.sold_by || payload.sold_by || payload.created_by || '');
                        mapped.date = row.sale_date || row.created_at || '';
                        mapped.string_date = mapped.date;
                        return mapped;
                    });
                    return {
                        list: list,
                        total: total,
                        total_pages: Math.ceil(total / pageSize),
                        current_page: page,
                        per_page: pageSize
                    };
                });
            });
        });
    }

    function salesSummaryReport(data) {
        data = data || {};
        var range = reportDateRange(data);
        return client().then(function (supabase) {
            return fetchAllSales(supabase, data, range).then(function (sales) {
                sales = completedSales(sales);
                var summary = summarizeSales(sales);
                var discounts = sales.reduce(function (total, row) { return total + saleNumberOrZero(row.discount); }, 0);
                var orderTypes = Object.create(null);
                sales.forEach(function (row) {
                    var type = String(row.dine_type || 'Unknown');
                    if (!orderTypes[type]) orderTypes[type] = { dine_type: type, total_sales: 0, sale_count: 0 };
                    orderTypes[type].total_sales += saleNumberOrZero(row.sales_total);
                    orderTypes[type].sale_count++;
                });
                return {
                    discounts: discounts,
                    gross_profit: 0,
                    refunds: 0,
                    cogs: 0,
                    sales_exclude_tax: Math.max(0, summary.total_revenue - summary.total_tax),
                    sales_include_tax: summary.total_revenue,
                    net_sales: summary.total_revenue,
                    net_sales_tax: summary.total_tax,
                    order_type_summary: Object.keys(orderTypes).map(function (key) { return orderTypes[key]; }),
                    sales_count: summary.sales_count,
                    total_revenue: summary.total_revenue,
                    sales_by_date: salesByDate(sales)
                };
            });
        });
    }

    function dailySalesReport(data) {
        data = data || {};
        var range = reportDateRange(data);
        return client().then(function (supabase) {
            return fetchAllSales(supabase, data, range).then(function (rows) {
                rows = completedSales(rows);
                return fetchSaleItems(supabase, rows).then(function (lines) {
                    var bySale = salesItemGroups(lines);
                    var products = Object.create(null);
                    var payments = Object.create(null);
                    var dine = Object.create(null);
                    var discountTotal = 0;
                    var taxTotal = 0;
                    rows.forEach(function (sale) {
                        var mode = String(sale.payment_mode || 'Unknown');
                        if (!payments[mode]) payments[mode] = { payment_mode: mode, sale_payment: 0 };
                        payments[mode].sale_payment += saleNumberOrZero(sale.sales_total);
                        discountTotal += saleNumberOrZero(sale.discount);
                        taxTotal += saleNumberOrZero(sale.tax);
                        var dineType = String(sale.dine_type || 'Unknown');
                        if (!dine[dineType]) dine[dineType] = { dine_type: dineType, dine_count: 0, dine_pax: 0, dine_amount: 0 };
                        dine[dineType].dine_count++;
                        dine[dineType].dine_pax += saleNumberOrZero(sale.person_count);
                        dine[dineType].dine_amount += saleNumberOrZero(sale.sales_total);
                        (bySale[String(sale.id)] || []).forEach(function (line) {
                            var key = String(line.item_id || line.item_name || '');
                            if (!key) return;
                            if (!products[key]) products[key] = {
                                product_name: line.item_name,
                                product_sku: String(line.barcode_id || ''),
                                product_qty: 0,
                                product_subtotal: 0,
                                product_discount: 0,
                                product_tax: 0,
                                product_total: 0,
                                product_profit: 0,
                                closing_stock: null
                            };
                            products[key].product_qty += saleNumberOrZero(line.item_quantity);
                            products[key].product_subtotal += saleNumberOrZero(line.item_price) * saleNumberOrZero(line.item_quantity);
                            products[key].product_discount += saleNumberOrZero(line.item_discount);
                            products[key].product_tax += saleNumberOrZero(line.tax);
                            products[key].product_total += saleNumberOrZero(line.total_amount);
                        });
                    });
                    return {
                        branch_details: {
                            date: new Date().toISOString(),
                            from_date: data.starting_date || '',
                            to_date: data.ending_date || '',
                            branch_name: '',
                            branch_address: '',
                            branch_phone: '',
                            branch_email: '',
                            period_label: data.serving_period || 'Full day'
                        },
                        product_details: Object.keys(products).map(function (key) { return products[key]; }),
                        spoilage_details: [],
                        payment_details: Object.keys(payments).map(function (key) { return payments[key]; }),
                        extra_discount: { total_sale_extra_discount: discountTotal, by_type: [] },
                        table_summary: [],
                        tax_details: taxTotal > 0 ? [{ tax_name: 'Tax', total_tax: taxTotal }] : [],
                        dine_details: Object.keys(dine).map(function (key) { return dine[key]; }),
                        sales_count: rows.length,
                        total_revenue: rows.reduce(function (total, row) { return total + saleNumberOrZero(row.sales_total); }, 0),
                        sales_by_date: salesByDate(rows)
                    };
                });
            });
        });
    }

    var moduleSettingKeys = [
        'table_options', 'hardware_weight_machine_enable', 'staff_shifts_enable',
        'staff_tips_enable', 'staff_roster_enable', 'cash_register_enable',
        'till_lock_enable', 'module_tax_enable', 'module_credit_enable',
        'module_marketing_enable', 'module_messaging_enable', 'module_channels_enable',
        'module_online_ordering_enable', 'module_kiosk_enable', 'module_ai_assist_enable',
        'module_captain_enable', 'module_mobile_pos_enable', 'module_billing_outlets_enable',
        'module_delivery_partners_enable', 'module_webshop_enable',
        'module_recyclebin_enable', 'module_themes_enable', 'module_cashbook_enable',
        'module_demo_data_enable', 'quick_sale_enable', 'quotes_enable',
        'invoices_enable', 'custom_charges_enable', 'pl_include_cashbook',
        'ai_enabled', 'ask_posnic_enabled'
    ];

    function enabledValue(value) {
        return value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true';
    }

    function readStoreSettings(supabase) {
        return supabase.from('store_settings').select('*').eq('id', 1).maybeSingle().then(function (result) {
            if (result.error) throw result.error;
            return result.data || { id: 1 };
        });
    }

    function readStoreModules(supabase) {
        return supabase.from('store_modules').select('key,enabled').then(function (result) {
            if (result.error) throw result.error;
            var modules = Object.create(null);
            (result.data || []).forEach(function (row) {
                if (row && row.key != null) modules[String(row.key)] = row.enabled === true;
            });
            return modules;
        });
    }

    function mapStoreSettings(row, modules) {
        row = row || {};
        modules = modules || {};
        var country = String(row.country || '');
        var state = String(row.state_region || '');
        var currency = String(row.currency || '');
        var timezone = String(row.timezone || 'UTC');
        var dateFormat = String(row.date_format || 'dd/mm/yyyy');
        var settings = Object.assign({}, row, {
            id: 1,
            country: country,
            state: state,
            state_region: state,
            country_id: String(row.country_id || ''),
            currency_setting: currency,
            currency_text: currency,
            currency_type: currency,
            time_zone: timezone,
            timezone: timezone,
            storedate: dateFormat,
            clientdate: dateFormat,
            serverdate: String(row.server_date_format || dateFormat),
            server_dateformat: String(row.server_date_format || dateFormat),
            dateformat_text: dateFormat,
            date_format: dateFormat,
            stock_default: String(row.stock_default || ''),
            stock_management: row.stock_management !== false,
            onboarding_completed: row.onboarding_completed === true,
            first_run_done: row.onboarding_completed === true,
            first_run_decided: row.onboarding_completed === true,
            branch_id: 'main',
            branch_name: String(row.branch_name || 'Main Branch'),
            register: [],
            sms_auto_send_time: '09:00 AM',
            sms_retry_period: 5,
            sms_max_retries: 3,
            sales_search_fields: ['name', 'sku', 'barcode', 'plu'],
            sales_search_display_fields: ['sku', 'category', 'price', 'stock', 'image'],
            online_ordering: {}
        });
        moduleSettingKeys.forEach(function (key) {
            if (Object.prototype.hasOwnProperty.call(modules, key)) settings[key] = modules[key];
        });
        return settings;
    }

    function storeSettingsPayload(existing, values, complete) {
        values = values || {};
        var payload = Object.assign({}, existing || {}, { id: 1 });
        var fields = {
            country: ['country', 'setting_country'],
            state_region: ['state_region', 'state', 'setting_state'],
            currency: ['currency', 'currency_setting', 'currency_type', 'currencyText'],
            timezone: ['timezone', 'time_zone'],
            date_format: ['date_format', 'storedate', 'clientdate'],
            stock_default: ['stock_default', 'preference']
        };
        Object.keys(fields).forEach(function (column) {
            var keys = fields[column];
            for (var i = 0; i < keys.length; i++) {
                if (values[keys[i]] !== undefined && values[keys[i]] !== null) {
                    payload[column] = String(values[keys[i]]);
                    break;
                }
            }
        });
        if (values.onboarding_completed !== undefined) {
            payload.onboarding_completed = enabledValue(values.onboarding_completed);
        }
        if (enabledValue(values.first_run_decided) || enabledValue(values.first_run_done) || complete === true) {
            payload.onboarding_completed = true;
        }
        return payload;
    }

    function saveStoreSettings(values, complete) {
        return client().then(function (supabase) {
            return readStoreSettings(supabase).then(function (existing) {
                var payload = storeSettingsPayload(existing, values, complete);
                return supabase.from('store_settings').upsert(payload, { onConflict: 'id' })
                    .select('*').single();
            });
        }).then(function (result) {
            if (result.error) throw result.error;
            return result.data || { id: 1 };
        });
    }

    function featureRows(values) {
        values = values || {};
        return moduleSettingKeys.filter(function (key) {
            return values[key] !== undefined;
        }).map(function (key) {
            return { key: key, enabled: enabledValue(values[key]) };
        });
    }

    function saveStoreModules(values) {
        values = values || {};
        var rows = featureRows(values);
        return client().then(function (supabase) {
            var write = rows.length
                ? supabase.from('store_modules').upsert(rows, { onConflict: 'key' }).select('key,enabled')
                : Promise.resolve({ data: [], error: null });
            return write.then(function (result) {
                if (result.error) throw result.error;
                return readStoreModules(supabase);
            }).then(function (modules) {
                return { supabase: supabase, modules: modules };
            });
        }).then(function (state) {
            var needsCompletion = enabledValue(values.first_run_decided)
                || enabledValue(values.first_run_done)
                || enabledValue(values.onboarding_completed);
            if (!needsCompletion) return state.modules;
            return readStoreSettings(state.supabase).then(function (existing) {
                var payload = storeSettingsPayload(existing, {}, true);
                return state.supabase.from('store_settings').upsert(payload, { onConflict: 'id' })
                    .select('*').single().then(function (result) {
                        if (result.error) throw result.error;
                        return state.modules;
                    });
            });
        });
    }

    function storeSettingsResponse() {
        return client().then(function (supabase) {
            return Promise.all([readStoreSettings(supabase), readStoreModules(supabase)]);
        }).then(function (results) {
            return mapStoreSettings(results[0], results[1]);
        });
    }

    function operationRow(row) {
        if (!row) return null;
        return {
            operationId: String(row.id),
            mode: String(row.mode || 'count'),
            state: String(row.state || 'prepared'),
            reason: String(row.reason || ''),
            createdAt: row.created_at || null,
            actor: String(row.actor || ''),
            lines: Array.isArray(row.lines) ? row.lines : [],
            applied: Array.isArray(row.applied) ? row.applied : [],
            approvalRequired: row.approval_required === true,
            cancellation: row.cancellation || null,
            canRecount: row.mode === 'count' && row.state === 'conflict',
            canCancel: ['prepared', 'conflict'].includes(row.state)
        };
    }

    function createInventoryOperation(data) {
        data = data || {};
        var modes = ['count', 'receive', 'damage', 'loss'];
        if (!modes.includes(data.mode) || !Array.isArray(data.lines) || !data.lines.length || data.lines.length > 200) {
            return Promise.reject(new Error('Use a supported operation with between 1 and 200 inventory lines.'));
        }
        var id = String(data.id || (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : ''));
        if (!/^[a-zA-Z0-9_-]{12,80}$/.test(id)) return Promise.reject(new Error('A valid inventory operation ID is required.'));
        var reason = String(data.reason || '').trim();
        if (!reason || reason.length > 500) return Promise.reject(new Error('An inventory reason is required.'));
        var unique = new Set();
        var linePromises = data.lines.map(function (line) {
            var itemId = String(line && line.itemId || '');
            var quantity = Number(line && line.quantity);
            if (!itemId || unique.has(itemId) || !Number.isSafeInteger(quantity) || quantity < 0
                || quantity > 999999999 || (data.mode !== 'count' && quantity === 0)) {
                return Promise.reject(new Error('Inventory lines must have unique item IDs and valid quantities.'));
            }
            unique.add(itemId);
            return getItem(itemId).then(function (item) {
                if (!item.track_inventory) throw new Error('Item is not configured for stock operations.');
                return {
                    itemId: itemId,
                    name: item.name,
                    quantity: quantity,
                    expected: Math.round(Number(item.available_quantity || 0) * 1000),
                    reason: String(line.reason || reason),
                    revision: line.revision || null
                };
            });
        });
        return Promise.all(linePromises).then(function (lines) {
            return client().then(function (supabase) {
                var payload = {
                    id: id,
                    client_id: id,
                    branch_id: currentBranchId(),
                    mode: data.mode,
                    state: 'prepared',
                    reason: reason,
                    actor: '',
                    lines: lines,
                    applied: [],
                    approval_required: false
                };
                return supabase.from('inventory_operations').insert(payload).select('*').single();
            }).then(function (result) {
                if (result.error) throw result.error;
                return operationRow(result.data);
            });
        });
    }

    function saleNumber(value, fallback) {
        if (value == null || String(value).trim() === '') return fallback;
        var number = Number(String(value).replace(/,/g, '').trim());
        return Number.isFinite(number) ? number : fallback;
    }

    function checkoutAmountFromDom(selector, textContent) {
        var element = window.jQuery ? window.jQuery(selector) : null;
        if (element && element.length) {
            return saleNumber(textContent ? element.text() : element.val(), NaN);
        }
        var node = window.document && window.document.querySelector(selector);
        return node ? saleNumber(textContent ? node.textContent : node.value, NaN) : NaN;
    }

    function normalizedPaymentMethod(payload) {
        payload = payload || {};
        var method = String(payload.payment_method || '').trim().toLowerCase();
        if (!method) {
            var modes = Object.keys(payload.multi_payment || {}).filter(function (key) {
                return saleNumber(payload.multi_payment[key], 0) > 0;
            });
            method = modes.length === 1 ? modes[0] : String(payload.payment_mode || '');
        }
        method = method.replace(/[^a-z]/g, '');
        if (method.indexOf('mpesa') !== -1) return 'mpesa';
        if (method === 'cash') return 'cash';
        return method;
    }

    function updateSaleRow(supabase, saleId, values) {
        return supabase.from('sales').update(values).eq('id', saleId).select('*').maybeSingle()
            .then(function (result) {
                if (result.error) throw result.error;
                if (!result.data) throw new Error('Supabase did not return the updated sale.');
                return result.data;
            });
    }

    function isMissingSaleColumn(error) {
        return !!error && (
            error.code === 'PGRST204' ||
            error.code === '42703' ||
            /column .* (?:not found|does not exist)|schema cache/i.test(String(error.message || ''))
        );
    }

    function updateSaleMetadata(supabase, sale, requiredValues, optionalValues) {
        return updateSaleRow(supabase, sale.id, requiredValues).then(function (updated) {
            if (!optionalValues || !Object.keys(optionalValues).length) return updated;
            return updateSaleRow(supabase, sale.id, optionalValues).catch(function (error) {
                if (isMissingSaleColumn(error)) return updated;
                throw error;
            });
        });
    }

    var mpesaCheckoutCache = Object.create(null);

    function cacheMpesaCheckout(saleId, response) {
        var id = String(saleId || '');
        if (!id) return;
        mpesaCheckoutCache[id] = response;
        var mpesa = window.CloudstackSupabaseMpesa;
        if (!mpesa || typeof mpesa.stkPush !== 'function' || mpesa.stkPush._saleCheckoutCache) return;
        var originalStkPush = mpesa.stkPush;
        var cachedStkPush = function (payload) {
            var requestedSaleId = String(payload && payload.saleId || '');
            if (requestedSaleId && Object.prototype.hasOwnProperty.call(mpesaCheckoutCache, requestedSaleId)) {
                var cached = mpesaCheckoutCache[requestedSaleId];
                delete mpesaCheckoutCache[requestedSaleId];
                return Promise.resolve(cached);
            }
            return originalStkPush.apply(this, arguments);
        };
        cachedStkPush._saleCheckoutCache = true;
        mpesa.stkPush = cachedStkPush;
    }

    function invokeMpesaCheckout(supabase, sale, payload, amount) {
        if (!supabase.functions || typeof supabase.functions.invoke !== 'function') {
            return Promise.reject(new Error('Supabase Edge Functions are unavailable for M-Pesa checkout.'));
        }
        var phone = String(payload.customer_phone || payload.phone || '').trim();
        if (!phone) return Promise.reject(new Error('Enter the customer phone number before starting M-Pesa checkout.'));
        var branchId = String(payload.branch_id || currentBranchId() || 'default');
        return supabase.functions.invoke('mpesa-stk-push', {
            body: {
                phone: phone,
                amount: Math.round(amount),
                saleId: String(sale.id || sale.sales_id),
                branchId: branchId
            }
        }).then(function (result) {
            if (result.error) throw result.error;
            var response = result.data || {};
            if (response.error) throw new Error(response.error);
            var checkoutRequestId = response.checkoutRequestId || response.checkout_request_id
                || response.mpesa_checkout_request_id || '';
            var completed = response.status === 'completed' || response.status === 'paid';
            if (!checkoutRequestId && !completed) {
                throw new Error(response.message || 'M-Pesa did not return a checkout request ID.');
            }
            return {
                response: response,
                checkoutRequestId: String(checkoutRequestId),
                completed: completed
            };
        });
    }

    function createSale(payload) {
        payload = Object.assign({}, payload || {});
        if (!Array.isArray(payload.items) || !payload.items.length) return Promise.reject(new Error('Add at least one item to the sale.'));
        if (!payload.idempotencyKey) {
            if (!window.crypto || typeof window.crypto.randomUUID !== 'function') {
                return Promise.reject(new Error('Secure sale submission IDs are unavailable in this browser.'));
            }
            payload.idempotencyKey = window.crypto.randomUUID();
        }
        if (window.PosnicPro && window.PosnicPro.local) {
            payload.branch_id = payload.branch_id || window.PosnicPro.local.get('branch_id_set') || '';
        }
        var paymentMethod = normalizedPaymentMethod(payload);
        var paymentEntries = Object.keys(payload.multi_payment || {}).map(function (mode) {
            return saleNumber(payload.multi_payment[mode], 0);
        });
        var amountPaid = saleNumber(payload.amount_paid, paymentEntries.reduce(function (sum, amount) {
            return sum + amount;
        }, 0));
        if (!amountPaid && paymentMethod === 'cash') {
            amountPaid = saleNumber(payload.partial_balance, 0);
        }
        var cashReceived = saleNumber(payload.cash_received, checkoutAmountFromDom('#tendered_amount', false));
        if (!Number.isFinite(cashReceived)) cashReceived = amountPaid;
        var changeDue = saleNumber(payload.change_due, checkoutAmountFromDom('#tendered_balance', true));
        if (!Number.isFinite(changeDue)) changeDue = Math.max(0, cashReceived - amountPaid);
        var subtotal = saleNumber(payload.subtotal, saleNumber(payload.sales_sub_total, 0));
        var discount = saleNumber(payload.discount, saleNumber(payload.payment_descriptiondiscount, 0));
        var tax = saleNumber(payload.tax, 0);
        var total = saleNumber(payload.total, saleNumber(payload.sales_total, 0));
        payload.payment_method = paymentMethod;
        payload.amount_paid = amountPaid;
        payload.change_due = changeDue;
        payload.subtotal = subtotal;
        payload.discount = discount;
        payload.tax = tax;
        payload.total = total;
        payload.status = paymentMethod === 'mpesa' ? 'pending' : 'completed';
        if (!payload.payment_mode && paymentMethod) {
            payload.payment_mode = paymentMethod === 'mpesa' ? 'M-Pesa' : paymentMethod === 'cash' ? 'Cash' : paymentMethod;
        }
        if (paymentMethod === 'cash') payload.cash_received = cashReceived;
        var supabaseClient;
        return client().then(function (supabase) {
            supabaseClient = supabase;
            return supabase.rpc('create_pos_sale', { p_payload: payload });
        }).then(function (result) {
            if (result.error) throw result.error;
            var row = result.data || {};
            var id = row.id || row.sales_id;
            if (!id) throw new Error('Supabase did not return the saved sale.');
            row.id = String(id);
            var requiredValues = {
                payload: payload,
                payment_mode: payload.payment_mode || '',
                payment_status: paymentMethod === 'mpesa' ? 'pending' : paymentMethod === 'cash' ? 'paid' : row.payment_status
            };
            var optionalValues = {
                status: paymentMethod === 'mpesa' ? 'pending' : 'completed',
                amount_paid: amountPaid,
                change_due: changeDue,
                payment_method: paymentMethod
            };
            return updateSaleMetadata(supabaseClient, row, requiredValues, optionalValues).then(function (savedSale) {
                row = Object.assign(row, savedSale);
                if (paymentMethod !== 'mpesa') return row;
                var checkoutId = row.mpesa_checkout_request_id || row.checkout_request_id;
                var checkoutPromise = checkoutId
                    ? Promise.resolve({
                        response: {
                            checkoutRequestId: String(checkoutId),
                            status: row.payment_status === 'paid' ? 'completed' : 'pending'
                        },
                        checkoutRequestId: String(checkoutId),
                        completed: row.payment_status === 'paid'
                    })
                    : invokeMpesaCheckout(supabaseClient, row, payload, amountPaid);
                return checkoutPromise.then(function (checkout) {
                    var completed = checkout.completed;
                    var response = checkout.response;
                    var checkoutRequestId = checkout.checkoutRequestId;
                    payload.mpesa_checkout_request_id = checkoutRequestId || null;
                    payload.status = completed ? 'completed' : 'pending';
                    return updateSaleMetadata(supabaseClient, row, {
                        payload: payload,
                        checkout_request_id: checkoutRequestId || null,
                        payment_status: completed ? 'paid' : 'pending'
                    }, {
                        mpesa_checkout_request_id: checkoutRequestId || null,
                        status: completed ? 'completed' : 'pending',
                        payment_method: 'mpesa',
                        amount_paid: completed ? amountPaid : 0
                    }).then(function (updated) {
                        row = Object.assign(row, updated, {
                            id: String(row.id),
                            _id: String(row.id),
                            sales_id: String(row.sales_id || row.id),
                            status: completed ? 'completed' : 'pending',
                            payment_method: 'mpesa',
                            amount_paid: completed ? amountPaid : 0,
                            change_due: 0,
                            checkout_request_id: checkoutRequestId || null,
                            mpesa_checkout_request_id: checkoutRequestId || null
                        });
                        cacheMpesaCheckout(row.id, {
                            checkoutRequestId: checkoutRequestId,
                            message: response.message || 'M-Pesa request sent.'
                        });
                        return row;
                    });
                });
            }).then(function (savedSale) {
                savedSale.id = String(savedSale.id || id);
                savedSale._id = String(savedSale.id);
                savedSale.sales_id = String(savedSale.sales_id || savedSale.id);
                savedSale.name = String(savedSale.customer_name || payload.customer_name || '');
                savedSale.phone = String(savedSale.customer_phone || payload.customer_phone || '');
                savedSale.customer_balance = Number(savedSale.customer_balance) || 0;
                savedSale.country_sort = savedSale.country_sort || '';
                savedSale.sms = savedSale.sms === true;
                savedSale.whatsapp = savedSale.whatsapp === true;
                savedSale.print = savedSale.print === true;
                savedSale.mail = savedSale.mail === true;
                savedSale.payment_method = paymentMethod;
                savedSale.amount_paid = paymentMethod === 'mpesa' && savedSale.status !== 'completed' ? 0 : amountPaid;
                savedSale.change_due = paymentMethod === 'cash' ? changeDue : 0;
                savedSale.status = savedSale.status || (paymentMethod === 'mpesa' ? 'pending' : 'completed');
                return { type: 'success', data: savedSale, message: 'Sale saved.' };
            });
        });
    }

    function completeMpesaSale(data) {
        data = data || {};
        if (!data.saleId || !data.checkoutRequestId || !data.receipt) {
            return Promise.reject(new Error('The verified M-Pesa sale details are incomplete.'));
        }
        return client().then(function (supabase) {
            return supabase.rpc('complete_pos_mpesa_sale', {
                p_sale_id: String(data.saleId),
                p_checkout_request_id: String(data.checkoutRequestId),
                p_receipt: String(data.receipt)
            });
        }).then(function (result) {
            if (result.error) throw result.error;
            if (!result.data || !result.data.id) throw new Error('Supabase did not return the updated sale.');
            return result.data;
        });
    }

    function getInventoryOperations(data) {
        data = data || {};
        var query = client().then(function (supabase) {
            var request = supabase.from('inventory_operations').select('*')
                .eq('branch_id', currentBranchId())
                .order('id', { ascending: true }).limit(51);
            if (data.after) request = request.gt('id', data.after);
            if (data.status === 'complete' || data.status === 'cancelled') request = request.eq('state', data.status);
            else if (data.status === 'attention') request = request.not('state', 'in', '(complete,cancelled)');
            return request;
        });
        return query.then(function (result) {
            if (result.error) throw result.error;
            var rows = result.data || [];
            var page = rows.slice(0, 50).map(operationRow);
            return { rows: page, next: rows.length > 50 ? page[page.length - 1].operationId : null };
        });
    }

    function cancelInventoryOperation(id, reason) {
        reason = String(reason || '').trim();
        return client().then(function (supabase) {
            return supabase.rpc('cancel_inventory_operation', {
                p_operation_id: id,
                p_branch_id: currentBranchId(),
                p_reason: reason
            });
        }).then(function (result) {
            if (result.error) throw result.error;
            var row = operationRow(result.data);
            if (!row) throw new Error('Supabase did not return the cancelled inventory operation.');
            return row;
        });
    }

    function confirmInventoryOperation(id) {
        return client().then(function (supabase) {
            return supabase.rpc('confirm_inventory_operation', {
                p_operation_id: id,
                p_branch_id: currentBranchId()
            });
        }).then(function (result) {
            if (result.error) throw result.error;
            var row = operationRow(result.data);
            if (!row) throw new Error('Supabase did not return the updated inventory operation.');
            return row;
        });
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
        var data = requestData(params);

        if (path === 'branches/getOneStore' && method === 'GET') {
            respond(storeSettingsResponse(), callback, failure, function (settings) {
                return { type: 'success', data: settings };
            });
            return true;
        }

        if (path === 'setting/starterLocale' && method === 'GET') {
            respond(storeSettingsResponse(), callback, failure, function (settings) {
                return { type: 'success', data: settings };
            });
            return true;
        }

        if (path === 'setting/starterLocale' && (method === 'PUT' || method === 'POST')) {
            respond(saveStoreSettings(data, true), callback, failure, function (row) {
                return {
                    type: 'success',
                    data: mapStoreSettings(row),
                    message: 'Starter settings saved.'
                };
            });
            return true;
        }

        if (path === 'items/stockPreference' && method === 'GET') {
            respond(storeSettingsResponse(), callback, failure, function (settings) {
                return { type: 'success', data: { preference: settings.stock_default || '' } };
            });
            return true;
        }

        if (path === 'items/stockPreference' && (method === 'PUT' || method === 'POST')) {
            respond(saveStoreSettings({ preference: data.preference }), callback, failure, function (row) {
                return {
                    type: 'success',
                    data: { preference: String(row.stock_default || '') },
                    message: 'Stock preference saved.'
                };
            });
            return true;
        }

        if ((path === 'settings/group/features' || path === 'settings/modules') && method === 'GET') {
            respond(client().then(readStoreModules), callback, failure, function (modules) {
                return { type: 'success', data: modules };
            });
            return true;
        }

        if ((path === 'settings/group/features' || path === 'settings/modules')
            && (method === 'PUT' || method === 'POST')) {
            respond(saveStoreModules(data), callback, failure, function (modules) {
                return { type: 'success', data: modules, message: 'Feature switches saved.' };
            });
            return true;
        }

        if (path === 'setting/updateCommonSettings'
            && (method === 'PUT' || method === 'POST')
            && (data.modules_only === true || data.modules_only === 'true')) {
            respond(saveStoreModules(data), callback, failure, function (modules) {
                return { type: 'success', data: modules, message: 'Feature switches saved.' };
            });
            return true;
        }

        if (path === 'dashboard/getOverview' && method === 'GET') {
            respond(getDashboardOverview(data.filter), callback, failure, function (overview) {
                return { type: 'success', data: overview };
            });
            return true;
        }

        if (path === 'sales/salesReports' && method === 'GET') {
            respond(reportSalesPage(data, false), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'sales/instantSalesReports' && method === 'GET') {
            respond(reportSalesPage(data, true), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'sales/salesSummaryReports' && method === 'GET') {
            respond(salesSummaryReport(data), callback, failure, function (summary) {
                return { type: 'success', data: summary };
            });
            return true;
        }

        if (path === 'sales/dailySalesReports' && method === 'GET') {
            respond(dailySalesReport(data), callback, failure, function (report) {
                return { type: 'success', data: report };
            });
            return true;
        }

        if (path === 'sales/pendingOnlineOrders' && method === 'GET') {
            if (typeof callback === 'function') callback({ type: 'success', data: [], calls: [] });
            return true;
        }

        if (path === 'branches/userRegisterBranchSelect' && method === 'GET') {
            if (typeof callback === 'function') {
                callback({
                    type: 'success',
                    data: {
                        id: 'main',
                        name: 'Main Branch',
                        branch_id: 'main',
                        branch_name: 'Main Branch',
                        cash_register_enable: false,
                        register_data: [],
                        open_register: null
                    }
                });
            }
            return true;
        }

        if (path === 'sales/getLatestSales' && method === 'GET') {
            respond(latestSales(data), callback, failure, function (rows) {
                return { type: 'success', data: rows };
            });
            return true;
        }

        if (path === 'sales' && method === 'GET') {
            respond(listSales(data), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'sales' && method === 'POST') {
            respond(createSale(data), callback, failure, function (result) { return result; });
            return true;
        }

        if (path === 'sales/mpesa/supabase-complete' && method === 'POST') {
            respond(completeMpesaSale(data), callback, failure, function (sale) {
                return { type: 'success', data: sale, message: 'M-Pesa payment verified.' };
            });
            return true;
        }

        if (path === 'items/getOnlineItemsAjaxList' && method === 'GET') {
            respond(saleItems({ query: data.query, type: data.type, limit: data.limit, maxRows: 1000 }), callback, failure, function (result) {
                return { type: 'success', suggestions: result.rows };
            });
            return true;
        }

        if (path === 'items/onlineSalesItemsAjaxLists' && method === 'GET') {
            var offset = Number(data.offset) || 0;
            var limit = Number(data.limit) || 48;
            respond(saleItems({
                query: '',
                limit: limit,
                offset: offset,
                categoryId: data.category_id,
                paginate: true
            }), callback, failure, function (result) {
                var next = offset + result.rows.length < result.total ? offset + result.rows.length : null;
                return {
                    type: 'success',
                    data: result.rows,
                    nextOffset: next,
                    next_offset: next
                };
            });
            return true;
        }

        if (path === 'categories/getCategoriesWithValidItems' && method === 'GET') {
            respond(listCategories(), callback, failure, function (rows) {
                return { type: 'success', data: rows };
            });
            return true;
        }

        if (path === 'categories/getCategoryAjaxList' && method === 'GET') {
            respond(searchCategories(data.query), callback, failure, function (rows) {
                return { type: 'success', suggestions: rows };
            });
            return true;
        }

        if (path === 'categories/getCategoryDetails' && method === 'GET') {
            respond(getCategory(data.id), callback, failure, function (category) {
                return { type: 'success', data: category };
            });
            return true;
        }

        if (path === 'categories' && method === 'GET') {
            respond(listCategoryRecords(data), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'categories' && method === 'POST') {
            respond(createCategory(data), callback, failure, function (category) {
                return { type: 'success', data: category.id, message: 'Category saved.' };
            });
            return true;
        }

        if ((path === 'categories/delete' || path === 'categories') && method === 'DELETE') {
            respond(deleteCategories(data.data), callback, failure, function (rows) {
                return { type: 'success', data: rows, message: 'Category deleted.' };
            });
            return true;
        }

        if (parts[0] === 'categories' && parts.length === 2 && method === 'GET') {
            respond(getCategory(decodeURIComponent(parts[1])), callback, failure, function (category) {
                return { type: 'success', data: category };
            });
            return true;
        }

        if (parts[0] === 'categories' && parts.length === 2 && method === 'PUT') {
            respond(updateCategory(decodeURIComponent(parts[1]), data), callback, failure, function (category) {
                return { type: 'success', data: category.id, message: 'Category saved.' };
            });
            return true;
        }

        if (parts[0] === 'categories' && parts.length === 2 && method === 'DELETE') {
            respond(deleteCategories([decodeURIComponent(parts[1])]), callback, failure, function (rows) {
                return { type: 'success', data: rows, message: 'Category deleted.' };
            });
            return true;
        }

        if (path === 'customers/getCustomersAjaxList' && method === 'GET') {
            respond(searchCustomers(data.query), callback, failure, function (rows) {
                return { type: 'success', suggestions: rows };
            });
            return true;
        }

        if (path === 'customers/getCustomerDetails' && method === 'GET') {
            respond(getCustomer(data.id), callback, failure, function (customer) {
                return { type: 'success', data: customer };
            });
            return true;
        }

        if (path === 'customers' && method === 'GET') {
            respond(listCustomers(data), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'customers' && method === 'POST') {
            respond(createCustomer(data), callback, failure, function (customer) {
                return { type: 'success', data: customer, message: 'Customer saved.' };
            });
            return true;
        }

        if ((path === 'customers/delete' || path === 'customers') && method === 'DELETE') {
            respond(deleteCustomers(data.data), callback, failure, function (rows) {
                return { type: 'success', data: rows, message: 'Customer deleted.' };
            });
            return true;
        }

        if (parts[0] === 'customers' && parts.length === 2 && method === 'GET') {
            respond(getCustomer(decodeURIComponent(parts[1])), callback, failure, function (customer) {
                return { type: 'success', data: customer };
            });
            return true;
        }

        if (parts[0] === 'customers' && parts.length === 2 && method === 'PUT') {
            respond(updateCustomer(decodeURIComponent(parts[1]), data), callback, failure, function (customer) {
                return { type: 'success', data: customer, message: 'Customer saved.' };
            });
            return true;
        }

        if (parts[0] === 'customers' && parts.length === 2 && method === 'DELETE') {
            respond(deleteCustomers([decodeURIComponent(parts[1])]), callback, failure, function (rows) {
                return { type: 'success', data: rows, message: 'Customer deleted.' };
            });
            return true;
        }

        if (path === 'mobile/v1/inventory/operations' && method === 'GET') {
            respond(getInventoryOperations(data), callback, failure, function (result) {
                return result;
            });
            return true;
        }

        if (path === 'mobile/v1/inventory/operations' && method === 'POST') {
            respond(createInventoryOperation(data), callback, failure, function (result) {
                return result;
            });
            return true;
        }

        if (parts[0] === 'mobile' && parts[1] === 'v1' && parts[2] === 'inventory' && parts[3] === 'operations' && parts[4]) {
            var operationId = decodeURIComponent(parts[4]);
            if (parts.length === 5 && method === 'GET') {
                respond(client().then(function (supabase) {
                    return supabase.from('inventory_operations').select('*')
                        .eq('id', operationId)
                        .eq('branch_id', currentBranchId())
                        .maybeSingle();
                }).then(function (result) {
                    if (result.error) throw result.error;
                    if (!result.data) throw new Error('Inventory operation not found.');
                    return operationRow(result.data);
                }), callback, failure, function (row) { return row; });
                return true;
            }
            if (parts.length === 6 && parts[5] === 'cancel' && method === 'POST') {
                respond(cancelInventoryOperation(operationId, data.reason), callback, failure, function (row) { return row; });
                return true;
            }
            if (parts.length === 6 && parts[5] === 'confirm' && method === 'POST') {
                respond(confirmInventoryOperation(operationId), callback, failure, function (row) { return row; });
                return true;
            }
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
        createSale: createSale,
        completeMpesaSale: completeMpesaSale,
        saleItems: saleItems,
        getInventoryOperations: getInventoryOperations,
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

    if (typeof module === 'object' && module.exports) module.exports = {
        normalizeItem: normalizeItem,
        writeItem: writeItem,
        operationRow: operationRow
    };
})(typeof window === 'undefined' ? globalThis : window);
