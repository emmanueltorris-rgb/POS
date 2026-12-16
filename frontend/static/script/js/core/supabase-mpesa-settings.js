(function () {
    'use strict';

    function render(config) {
        config = config || {};
        $('#mpesa_enabled').prop('checked', config.enabled === true);
        $('#mpesa_environment').val(config.environment || 'sandbox');
        $('#mpesa_shortcode_type').val(config.shortcodeType || config.shortcode_type || 'paybill');
        $('#mpesa_business_shortcode').val(config.businessShortcode || config.business_shortcode || '');
        $('#mpesa_till_number').val(config.tillNumber || config.till_number || '');
        $('#mpesa_consumer_key,#mpesa_consumer_secret,#mpesa_passkey').val('');
        $('#mpesa_consumer_key_status').text(config.consumerKeyConfigured ? 'Saved securely. Leave blank to keep it.' : 'Not configured.');
        $('#mpesa_consumer_secret_status').text(config.consumerSecretConfigured ? 'Saved securely. Leave blank to keep it.' : 'Not configured.');
        $('#mpesa_passkey_status').text(config.passkeyConfigured ? 'Saved securely. Leave blank to keep it.' : 'Not configured.');
        $('#mpesa_saved_note').hide();
        $('#mpesa_test_note').hide();
    }

    function install() {
        if (!window.jQuery || !window.CloudstackSupabaseMpesa) return;
        var $ = window.jQuery;
        $(document).off('shown.bs.tab', 'a[href="#int-sub-mpesa"]');
        $(document).off('click', '#mpesa_save');
        $(document).off('click', '#mpesa_test');

        $(document).on('shown.bs.tab', 'a[href="#int-sub-mpesa"]', function () {
            if ($('#int-sub-mpesa').data('dirty')) return;
            CloudstackSupabaseMpesa.settingsGet().then(render).catch(function (error) {
                PosnicPro.alert('error', error.message || 'Could not load M-Pesa settings.');
            });
        });

        $(document).on('click', '#mpesa_save', function () {
            var payload = {
                enabled: $('#mpesa_enabled').is(':checked'),
                environment: $('#mpesa_environment').val(),
                shortcodeType: $('#mpesa_shortcode_type').val(),
                businessShortcode: String($('#mpesa_business_shortcode').val() || '').trim(),
                tillNumber: String($('#mpesa_till_number').val() || '').trim(),
                consumerKey: String($('#mpesa_consumer_key').val() || '').trim(),
                consumerSecret: String($('#mpesa_consumer_secret').val() || '').trim(),
                passkey: String($('#mpesa_passkey').val() || '').trim()
            };
            var $button = $('#mpesa_save').prop('disabled', true);
            CloudstackSupabaseMpesa.settingsSave(payload).then(function (config) {
                $button.prop('disabled', false);
                render(config);
                $('#int-sub-mpesa').data('dirty', false);
                $('#mpesa_saved_note').show();
            }).catch(function (error) {
                $button.prop('disabled', false);
                PosnicPro.alert('error', error.message || 'Could not save M-Pesa settings.');
            });
        });

        $(document).on('click', '#mpesa_test', function () {
            var $button = $('#mpesa_test').prop('disabled', true);
            CloudstackSupabaseMpesa.settingsTest({
                environment: $('#mpesa_environment').val(),
                shortcodeType: $('#mpesa_shortcode_type').val(),
                consumerKey: String($('#mpesa_consumer_key').val() || '').trim(),
                consumerSecret: String($('#mpesa_consumer_secret').val() || '').trim()
            }).then(function () {
                $button.prop('disabled', false);
                $('#mpesa_test_note').removeClass('text-danger').addClass('text-success').text('Safaricom credentials are valid.').show();
            }).catch(function (error) {
                $button.prop('disabled', false);
                PosnicPro.alert('error', error.message || 'M-Pesa credential test failed.');
            });
        });

        if (!document.getElementById('mpesa_till_number')) {
            var field = '<div class="form-group" style="max-width:420px;">' +
                '<label for="mpesa_till_number">Till Number / Party B</label>' +
                '<input type="text" class="form-control" id="mpesa_till_number" inputmode="numeric" maxlength="7" autocomplete="off">' +
                '</div>';
            $('#mpesa_business_shortcode').closest('.form-group').after(field);
        }

        $(document).on('input change', '#int-sub-mpesa input, #int-sub-mpesa select', function () {
            $('#int-sub-mpesa').data('dirty', true);
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
    else install();
})();
