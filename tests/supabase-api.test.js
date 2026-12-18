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

test('static mode blocks unmapped legacy requests and returns an explicit error', () => {
    let legacyCalls = 0;
    let failure;
    const window = {
        location: { hostname: 'pos.example.workers.dev' },
        PosnicPro: {
            request: function () { legacyCalls++; },
            alert: function () {}
        }
    };
    const context = { window, globalThis: window, module: { exports: {} } };
    vm.runInNewContext(fs.readFileSync('frontend/static/script/js/core/supabase-api.js', 'utf8'), context);

    window.PosnicPro.request({ url: 'sales', method: 'GET' }, function () {}, function (xhr) { failure = xhr; });

    assert.equal(legacyCalls, 0);
    assert.equal(failure.status, 501);
    assert.match(failure.responseJSON.message, /No legacy server request was sent/);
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
