(function () {
    'use strict';
    if (!window.PosnicPro || !window.PosnicPro.sales) return;

    var originalStart = PosnicPro.sales.startMpesaCheckout;
    PosnicPro.sales.startMpesaCheckout = function (saleId) {
        if (!window.CloudstackSupabaseMpesa) {
            if (typeof originalStart === 'function') return originalStart(saleId);
            return;
        }
        if (PosnicPro.sales._mpesaPollTimer) clearTimeout(PosnicPro.sales._mpesaPollTimer);
        PosnicPro.sales._mpesaRunId = (PosnicPro.sales._mpesaRunId || 0) + 1;
        var runId = PosnicPro.sales._mpesaRunId;
        $('#mpesa_checkout_modal').remove();
        $('body').append(
            '<div class="modal fade" id="mpesa_checkout_modal" tabindex="-1" role="dialog" aria-labelledby="mpesa_checkout_title" aria-hidden="true" data-backdrop="static" data-keyboard="false">' +
            '<div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content">' +
            '<div class="modal-header"><h5 class="modal-title" id="mpesa_checkout_title">M-Pesa payment</h5><button type="button" class="close" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button></div>' +
            '<div class="modal-body"><p id="mpesa_checkout_status" role="status" aria-live="polite"></p></div>' +
            '<div class="modal-footer"><button type="button" class="btn btn-secondary" data-dismiss="modal">Close</button></div></div></div></div>'
        );
        var $modal = $('#mpesa_checkout_modal');
        function status(message) { if (PosnicPro.sales._mpesaRunId === runId) $('#mpesa_checkout_status').text(message); }
        $modal.modal('show');
        status('Sending the payment request to Safaricom…');

        var payments = PosnicPro.sales.getPaymentObject();
        var mpesaKey = Object.keys(payments).find(function (mode) { return String(mode).replace(/[^a-z]/gi, '').toLowerCase() === 'mpesa'; });
        var amount = Math.round(Number(payments[mpesaKey] || 0));
        var phone = PosnicPro.sales.normalizeMpesaPhone($('#sales_new_customer_phone').val());

        CloudstackSupabaseMpesa.stkPush({ saleId: saleId, phone: phone, amount: amount }).then(function (response) {
            if (PosnicPro.sales._mpesaRunId !== runId) return;
            if (!response.checkoutRequestId) {
                status(response.message || 'Could not start the M-Pesa request. The sale remains unpaid.');
                return;
            }
            status(response.message || 'Waiting for M-Pesa payment verification…');
            CloudstackSupabaseMpesa.poll(response.checkoutRequestId, function (transaction, state) {
                if (PosnicPro.sales._mpesaRunId !== runId) return;
                if (state === 'completed' && transaction) {
                    var receipt = transaction.mpesa_receipt_number || '';
                    PosnicPro.sales._mpesaReceiptNumber = receipt;
                    if (receipt) {
                        PosnicPro.post({
                            url: 'sales/mpesa/supabase-complete',
                            data: JSON.stringify({ saleId: saleId, receipt: receipt, checkoutRequestId: response.checkoutRequestId })
                        }, function () {}, function () {});
                    }
                    status(receipt ? 'M-Pesa payment completed. Receipt: ' + receipt : 'M-Pesa payment completed.');
                } else if (state === 'failed') {
                    status(transaction && transaction.result_desc ? transaction.result_desc : 'M-Pesa payment was not completed. The sale remains unpaid.');
                } else if (state === 'timeout') {
                    status('The M-Pesa request is still pending. The sale remains unpaid until Safaricom confirms it.');
                } else {
                    status('Waiting for M-Pesa payment verification…');
                }
            }, 4000, 120);
        }).catch(function (error) {
            if (PosnicPro.sales._mpesaRunId === runId) status(error.message || 'Could not start the M-Pesa request. The sale remains unpaid.');
        });
    };

    var originalOpenTender = PosnicPro.sales.openTenderModel;
    PosnicPro.sales.openTenderModel = function (methodsReady, focusTender) {
        if (methodsReady === true || !window.CloudstackSupabaseMpesa) {
            return originalOpenTender ? originalOpenTender.call(this, methodsReady, focusTender) : undefined;
        }
        var paymentRoute = window.location.hash;
        CloudstackSupabaseMpesa.settingsGet().then(function (config) {
            if (window.location.hash !== paymentRoute) return;
            PosnicPro.sales.configureMpesaPaymentOption(config && config.enabled === true);
            if (typeof originalOpenTender === 'function') originalOpenTender.call(PosnicPro.sales, true, focusTender);
        }).catch(function () {
            PosnicPro.sales.configureMpesaPaymentOption(false);
            if (typeof originalOpenTender === 'function') originalOpenTender.call(PosnicPro.sales, true, focusTender);
        });
    };
})();
