const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { normalizeItem, writeItem } = require('../frontend/static/script/js/core/supabase-api');

test('normalizes missing optional item fields for existing item screens', () => {
    const item = normalizeItem({
        id: 'item-1',
        name: 'Tea',
        item_type: 'product',
        selling_price: null,
        track_stock: null,
        opening_stock: null,
        tax_rate_id: null,
        category_name: null,
        supplier_name: null,
        image: null
    });

    assert.equal(item._id, 'item-1');
    assert.equal(item.name, 'Tea');
    assert.equal(item.selling_price, 0);
    assert.equal(item.track_inventory, false);
    assert.equal(item.available_quantity, 0);
    assert.equal(item.tax_id, '');
    assert.equal(item.category_name, '');
    assert.equal(item.supplier_name, '');
    assert.equal(item.unit, 'qty');
    assert.equal(item.image, '');
    assert.equal(item.price, 0);
    assert.equal(item.unit_price, 0);
    assert.equal(item.rate, 0);
    assert.equal(item.tax_rate, 0);
    assert.equal(item.tax_percentage, 0);
    assert.equal(item.tax, 0);
});

test('normalizes legacy cart price and tax aliases from Supabase item rows', () => {
    const item = normalizeItem({ id: 'item-2', name: 'Coffee', price: '30' });

    assert.equal(item.price, 30);
    assert.equal(item.selling_price, 30);
    assert.equal(item.unit_price, 30);
    assert.equal(item.rate, 30);
    assert.equal(item.tax_rate, 0);
    assert.equal(item.tax_percentage, 0);
    assert.equal(item.tax, 0);
});

test('maps supported item edits to the existing public.items column names', () => {
    assert.deepEqual(writeItem({
        name: ' Tea ',
        selling_price: 25,
        inventory: false,
        available_quantity: 4,
        tax_id: ''
    }), {
        name: 'Tea',
        selling_price: 25,
        track_stock: false,
        opening_stock: 4,
        tax_rate_id: null
    });
});

test('does not silently discard item fields absent from the known Supabase schema', () => {
    assert.throws(() => writeItem({ image: 'tea.png' }), /does not support editing "image"/);
    assert.throws(() => writeItem({ name: '   ' }), /item name is required/);
});

test('static mode returns a safe empty result for unmapped reads without calling the legacy server', async () => {
    let legacyCalls = 0;
    const window = {
        location: { hostname: 'pos.example.workers.dev' },
        PosnicPro: {
            request: function () { legacyCalls++; },
            alert: function () {}
        }
    };
    const context = { window, globalThis: window, module: { exports: {} } };
    vm.runInNewContext(fs.readFileSync('frontend/static/script/js/core/supabase-api.js', 'utf8'), context);

    const response = await request(window, { url: 'reports/unmapped-read', method: 'GET' });

    assert.equal(legacyCalls, 0);
    assert.equal(response.type, 'success');
    assert.equal(response.data.length, 0);
    assert.equal(response.data.rows.length, 0);
    assert.match(response.message, /empty result/);
});

test('static pending-order reads return an empty queue without starting a poll', () => {
    let legacyCalls = 0;
    let response;
    const window = {
        location: { hostname: 'pos.example.workers.dev' },
        PosnicPro: { request: function () { legacyCalls++; }, alert: function () {} }
    };
    const context = { window, globalThis: window, module: { exports: {} } };
    vm.runInNewContext(fs.readFileSync('frontend/static/script/js/core/supabase-api.js', 'utf8'), context);

    window.PosnicPro.request({ url: 'sales/pendingOnlineOrders', method: 'GET' }, function (value) { response = value; });

    assert.equal(legacyCalls, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(response)), { type: 'success', data: [], calls: [] });
});

