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
        var firstNumber = function (values) {
            for (var index = 0; index < values.length; index++) {
                if (values[index] == null || String(values[index]).trim() === '') continue;
                var numeric = Number(values[index]);
                if (Number.isFinite(numeric)) return numeric;
            }
            return 0;
        };
        var price = firstNumber([row.selling_price, row.price, row.unit_price, row.rate]);
        var taxRate = firstNumber([row.tax_rate, row.tax_percentage, row.tax]);
        var item = Object.assign({}, row, {
            id: id,
            _id: String(id),
            name: String(name),
            item_type: row.item_type == null ? (row.item_kind || '') : row.item_type,
            price: price,
            selling_price: price,
            unit_price: price,
            rate: price,
            tax_rate: taxRate,
            tax_percentage: taxRate,
            tax: taxRate,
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
            return (result.data || []).map(function (row) {
                return {
                    id: row.id == null ? '' : String(row.id),
                    category_name: String(row.name == null ? (row.category_name || '') : row.name),
                    category_img: row.image == null ? (row.category_img || '') : row.image,
                    sort_order: Number(row.sort_order) || 0
                };
            }).filter(function (row) { return row.id && row.category_name; })
                .sort(function (a, b) { return a.sort_order - b.sort_order || a.category_name.localeCompare(b.category_name); });
        });
    }

    function searchCustomers(query) {
        query = String(query || '').trim();
        return client().then(function (supabase) {
            var request = supabase.from('customers').select('*').order('name', { ascending: true }).limit(20);
            if (query) request = request.ilike('name', '%' + escapedSearch(query) + '%');
            return request;
        }).then(function (result) {
            if (result.error) throw result.error;
            return (result.data || []).map(function (row) {
                return Object.assign({}, row, {
                    id: row.id == null ? '' : String(row.id),
                    customer_id: row.id == null ? '' : String(row.id),
                    name: String(row.name || ''),
                    phone: row.phone == null ? '' : String(row.phone),
                    email: row.email == null ? '' : String(row.email),
                    address: row.address == null ? '' : String(row.address),
                    balance: Number(row.balance) || 0,
                    partial_balance: Number(row.balance) > 0
                });
            }).filter(function (row) { return row.id && row.name; });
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

    function createSale(payload) {
        payload = Object.assign({}, payload || {});
        if (!Array.isArray(payload.items) || !payload.items.length) return Promise.reject(new Error('Add at least one item to the sale.'));
        var payments = payload.multi_payment && typeof payload.multi_payment === 'object' && !Array.isArray(payload.multi_payment)
            ? payload.multi_payment : {};
        var paymentEntries = Object.keys(payments).map(function (mode) {
            return { mode: mode, amount: Number(payments[mode]) || 0 };
        }).filter(function (entry) { return entry.amount > 0; });
        var paymentModes = paymentEntries.map(function (entry) {
            var mode = String(entry.mode).replace(/[^a-z]/gi, '').toLowerCase();
            return mode === 'mpesa' ? 'mpesa' : mode === 'cash' ? 'cash' : mode;
        });
        var paymentMethod = String(payload.payment_method || '').trim().toLowerCase();
        if (!paymentMethod) {
            paymentMethod = paymentModes.length > 1 ? 'mixed' : paymentModes[0] || '';
        }
        if (!paymentMethod) {
            var requestedMode = String(payload.payment_mode || '').replace(/[^a-z]/gi, '').toLowerCase();
            paymentMethod = requestedMode.indexOf('mpesa') !== -1 ? 'mpesa' : requestedMode || '';
        }
        var paymentAmount = Number(payload.payment_amount);
        if (!Number.isFinite(paymentAmount)) {
            paymentAmount = paymentEntries.reduce(function (total, entry) { return total + entry.amount; }, 0);
        }
        var cashReceived = Number(payload.cash_received);
        if (!Number.isFinite(cashReceived)) cashReceived = paymentMethod === 'cash' ? paymentAmount : 0;
        var changeDue = Number(payload.change_due);
        if (!Number.isFinite(changeDue)) {
            changeDue = paymentMethod === 'cash' ? Math.max(0, cashReceived - paymentAmount) : 0;
        }
        payload.payment_method = paymentMethod;
        payload.payment_amount = paymentAmount;
        payload.cash_received = cashReceived;
        payload.change_due = changeDue;
        if (!payload.idempotencyKey) {
            if (!window.crypto || typeof window.crypto.randomUUID !== 'function') {
                return Promise.reject(new Error('Secure sale submission IDs are unavailable in this browser.'));
            }
            payload.idempotencyKey = window.crypto.randomUUID();
        }
        if (window.PosnicPro && window.PosnicPro.local) {
            payload.branch_id = payload.branch_id || window.PosnicPro.local.get('branch_id_set') || '';
        }
        return client().then(function (supabase) {
            return supabase.rpc('create_pos_sale', { p_payload: payload });
        }).then(function (result) {
            if (result.error) throw result.error;
            var row = result.data || {};
            var id = row.id || row.sales_id;
            if (!id) throw new Error('Supabase did not return the saved sale.');
            row.id = String(id);
            row._id = String(row.id);
            row.sales_id = String(row.sales_id || row.id);
            row.name = String(row.customer_name || payload.customer_name || '');
            row.phone = String(row.customer_phone || payload.customer_phone || '');
            row.customer_balance = Number(row.customer_balance) || 0;
            row.country_sort = row.country_sort || '';
            row.sms = row.sms === true;
            row.whatsapp = row.whatsapp === true;
            row.print = row.print === true;
            row.mail = row.mail === true;
            return { type: 'success', data: row, message: 'Sale saved.' };
        });
    }

    function branchRegisterSelection(data) {
        data = data || {};
        var requestedId = String(data.id || data.branch_id || data.branchId || currentBranchId() || 'main');
        return client().then(function (supabase) {
            return supabase.from('branches').select('*').eq('id', requestedId).maybeSingle();
        }).then(function (result) {
            if (result.error) throw result.error;
            var branch = result.data;
            if (!branch && requestedId !== 'main') {
                return client().then(function (supabase) {
                    return supabase.from('branches').select('*').eq('id', 'main').maybeSingle();
                }).then(function (fallback) {
                    if (fallback.error) throw fallback.error;
                    return fallback.data;
                });
            }
            return branch;
        }).then(function (branch) {
            branch = branch || { id: 'main', name: 'Main Branch' };
            var branchId = String(branch.id || requestedId || 'main');
            var registers = Array.isArray(branch.register_data) ? branch.register_data
                : Array.isArray(branch.registers) ? branch.registers
                    : Array.isArray(branch.register) ? branch.register : [];
            if (window.PosnicPro && window.PosnicPro.local
                && typeof window.PosnicPro.local.set === 'function') {
                window.PosnicPro.local.set('branch_id_set', branchId);
                window.PosnicPro.local.set('branch_id', branchId);
            }
            return {
                cash_register_enable: branch.cash_register_enable === true,
                branch_id: branchId,
                branch_name: String(branch.name || branch.branch_name || 'Main Branch'),
                register_data: registers.map(function (register) {
                    return {
                        register_id: String(register.register_id || register.id || register._id || ''),
                        register_name: String(register.register_name || register.name || '')
                    };
                }),
                open_register: null
            };
        });
    }

    function latestSales(data) {
        data = data || {};
        var holdOnly = String(data.type || '') === 'hold';
        var branchId = currentBranchId();
        return client().then(function (supabase) {
            var query = supabase.from('sales')
                .select('id,sales_id,customer_name,sale_process,sales_total,payment_status,created_at,updated_at,payload,branch_id');
            if (branchId) query = query.eq('branch_id', branchId);
            if (holdOnly) query = query.eq('sale_process', 'Hold');
            else query = query.in('sale_process', ['Add', 'Edit', 'Hold']);
            return query.order('created_at', { ascending: false }).limit(holdOnly ? 20 : 6);
        }).then(function (result) {
            if (result.error) throw result.error;
            var rows = (result.data || []).map(function (sale) {
                var payload = sale.payload && typeof sale.payload === 'object' ? sale.payload : {};
                var lines = Array.isArray(payload.items) ? payload.items : [];
                return {
                    sales_document_id: String(sale.id || sale.sales_id || ''),
                    sales_id: String(sale.sales_id || sale.id || ''),
                    customer_name: String(sale.customer_name || ''),
                    sale_process: String(sale.sale_process || 'Add'),
                    number_of_items: Number(sale.number_of_items) || lines.length,
                    total_amount: Number(sale.sales_total || sale.total_amount) || 0,
                    payment_status: String(sale.payment_status || 'unpaid'),
                    parked_at: sale.updated_at || sale.created_at || null
                };
            });
            return JSON.stringify(rows);
        });
    }

    function safeEmptyReadData() {
        var empty = [];
        empty.list = [];
        empty.rows = [];
        empty.suggestions = [];
        empty.register_data = [];
        empty.branch_data = [];
        empty.currencies = [];
        empty.payments = [];
        empty.enabled = false;
        empty.cash_register_enable = false;
        empty.open_register = null;
        empty.total = 0;
        empty.count = 0;
        empty.status = 'online';
        return empty;
    }

    function edgeSettings(method, payload, test) {
        var mpesa = window.CloudstackSupabaseMpesa;
        if (!mpesa) return Promise.reject(new Error('Supabase M-Pesa functions are unavailable.'));
        if (method === 'GET') return mpesa.settingsGet();
        if (test) return mpesa.settingsTest(payload);
        return mpesa.settingsSave(payload);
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

        if (path === 'sales/pendingOnlineOrders' && method === 'GET') {
            if (typeof callback === 'function') callback({ type: 'success', data: [], calls: [] });
            return true;
        }

        if (path === 'branches/userRegisterBranchSelect' && method === 'GET') {
            respond(branchRegisterSelection(data), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'sales/getLatestSales' && method === 'GET') {
            respond(latestSales(data), callback, failure, function (rows) {
                return { type: 'success', data: rows };
            });
            return true;
        }

        if (path === 'setting/getPaymentAll' && method === 'GET') {
            if (typeof callback === 'function') callback({
                type: 'success',
                data: [{ payment_id: 'cash', payment_value: 'Cash', enabled: true }]
            });
            return true;
        }

        if (path === 'mpesa/settings' && ['GET', 'POST', 'PUT'].includes(method)) {
            respond(edgeSettings(method, data, false), callback, failure, function (result) {
                return { type: 'success', data: result };
            });
            return true;
        }

        if (path === 'mpesa/test' && method === 'POST') {
            respond(edgeSettings('POST', data, true), callback, failure, function (result) {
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

        if (path === 'customers/getCustomersAjaxList' && method === 'GET') {
            respond(searchCustomers(data.query), callback, failure, function (rows) {
                return { type: 'success', suggestions: rows };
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

        if (method === 'GET') {
            if (typeof callback === 'function') {
                callback({
                    type: 'success',
                    data: safeEmptyReadData(),
                    message: 'No Supabase read is configured for this endpoint; an empty result was returned.'
                });
            }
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
        latestSales: latestSales,
        branchRegisterSelection: branchRegisterSelection,
        getInventoryOperations: getInventoryOperations,
        normalizeItem: normalizeItem,
        safeEmptyReadData: safeEmptyReadData,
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
        safeEmptyReadData: safeEmptyReadData,
        operationRow: operationRow
    };
})(typeof window === 'undefined' ? globalThis : window);
