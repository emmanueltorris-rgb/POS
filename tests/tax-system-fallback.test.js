const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const settings = fs.readFileSync('frontend/static/script/js/modules/js/settings.js', 'utf8');
const template = fs.readFileSync('frontend/modules/settings_write.html', 'utf8');

test('static Tax System loads directly from the singleton Supabase row with safe defaults', () => {
  assert.match(settings, /CloudstackStaticSupabaseMode\.isActive\(\)[\s\S]*?CloudstackStoreTaxSettings[\s\S]*?storeTax\.load\(\)/);
  assert.match(settings, /applyStoreTaxSettings: function \(settings\)[\s\S]*?tax_system: 'none'[\s\S]*?apply_default_tax: false[\s\S]*?default_tax_rate_id: null/);
  assert.match(settings, /taxSystemFallback: function \(\)[\s\S]*?tax_system: 'none'[\s\S]*?default_tax_rate_id: null/);
  assert.match(settings, /url: 'setting\/taxProfile'[\s\S]*?if \(!d \|\| r\.type === 'error'\) \{ PosnicPro\.settings\.taxSystemFallback\(\); return; \}/);
  assert.match(settings, /\}, function \(\) \{ PosnicPro\.settings\.taxSystemFallback\(\); \}\);/);
});

test('static Tax System saves directly to Supabase and never calls the legacy settings API', () => {
  assert.match(settings, /CloudstackStaticSupabaseMode\.isActive\(\)[\s\S]*?storeTax\.save\(payload\)/);
  assert.match(settings, /url: 'settings\/group\/tax'[\s\S]*?PosnicPro\.settings\.taxSystemFallback\(\);[\s\S]*?done\(\{ fallback: true \}\)/);
  assert.match(template, /result && result\.fallback\)[\s\S]*?result && result\.supabase/);
});