function installStaticApi(tables, rpcHandler) {
    let legacyCalls = 0;
    const rpcCalls = [];
    function query(table) {
        const state = { table, action: 'select', filters: [], rows: null };
        const builder = {
            select: function () { return builder; },
            order: function (column, options) { state.order = [column, options || {}]; return builder; },
            limit: function (value) { state.limit = value; return builder; },
            range: function (start, end) { state.range = [start, end]; return builder; },
            ilike: function (column, pattern) { state.filters.push(['ilike', column, pattern]); return builder; },
            eq: function (column, value) { state.filters.push(['eq', column, value]); return builder; },
            gt: function (column, value) { state.filters.push(['gt', column, value]); return builder; },
            not: function (column, operator, value) { state.filters.push(['not', column, operator, value]); return builder; },
            in: function (column, values) { state.filters.push(['in', column, values]); return builder; },
            insert: function (rows) { state.action = 'insert'; state.rows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: function (values) { state.action = 'update'; state.values = values; return builder; },
            delete: function () { state.action = 'delete'; return builder; },
            single: function () { return Promise.resolve(execute(true)); },
            maybeSingle: function () { return Promise.resolve(execute(true)); },
            then: function (resolve, reject) { return Promise.resolve(execute(false)).then(resolve, reject) }
        };
        function execute(single) {
            let rows = (tables[table] || []).slice();
            state.filters.forEach(function (filter) {
                if (filter[0] === 'eq') rows = rows.filter((row) => row[filter[1]] === filter[2]);
                if (filter[0] === 'gt') rows = rows.filter((row) => row[filter[1]] > filter[2]);
                if (filter[0] === 'ilike') {
                    const needle = filter[2].replace(/^%|%$/g, '').toLowerCase();
                    rows = rows.filter((row) => String(row[filter[1]] || '').toLowerCase().includes(needle));
                }
                if (filter[0] === 'in') rows = rows.filter((row) => filter[2].includes(row[filter[1]]));
                if (filter[0] === 'not' && filter[2] === 'in') {
                    const values = filter[3].replace(/[()]/g, '').split(',');
                    rows = rows.filter((row) => !values.includes(row[filter[1]]));
                }
            });
            if (state.action === 'insert') {
                rows = state.rows.map((row) => Object.assign({}, row));
                tables[table] = (tables[table] || []).concat(rows);
            } else if (state.action === 'update') {
                rows = rows.map((row) => Object.assign(row, state.values));
            } else if (state.action === 'delete') {
                tables[table] = (tables[table] || []).filter((row) => !rows.includes(row));
            }
            if (state.order) {
                const column = state.order[0];
                const direction = state.order[1].ascending === false ? -1 : 1;
                rows.sort((a, b) => {
                    if (a[column] == null) return 1;
                    if (b[column] == null) return -1;
                    return (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * direction;
                });
            }
            if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
            else if (state.limit != null) rows = rows.slice(0, state.limit);
            return { data: single ? (rows[0] || null) : rows, error: null, count: rows.length };
        }
        return builder;
    }

    const supabase = {
        from: query,
        rpc: function (name, args) {
            rpcCalls.push({ name, args });
            return Promise.resolve({ data: rpcHandler ? rpcHandler(name, args) : null, error: null });
        }
    };
    const localValues = { branch_id_set: 'branch-1' };
    const window = {
        location: { hostname: 'pos.example.workers.dev' },
        crypto: { randomUUID: () => 'sale-key-12345678' },
        CloudstackSupabaseAuth: { client: () => Promise.resolve(supabase) },
        PosnicPro: {
            request: function () { legacyCalls++; },
            local: {
                get: (key) => localValues[key] || '',
                set: (key, value) => { localValues[key] = value; }
            },
            alert: function () {}
        }
    };
    const context = { window, globalThis: window, module: { exports: {} } };
    vm.runInNewContext(fs.readFileSync('frontend/static/script/js/core/supabase-api.js', 'utf8'), context);
    return { window, getLegacyCalls: () => legacyCalls, rpcCalls, tables };
}

function request(window, params) {
    return new Promise((resolve, reject) => {
        window.PosnicPro.request(params, resolve, reject);
    });
}

test('New Sale item autocomplete reads and shapes Supabase items without a legacy request', async () => {
    const api = installStaticApi({
        items: [{
            id: 'item-1',
            name: 'Tea',
            selling_price: 3.5,
            track_stock: true,
            opening_stock: 8
        }]
    });

    const response = await request(api.window, {
        url: 'items/getOnlineItemsAjaxList',
        method: 'GET',
        data: 'query=Tea&type=normal&limit=20'
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(response.type, 'success');
    assert.equal(response.suggestions[0].item_id, 'item-1');
    assert.equal(response.suggestions[0].item_name, 'Tea');
    assert.equal(response.suggestions[0].available_quantity, 8);
});

test('New Sale category and customer autocomplete use Supabase rows', async () => {
    const api = installStaticApi({
        categories: [{ id: 'category-1', name: 'Drinks', image: 'drinks.svg', sort_order: 2 }],
        customers: [{ id: 'customer-1', name: 'Amina', phone: '0700000000', balance: 12 }]
    });

    const categories = await request(api.window, {
        url: 'categories/getCategoriesWithValidItems',
        method: 'GET'
    });
    const customers = await request(api.window, {
        url: 'customers/getCustomersAjaxList',
        method: 'GET',
        data: 'query=Amina'
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(categories.data[0].category_name, 'Drinks');
    assert.equal(customers.suggestions[0].customer_id, 'customer-1');
    assert.equal(customers.suggestions[0].balance, 12);
});

test('New Sale submits through the atomic Supabase sale RPC and returns the legacy UI shape', async () => {
    const api = installStaticApi({}, (name) => {
        assert.equal(name, 'create_pos_sale');
        return {
            id: 'sale-1',
            sales_id: 'sale-1',
            customer_name: 'Walk-in',
            customer_phone: ''
        };
    });

    const response = await request(api.window, {
        url: 'sales',
        method: 'POST',
        data: JSON.stringify({
            idempotencyKey: 'checkout-12345678',
            customer_name: 'Walk-in',
            sales_total: '3.50',
            payment_mode: 'Cash',
            multi_payment: { Cash: 3.5 },
            cash_received: 5,
            change_due: 1.5,
            items: [{ item_id: 'item-1', item_name: 'Tea', item_quantity: '1', total_amount: '3.50' }]
        })
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(response.type, 'success');
    assert.equal(response.data.id, 'sale-1');
    assert.equal(response.data.sales_id, 'sale-1');
    assert.equal(api.rpcCalls[0].args.p_payload.branch_id, 'branch-1');
    assert.equal(api.rpcCalls[0].args.p_payload.items.length, 1);
    assert.equal(api.rpcCalls[0].args.p_payload.payment_method, 'cash');
    assert.equal(api.rpcCalls[0].args.p_payload.payment_amount, 3.5);
    assert.equal(api.rpcCalls[0].args.p_payload.cash_received, 5);
    assert.equal(api.rpcCalls[0].args.p_payload.change_due, 1.5);
});

test('New Sale branch selection reads Supabase branches and safely falls back to Main Branch', async () => {
    const api = installStaticApi({
        branches: [{
            id: 'branch-1',
            name: 'Downtown',
            register_data: [{ register_id: 'register-1', register_name: 'Front till' }]
        }]
    });

    const selected = await request(api.window, {
        url: 'branches/userRegisterBranchSelect?id=branch-1',
        method: 'GET'
    });
    const fallback = await request(api.window, {
        url: 'branches/userRegisterBranchSelect?id=missing-branch',
        method: 'GET'
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(selected.type, 'success');
    assert.equal(selected.data.branch_name, 'Downtown');
    assert.equal(selected.data.register_data[0].register_id, 'register-1');
    assert.equal(fallback.data.branch_id, 'main');
    assert.equal(fallback.data.branch_name, 'Main Branch');
    assert.deepEqual(JSON.parse(JSON.stringify(fallback.data.register_data)), []);
    assert.equal(api.window.PosnicPro.local.get('branch_id_set'), 'main');
});

test('New Sale latest-sales read returns descending Supabase rows in the legacy JSON response shape', async () => {
    const api = installStaticApi({
        sales: [
            { id: 'sale-old', sales_id: 'S-1', customer_name: 'A', sale_process: 'Add', sales_total: 5, payment_status: 'paid', branch_id: 'branch-1', created_at: '2025-01-01', payload: { items: [{}] } },
            { id: 'sale-new', sales_id: 'S-2', customer_name: 'B', sale_process: 'Add', sales_total: 7, payment_status: 'paid', branch_id: 'branch-1', created_at: '2025-01-02', payload: { items: [{}, {}] } }
        ]
    });

    const response = await request(api.window, { url: 'sales/getLatestSales', method: 'GET' });
    const rows = JSON.parse(response.data);

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(rows[0].sales_document_id, 'sale-new');
    assert.equal(rows[0].number_of_items, 2);
    assert.equal(rows[0].total_amount, 7);
    assert.deepEqual(JSON.parse(await request(api.window, { url: 'sales/getLatestSales?type=hold', method: 'GET' }).then((result) => result.data)), []);
});

test('M-Pesa settings legacy reads and writes use the Supabase Edge Function adapter', async () => {
    const api = installStaticApi();
    const calls = [];
    api.window.CloudstackSupabaseMpesa = {
        settingsGet: () => { calls.push(['GET']); return Promise.resolve({ enabled: true }); },
        settingsSave: (payload) => { calls.push(['POST', payload]); return Promise.resolve({ enabled: false }); },
        settingsTest: (payload) => { calls.push(['TEST', payload]); return Promise.resolve({ valid: true }); }
    };

    const read = await request(api.window, { url: 'mpesa/settings', method: 'GET' });
    const save = await request(api.window, { url: 'mpesa/settings', method: 'POST', data: JSON.stringify({ enabled: false }) });
    const testResult = await request(api.window, { url: 'mpesa/test', method: 'POST', data: '{}' });

    assert.equal(api.getLegacyCalls(), 0);
    assert.deepEqual(calls.map((call) => call[0]), ['GET', 'POST', 'TEST']);
    assert.equal(read.data.enabled, true);
    assert.equal(save.data.enabled, false);
    assert.equal(testResult.data.valid, true);
});

test('M-Pesa checkout prompts for a valid phone before sending the STK request', async () => {
    const handlers = {};
    const values = {};
    let modalHtml = '';
    const stkCalls = [];
    function selection(selector) {
        return {
            remove: function () { return this; },
            append: function (html) { modalHtml = html; return this; },
            modal: function () { return this; },
            off: function () { return this; },
            on: function (event, target, handler) {
                if (typeof target === 'function') handler = target;
                handlers[selector + ':' + event] = handler;
                return this;
            },
            val: function (value) {
                if (arguments.length) { values[selector] = value; return this; }
                return values[selector] || '';
            },
            trigger: function () { return this; },
            text: function (value) { values[selector] = value; return this; },
            prop: function () { return this; }
        };
    }
    const $ = (selector) => selection(selector);
    const sales = {
        getPaymentObject: () => ({ 'M-Pesa': 35 }),
        normalizeMpesaPhone: (value) => {
            const digits = String(value || '').replace(/\D/g, '');
            if (/^0[17]\d{8}$/.test(digits)) return '254' + digits.slice(1);
            return /^254[17]\d{8}$/.test(digits) ? digits : '';
        }
    };
    const window = {
        location: { hash: '#/sales/new' },
        PosnicPro: { sales },
        CloudstackSupabaseMpesa: {
            stkPush: (payload) => {
                stkCalls.push(payload);
                return Promise.resolve({ checkoutRequestId: 'checkout-1' });
            },
            poll: function () {}
        }
    };
    const context = {
        window,
        PosnicPro: window.PosnicPro,
        CloudstackSupabaseMpesa: window.CloudstackSupabaseMpesa,
        $,
        jQuery: $,
        clearTimeout: function () {}
    };
    vm.runInNewContext(fs.readFileSync('frontend/static/script/js/core/supabase-mpesa-sales.js', 'utf8'), context);

    sales.startMpesaCheckout('sale-1');
    assert.match(modalHtml, /Customer phone number/);
    assert.match(modalHtml, /2547XXXXXXXX/);
    assert.equal(stkCalls.length, 0);

    values['#mpesa_checkout_phone'] = 'not-a-phone';
    await handlers['#mpesa_checkout_modal:click']();
    assert.equal(stkCalls.length, 0);

    values['#mpesa_checkout_phone'] = '0712345678';
    handlers['#mpesa_checkout_modal:click']();
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(JSON.parse(JSON.stringify(stkCalls[0])), {
        saleId: 'sale-1',
        phone: '254712345678',
        amount: 35
    });
    assert.equal(values['#sales_new_customer_phone'], '254712345678');
});

test('Stock Counts mobile activity returns a clean empty Supabase page', async () => {
    const api = installStaticApi({ inventory_operations: [] });

    const response = await request(api.window, {
        url: 'mobile/v1/inventory/operations?status=attention',
        method: 'GET'
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.deepEqual(JSON.parse(JSON.stringify(response)), { rows: [], next: null });
});

test('Stock Counts operations are created and confirmed through the Supabase journal', async () => {
    const api = installStaticApi({
        items: [{
            id: 'item-1',
            name: 'Tea',
            track_stock: true,
            opening_stock: 5
        }]
    }, (name) => {
        assert.equal(name, 'confirm_inventory_operation');
        return {
            id: 'operation-12345678',
            mode: 'count',
            state: 'complete',
            reason: 'Stock count',
            lines: [{ itemId: 'item-1', name: 'Tea', expected: 5000, quantity: 4000 }],
            applied: ['item-1']
        };
    });

    const created = await request(api.window, {
        url: 'mobile/v1/inventory/operations',
        method: 'POST',
        data: JSON.stringify({
            id: 'operation-12345678',
            mode: 'count',
            reason: 'Stock count',
            lines: [{ itemId: 'item-1', quantity: 4000 }]
        })
    });
    const confirmed = await request(api.window, {
        url: 'mobile/v1/inventory/operations/operation-12345678/confirm',
        method: 'POST',
        data: '{}'
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(created.operationId, 'operation-12345678');
    assert.equal(api.tables.inventory_operations[0].lines[0].expected, 5000);
    assert.equal(confirmed.state, 'complete');
});

test('M-Pesa sale completion calls the Supabase verifier RPC', async () => {
    const api = installStaticApi({}, (name, args) => {
        assert.equal(name, 'complete_pos_mpesa_sale');
        assert.deepEqual(JSON.parse(JSON.stringify(args)), {
            p_sale_id: 'sale-1',
            p_checkout_request_id: 'checkout-1',
            p_receipt: 'receipt-1'
        });
        return { id: 'sale-1', sales_id: 'sale-1', payment_status: 'paid' };
    });

    const response = await request(api.window, {
        url: 'sales/mpesa/supabase-complete',
        method: 'POST',
        data: JSON.stringify({ saleId: 'sale-1', checkoutRequestId: 'checkout-1', receipt: 'receipt-1' })
    });

    assert.equal(api.getLegacyCalls(), 0);
    assert.equal(response.type, 'success');
    assert.equal(response.data.payment_status, 'paid');
});
