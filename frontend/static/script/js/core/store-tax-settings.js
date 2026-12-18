/* Direct Supabase access for the static deployment's single store tax row. */
(function (window) {
    'use strict';

    var DEFAULTS = Object.freeze({
        tax_system: 'none',
        apply_default_tax: false,
        default_tax_rate_id: null
    });
    var COLUMNS = 'tax_system,apply_default_tax,default_tax_rate_id';

    function normalize(row) {
        if (!row || typeof row !== 'object') return Object.assign({}, DEFAULTS);
        return {
            tax_system: ['vat_credit', 'sales_tax', 'none'].includes(row.tax_system) ? row.tax_system : 'none',
            apply_default_tax: row.apply_default_tax === true,
            default_tax_rate_id: row.default_tax_rate_id == null || row.default_tax_rate_id === ''
                ? null : String(row.default_tax_rate_id)
        };
    }

    function client() {
        var auth = window.CloudstackSupabaseAuth;
        if (!auth || typeof auth.client !== 'function') return Promise.reject(new Error('Supabase is unavailable.'));
        return auth.client();
    }

    function load() {
        return client().then(function (supabase) {
            return supabase.from('store_tax_settings')
                .select(COLUMNS)
                .eq('id', 1)
                .maybeSingle();
        }).then(function (result) {
            if (!result || result.error) return Object.assign({}, DEFAULTS);
            return normalize(result.data);
        }).catch(function () {
            return Object.assign({}, DEFAULTS);
        });
    }

    function save(values) {
        var row = Object.assign({ id: 1 }, normalize(values));
        if (row.tax_system === 'none') {
            row.apply_default_tax = false;
            row.default_tax_rate_id = null;
        }
        return client().then(function (supabase) {
            return supabase.from('store_tax_settings')
                .upsert(row, { onConflict: 'id' })
                .select(COLUMNS)
                .single();
        }).then(function (result) {
            if (!result || result.error) return { settings: Object.assign({}, DEFAULTS), fallback: true };
            return { settings: normalize(result.data || row), fallback: false };
        }).catch(function () {
            return { settings: Object.assign({}, DEFAULTS), fallback: true };
        });
    }

    window.CloudstackStoreTaxSettings = {
        defaults: function () { return Object.assign({}, DEFAULTS); },
        load: load,
        save: save
    };
})(window);
