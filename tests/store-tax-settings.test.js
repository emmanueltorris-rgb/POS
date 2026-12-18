'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'frontend/static/script/js/core/store-tax-settings.js'), 'utf8');

function clientFor(result) {
  const calls = [];
  const query = {
    select(columns) { calls.push(['select', columns]); return this; },
    eq(column, value) { calls.push(['eq', column, value]); return this; },
    maybeSingle() { calls.push(['maybeSingle']); return Promise.resolve(result); },
    upsert(row, options) { calls.push(['upsert', row, options]); return this; },
    single() { calls.push(['single']); return Promise.resolve(result); }
  };
  const window = new JSDOM('', { runScripts: 'outside-only' }).window;
  window.CloudstackSupabaseAuth = { client: () => Promise.resolve({ from: table => { calls.push(['from', table]); return query; } }) };
  window.eval(script);
  return { window, calls, api: window.CloudstackStoreTaxSettings };
}

test('missing or failed store tax settings resolve to a safe no-tax default', async () => {
  for (const result of [{ data: null, error: null }, { data: null, error: new Error('offline') }]) {
    const client = clientFor(result);
    assert.deepEqual(JSON.parse(JSON.stringify(await client.api.load())), {
      tax_system: 'none', apply_default_tax: false, default_tax_rate_id: null
    });
    assert.deepEqual(client.calls.slice(0, 3), [
      ['from', 'store_tax_settings'], ['select', 'tax_system,apply_default_tax,default_tax_rate_id'], ['eq', 'id', 1]
    ]);
    client.window.close();
  }
});

test('store tax settings save to the singleton row and disable defaults for no-tax mode', async () => {
  const client = clientFor({ data: { tax_system: 'none', apply_default_tax: false, default_tax_rate_id: null }, error: null });
  const saved = await client.api.save({ tax_system: 'none', apply_default_tax: true, default_tax_rate_id: 'rate-1' });
  assert.equal(saved.fallback, false);
  assert.deepEqual(JSON.parse(JSON.stringify(client.calls.find(call => call[0] === 'upsert'))), [
    'upsert', { id: 1, tax_system: 'none', apply_default_tax: false, default_tax_rate_id: null }, { onConflict: 'id' }
  ]);
  client.window.close();
});

test('failed store tax settings saves resolve with fallback instead of rejecting', async () => {
  const client = clientFor({ data: null, error: new Error('offline') });
  const saved = await client.api.save({ tax_system: 'sales_tax', apply_default_tax: true, default_tax_rate_id: 'rate-1' });
  assert.equal(saved.fallback, true);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.settings)), { tax_system: 'none', apply_default_tax: false, default_tax_rate_id: null });
  client.window.close();
});
