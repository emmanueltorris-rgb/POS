'use strict';

const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const axios = require('axios');
const branchAccess = require('../utils/branch-access');
const { encryptField, decryptField } = require('../utils/secret-field');
const { policy: currencyPolicy } = require('../utils/currency');

const CONFIGS = 'mpesa_configs';
const TRANSACTIONS = 'mpesa_transactions';
const indexPromises = new WeakMap();
const ACTIVE_STATES = [
  'initiating',
  'pending',
  'awaiting_callback',
  'callback_received',
  'unknown',
];

class MpesaError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.name = 'MpesaError';
    this.status = status;
  }
}

function fail(message, status) {
  throw new MpesaError(message, status);
}

function requireAccess(req, module) {
  if (!branchAccess.allowed(req.user || {}, module, 'write')) {
    fail('You do not have permission to use M-Pesa here.', 403);
  }
}

async function ensureIndexes(db) {
  let pending = indexPromises.get(db);
  if (!pending) {
    pending = Promise.all([
      db.collection(CONFIGS).createIndex({ license: 1, branch_id: 1 }, { unique: true }),
      db.collection(TRANSACTIONS).createIndex(
        { license: 1, branch_id: 1, active_sale_id: 1 },
        {
          unique: true,
          partialFilterExpression: { active_sale_id: { $type: 'string' } },
        }
      ),
      db.collection(TRANSACTIONS).createIndex(
        { license: 1, branch_id: 1, checkout_request_id: 1 },
        {
          unique: true,
          partialFilterExpression: { checkout_request_id: { $type: 'string' } },
        }
      ),
    ]).catch((error) => {
      indexPromises.delete(db);
      throw error;
    });
    indexPromises.set(db, pending);
  }
  await pending;
}

function normalizePhone(value) {
  const raw = String(value || '').trim();
  if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 10) digits = `254${digits.slice(1)}`;
  else if (digits.length === 9 && /^[17]/.test(digits)) digits = `254${digits}`;
  return /^254[17]\d{8}$/.test(digits) ? digits : null;
}

function timestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${value.year}${value.month}${value.day}${value.hour}${value.minute}${value.second}`;
}

function callbackUrlIsValid(value) {
  try {
    const url = new URL(String(value || '').trim());
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.hostname.includes('.') &&
      !url.hostname.endsWith('.localhost') &&
      !url.hostname.endsWith('.local') &&
      url.pathname === '/api/mpesa/callback'
    );
  } catch {
    return false;
  }
}

function configView(config) {
  return {
    enabled: config?.enabled === true,
    environment: config?.environment || 'sandbox',
    shortcodeType: config?.shortcode_type || 'paybill',
    businessShortcode: config?.business_shortcode || '',
    callbackUrl: config?.callback_url || '',
    consumerKeyConfigured: Boolean(config?.consumer_key),
    consumerSecretConfigured: Boolean(config?.consumer_secret),
    passkeyConfigured: Boolean(config?.passkey),
  };
}

function assertConfig(config, { enabled = false } = {}) {
  if (!config || !['sandbox', 'production'].includes(config.environment)) {
    fail('Choose Sandbox or Production for the M-Pesa environment.');
  }
  if (!['paybill', 'till'].includes(config.shortcodeType)) {
    fail('Choose Paybill or Till for the shortcode type.');
  }
  if (
    (enabled || config.businessShortcode) &&
    !/^\d{5,7}$/.test(String(config.businessShortcode || ''))
  ) {
    fail('Enter a valid business shortcode.');
  }
  if (
    enabled &&
    (!config.consumerKey ||
      !config.consumerSecret ||
      !config.passkey ||
      !callbackUrlIsValid(config.callbackUrl))
  ) {
    fail(
      'Complete the credentials and use a public HTTPS callback URL ending in /api/mpesa/callback.'
    );
  }
}

function apiOrigin(environment) {
  return environment === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

function credentials(config) {
  return {
    consumerKey: decryptField(config.consumer_key),
    consumerSecret: decryptField(config.consumer_secret),
    passkey: decryptField(config.passkey),
  };
}

async function accessToken(config) {
  const { consumerKey, consumerSecret } = credentials(config);
  try {
    const response = await axios.get(
      `${apiOrigin(config.environment)}/oauth/v1/generate?grant_type=client_credentials`,
      {
        auth: { username: consumerKey, password: consumerSecret },
        timeout: 10000,
        maxRedirects: 0,
      }
    );
    if (typeof response.data?.access_token !== 'string' || !response.data.access_token) {
      fail('Safaricom did not return an access token.', 502);
    }
    return response.data.access_token;
  } catch (error) {
    if (error instanceof MpesaError) throw error;
    console.error('[mpesa] Safaricom authentication request failed.');
    fail('Could not authenticate with Safaricom. Check the credentials and try again.', 502);
  }
}

async function tenant(req) {
  if (!req.db) fail('Shop database is unavailable.', 503);
  const scope = await branchAccess.context(req);
  await ensureIndexes(req.db);
  return scope;
}

async function getConfig(db, scope) {
  return db.collection(CONFIGS).findOne({
    license: scope.license,
    branch_id: scope.branchId,
  });
}

async function readSettings(req) {
  if (
    !branchAccess.allowed(req.user || {}, 'branch', 'write') &&
    !branchAccess.allowed(req.user || {}, 'sales', 'write')
  ) {
    fail('You do not have permission to use M-Pesa here.', 403);
  }
  const scope = await tenant(req);
  return configView(await getConfig(req.db, scope));
}

async function saveSettings(req, input) {
  requireAccess(req, 'branch');
  const scope = await tenant(req);
  const collection = req.db.collection(CONFIGS);
  const existing = await getConfig(req.db, scope);
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    fail('M-Pesa enabled must be true or false.');
  }
  const value = (key, previous, secret = false) => {
    const raw = input[key];
    if (raw === undefined || raw === null || String(raw).trim() === '') return previous;
    if (typeof raw !== 'string') fail(`M-Pesa ${key} must be text.`);
    const text = String(raw).trim();
    return secret ? encryptField(text) : text;
  };
  const config = {
    enabled: input.enabled === undefined ? existing?.enabled === true : input.enabled,
    environment: input.environment ?? existing?.environment ?? 'sandbox',
    shortcodeType: input.shortcodeType ?? existing?.shortcode_type ?? 'paybill',
    businessShortcode: input.businessShortcode ?? existing?.business_shortcode ?? '',
    callbackUrl: input.callbackUrl ?? existing?.callback_url ?? '',
    consumerKey: value('consumerKey', existing?.consumer_key, true),
    consumerSecret: value('consumerSecret', existing?.consumer_secret, true),
    passkey: value('passkey', existing?.passkey, true),
  };
  assertConfig(config, { enabled: config.enabled });

  const now = new Date();
  await collection.updateOne(
    { license: scope.license, branch_id: scope.branchId },
    {
      $set: {
        license: scope.license,
        branch_id: scope.branchId,
        enabled: config.enabled,
        environment: config.environment,
        shortcode_type: config.shortcodeType,
        business_shortcode: config.businessShortcode,
        callback_url: config.callbackUrl,
        consumer_key: config.consumerKey,
        consumer_secret: config.consumerSecret,
        passkey: config.passkey,
        updated_at: now,
        updated_by: ObjectId.isValid(String(req.user?._id || ''))
          ? new ObjectId(String(req.user._id))
          : null,
      },
      $setOnInsert: { created_at: now },
    },
    { upsert: true }
  );
  return configView(await getConfig(req.db, scope));
}

async function testCredentials(req) {
  requireAccess(req, 'branch');
  const scope = await tenant(req);
  const config = await getConfig(req.db, scope);
  if (!config?.consumer_key || !config.consumer_secret) {
    fail('Save the Consumer Key and Consumer Secret before testing.', 422);
  }
  await accessToken(config);
  return { authenticated: true };
}

function mpesaOnlySale(sale) {
  if (
    String(sale.payment_mode || '')
      .trim()
      .toLowerCase() !== 'm-pesa'
  )
    return false;
  const payments = sale.multi_payment;
  if (!payments || typeof payments !== 'object' || Array.isArray(payments)) return true;
  const keys = Object.keys(payments).filter((key) => Number(payments[key]) > 0);
  return keys.length === 0 || (keys.length === 1 && keys[0].trim().toLowerCase() === 'm-pesa');
}

function callbackItems(callback) {
  const items = callback?.Body?.stkCallback?.CallbackMetadata?.Item;
  if (!Array.isArray(items)) return null;
  return Object.fromEntries(
    items.filter((item) => item?.Name).map((item) => [item.Name, item.Value])
  );
}

function externalRequestError() {
  console.error('[mpesa] Safaricom payment request failed.');
  return new MpesaError(
    'Could not confirm the payment request with Safaricom. Check the transaction status before retrying.',
    502
  );
}

async function startStkPush(req, input) {
  requireAccess(req, 'sales');
  const scope = await tenant(req);
  const config = await getConfig(req.db, scope);
  if (!config?.enabled) fail('M-Pesa is not enabled for this branch.', 409);

  const saleId = String(input.saleId || '');
  if (!ObjectId.isValid(saleId)) fail('A valid sale is required.', 400);
  const sale = await req.db.collection('sales').findOne({
    _id: new ObjectId(saleId),
    license: scope.license,
    branch_id: scope.branchId,
  });
  if (!sale) fail('Sale not found for this branch.', 404);
  if (
    sale.payment_status !== 'Unpaid' ||
    !mpesaOnlySale(sale) ||
    ['Hold', 'KOT'].includes(String(sale.sale_process || ''))
  ) {
    fail('Only an unpaid M-Pesa sale can start an M-Pesa payment.', 409);
  }
  if (currencyPolicy(scope.branch).currencyCode !== 'KES') {
    fail('M-Pesa payments require the branch currency to be KES.', 422);
  }
  const salePendingAmount = Number(sale.payment_pending);
  if (!Number.isSafeInteger(salePendingAmount) || salePendingAmount <= 0) {
    fail('M-Pesa requires a positive whole-number KES balance.', 422);
  }
  const amount = salePendingAmount;
  const phone = normalizePhone(sale.customer_phone);
  if (!phone) fail('Enter a valid Kenyan customer phone number before saving the sale.', 422);

  const cfg = {
    environment: config.environment,
    shortcodeType: config.shortcode_type,
    businessShortcode: config.business_shortcode,
    callbackUrl: config.callback_url,
    ...credentials(config),
  };
  assertConfig(cfg, { enabled: true });

  const transactions = req.db.collection(TRANSACTIONS);
  const active = await transactions.findOne({
    license: scope.license,
    branch_id: scope.branchId,
    active_sale_id: sale._id.toString(),
  });
  if (active) {
    return {
      transactionId: active._id.toString(),
      state: active.state,
      message: 'An M-Pesa payment request for this sale is already active.',
    };
  }

  const now = new Date();
  const attempt = {
    license: scope.license,
    branch_id: scope.branchId,
    sale_id: sale._id,
    active_sale_id: sale._id.toString(),
    request_id: crypto.randomUUID(),
    state: 'initiating',
    amount,
    sale_pending_amount: salePendingAmount,
    phone,
    environment: config.environment,
    provider_config: {
      environment: config.environment,
      business_shortcode: config.business_shortcode,
      consumer_key: encryptField(cfg.consumerKey),
      consumer_secret: encryptField(cfg.consumerSecret),
      passkey: encryptField(cfg.passkey),
    },
    created_at: now,
    updated_at: now,
  };
  let inserted;
  try {
    inserted = await transactions.insertOne(attempt);
  } catch (error) {
    if (error.code === 11000) {
      const current = await transactions.findOne({
        license: scope.license,
        branch_id: scope.branchId,
        active_sale_id: sale._id.toString(),
      });
      if (current) {
        return {
          transactionId: current._id.toString(),
          state: current.state,
          message: 'An M-Pesa payment request for this sale is already active.',
        };
      }
    }
    throw error;
  }

  const stamp = timestamp();
  const password = Buffer.from(`${cfg.businessShortcode}${cfg.passkey}${stamp}`).toString('base64');
  const request = {
    BusinessShortCode: cfg.businessShortcode,
    Password: password,
    Timestamp: stamp,
    TransactionType:
      cfg.shortcodeType === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
    Amount: amount,
    PartyA: phone,
    PartyB: cfg.businessShortcode,
    PhoneNumber: phone,
    CallBackURL: cfg.callbackUrl,
    AccountReference: String(sale.sales_id || sale.sale_number || sale._id).slice(0, 12),
    TransactionDesc: 'Cloudstack POS sale',
  };

  let response;
  try {
    const token = await accessToken(config);
    response = await axios.post(
      `${apiOrigin(config.environment)}/mpesa/stkpush/v1/processrequest`,
      request,
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        timeout: 15000,
        maxRedirects: 0,
      }
    );
  } catch (error) {
    await transactions.updateOne(
      { _id: inserted.insertedId, state: 'initiating' },
      { $set: { state: 'unknown', updated_at: new Date() } }
    );
    if (error instanceof MpesaError) throw error;
    throw externalRequestError();
  }

  const result = response.data || {};
  if (
    String(result.ResponseCode) !== '0' ||
    typeof result.CheckoutRequestID !== 'string' ||
    typeof result.MerchantRequestID !== 'string'
  ) {
    await transactions.updateOne(
      { _id: inserted.insertedId, state: 'initiating' },
      {
        $set: { state: 'failed', updated_at: new Date() },
        $unset: { active_sale_id: '' },
      }
    );
    fail('Safaricom did not accept the M-Pesa payment request.', 502);
  }

  await transactions.updateOne(
    { _id: inserted.insertedId, state: 'initiating' },
    {
      $set: {
        state: 'pending',
        checkout_request_id: result.CheckoutRequestID,
        merchant_request_id: result.MerchantRequestID,
        updated_at: new Date(),
      },
    }
  );
  return {
    transactionId: inserted.insertedId.toString(),
    state: 'pending',
    message: 'M-Pesa request sent. Ask the customer to approve it on their phone.',
  };
}

async function settleVerifiedTransaction(db, transaction, config, providerResult) {
  if (String(providerResult?.ResultCode) !== '0' || transaction.state !== 'callback_received') {
    return transaction;
  }
  const sales = db.collection('sales');
  const sale = await sales.findOne({
    _id: transaction.sale_id,
    license: transaction.license,
    branch_id: transaction.branch_id,
  });
  if (!sale) {
    await db
      .collection(TRANSACTIONS)
      .updateOne(
        { _id: transaction._id, state: 'callback_received' },
        { $set: { state: 'review_required', updated_at: new Date() } }
      );
    return { ...transaction, state: 'review_required' };
  }

  if (sale.payment_status === 'Paid' && sale.mpesa_receipt === transaction.receipt_number) {
    await db.collection(TRANSACTIONS).updateOne(
      { _id: transaction._id },
      {
        $set: { state: 'settled', updated_at: new Date() },
        $unset: { active_sale_id: '' },
      }
    );
    return { ...transaction, state: 'settled' };
  }

  const branch = await db.collection('branches').findOne({
    _id: transaction.branch_id,
    license: transaction.license,
  });
  const valid =
    branch &&
    currencyPolicy(branch).currencyCode === 'KES' &&
    sale.payment_status === 'Unpaid' &&
    mpesaOnlySale(sale) &&
    Number(sale.payment_pending) === transaction.sale_pending_amount &&
    transaction.sale_pending_amount === transaction.amount;
  if (!valid) {
    await db
      .collection(TRANSACTIONS)
      .updateOne(
        { _id: transaction._id, state: 'callback_received' },
        { $set: { state: 'review_required', updated_at: new Date() } }
      );
    return { ...transaction, state: 'review_required' };
  }

  const updated = await sales.updateOne(
    {
      _id: sale._id,
      license: transaction.license,
      branch_id: transaction.branch_id,
      payment_status: 'Unpaid',
      payment_pending: sale.payment_pending,
    },
    {
      $set: {
        payment_status: 'Paid',
        payment_pending: 0,
        paid_amount: transaction.amount,
        balance: 0,
        payment_mode: 'M-Pesa',
        multi_payment: { 'M-Pesa': transaction.amount },
        mpesa_receipt: transaction.receipt_number,
        mpesa_checkout_request_id: transaction.checkout_request_id,
        payment_description: `M-Pesa receipt ${transaction.receipt_number}`,
        updated_at: new Date(),
      },
    }
  );
  if (updated.modifiedCount !== 1) {
    const latest = await sales.findOne({
      _id: sale._id,
      license: transaction.license,
      branch_id: transaction.branch_id,
    });
    if (latest?.payment_status !== 'Paid' || latest.mpesa_receipt !== transaction.receipt_number) {
      await db
        .collection(TRANSACTIONS)
        .updateOne(
          { _id: transaction._id, state: 'callback_received' },
          { $set: { state: 'review_required', updated_at: new Date() } }
        );
      return { ...transaction, state: 'review_required' };
    }
  }

  await db.collection('cashregister').updateOne(
    {
      license: transaction.license,
      branch_id: transaction.branch_id,
      'register_sales.sale_id': sale._id,
    },
    {
      $set: {
        'register_sales.$.register_paymentmode': 'M-Pesa',
        'register_sales.$.multi_payment': { 'M-Pesa': transaction.amount },
      },
    }
  );
  await db.collection(TRANSACTIONS).updateOne(
    { _id: transaction._id, state: 'callback_received' },
    {
      $set: { state: 'settled', updated_at: new Date() },
      $unset: { active_sale_id: '' },
    }
  );
  return { ...transaction, state: 'settled' };
}

async function queryProvider(config, transaction) {
  const providerConfig = transaction.provider_config || config;
  const token = await accessToken(providerConfig);
  const stamp = timestamp();
  const { passkey } = credentials(providerConfig);
  const password = Buffer.from(`${providerConfig.business_shortcode}${passkey}${stamp}`).toString(
    'base64'
  );
  const response = await axios.post(
    `${apiOrigin(providerConfig.environment)}/mpesa/stkpushquery/v1/query`,
    {
      BusinessShortCode: providerConfig.business_shortcode,
      Password: password,
      Timestamp: stamp,
      CheckoutRequestID: transaction.checkout_request_id,
    },
    {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 10000,
      maxRedirects: 0,
    }
  );
  return response.data || {};
}

async function refreshTransaction(db, transaction, config) {
  if (
    !transaction.checkout_request_id ||
    !['pending', 'awaiting_callback', 'callback_received'].includes(transaction.state)
  ) {
    return transaction;
  }
  const lastQuery = transaction.last_query_at && new Date(transaction.last_query_at).getTime();
  if (lastQuery && Date.now() - lastQuery < 15000) return transaction;
  await db
    .collection(TRANSACTIONS)
    .updateOne(
      { _id: transaction._id, state: transaction.state },
      { $set: { last_query_at: new Date(), updated_at: new Date() } }
    );

  let result;
  try {
    result = await queryProvider(config, transaction);
  } catch {
    console.error('[mpesa] Safaricom transaction status query failed.');
    return transaction;
  }
  if (String(result.ResponseCode) !== '0' || result.ResultCode === undefined) return transaction;

  if (String(result.ResultCode) !== '0') {
    if (transaction.state === 'callback_received') return transaction;
    await db.collection(TRANSACTIONS).updateOne(
      { _id: transaction._id, state: transaction.state },
      {
        $set: { state: 'failed', updated_at: new Date() },
        $unset: { active_sale_id: '' },
      }
    );
    return { ...transaction, state: 'failed' };
  }
  if (transaction.state === 'callback_received') {
    return settleVerifiedTransaction(db, transaction, config, result);
  }
  await db
    .collection(TRANSACTIONS)
    .updateOne(
      { _id: transaction._id, state: transaction.state },
      { $set: { state: 'awaiting_callback', updated_at: new Date() } }
    );
  return { ...transaction, state: 'awaiting_callback' };
}

async function receiveCallback(req) {
  if (!req.db) fail('Shop database is unavailable.', 503);
  await ensureIndexes(req.db);
  const callback = req.body?.Body?.stkCallback;
  const checkoutId = String(callback?.CheckoutRequestID || '');
  if (!checkoutId || checkoutId.length > 128) fail('Invalid M-Pesa callback.', 400);

  const transactions = req.db.collection(TRANSACTIONS);
  let transaction = await transactions.findOne({ checkout_request_id: checkoutId });
  if (!transaction) fail('M-Pesa transaction not found.', 404);
  if (transaction.state === 'settled' || transaction.state === 'failed') {
    return { accepted: true };
  }
  if (String(callback.MerchantRequestID || '') !== transaction.merchant_request_id) {
    fail('M-Pesa callback did not match the payment request.', 400);
  }

  const config = await req.db.collection(CONFIGS).findOne({
    license: transaction.license,
    branch_id: transaction.branch_id,
  });
  const providerConfig = config || transaction.provider_config;
  if (!providerConfig) fail('M-Pesa configuration is unavailable for this payment.', 503);

  let providerResult;
  try {
    providerResult = await queryProvider(providerConfig, transaction);
  } catch {
    console.error('[mpesa] Safaricom callback verification failed.');
    return { accepted: true };
  }
  if (String(providerResult.ResponseCode) !== '0' || providerResult.ResultCode === undefined) {
    return { accepted: true };
  }

  const callbackSucceeded = String(callback.ResultCode) === '0';
  const providerSucceeded = String(providerResult.ResultCode) === '0';
  if (!providerSucceeded) {
    if (callbackSucceeded) {
      await transactions.updateOne(
        { _id: transaction._id, state: { $in: ACTIVE_STATES } },
        { $set: { state: 'review_required', updated_at: new Date() } }
      );
    } else {
      await transactions.updateOne(
        { _id: transaction._id, state: { $in: ACTIVE_STATES } },
        {
          $set: { state: 'failed', updated_at: new Date() },
          $unset: { active_sale_id: '' },
        }
      );
    }
    return { accepted: true };
  }
  if (!callbackSucceeded) return { accepted: true };

  const items = callbackItems(req.body);
  const phone = normalizePhone(items?.PhoneNumber);
  const amount = Number(items?.Amount);
  const receipt = String(items?.MpesaReceiptNumber || '').trim();
  if (
    amount !== transaction.amount ||
    phone !== transaction.phone ||
    !/^[A-Z0-9]{8,12}$/.test(receipt)
  ) {
    await transactions.updateOne(
      { _id: transaction._id, state: { $in: ACTIVE_STATES } },
      { $set: { state: 'review_required', updated_at: new Date() } }
    );
    return { accepted: true };
  }

  await transactions.updateOne(
    { _id: transaction._id, state: { $in: ACTIVE_STATES } },
    {
      $set: {
        state: 'callback_received',
        receipt_number: receipt,
        callback_received_at: new Date(),
        updated_at: new Date(),
      },
    }
  );
  transaction = await transactions.findOne({ _id: transaction._id });
  await settleVerifiedTransaction(req.db, transaction, providerConfig, providerResult);
  return { accepted: true };
}

async function paymentStatus(req, transactionId) {
  requireAccess(req, 'sales');
  const scope = await tenant(req);
  if (!ObjectId.isValid(String(transactionId || ''))) fail('Invalid M-Pesa transaction.', 400);
  const transactions = req.db.collection(TRANSACTIONS);
  let transaction = await transactions.findOne({
    _id: new ObjectId(String(transactionId)),
    license: scope.license,
    branch_id: scope.branchId,
  });
  if (!transaction) fail('M-Pesa transaction not found for this branch.', 404);
  const config = (await getConfig(req.db, scope)) || transaction.provider_config;
  if (config) transaction = await refreshTransaction(req.db, transaction, config);
  return {
    transactionId: transaction._id.toString(),
    saleId: transaction.sale_id.toString(),
    state: transaction.state,
    message:
      {
        pending: 'Waiting for the customer to approve the M-Pesa request.',
        awaiting_callback:
          'Safaricom reports payment received; waiting for its callback before marking the sale paid.',
        callback_received: 'Payment received; verifying with Safaricom.',
        settled: 'M-Pesa payment verified.',
        failed: 'M-Pesa payment was not completed. The sale remains unpaid.',
        unknown:
          'Safaricom did not confirm whether the request was sent. Check its status before retrying.',
        review_required:
          'M-Pesa could not be matched to this sale. The sale remains unpaid; contact an administrator.',
        initiating: 'Starting the M-Pesa request.',
      }[transaction.state] || 'M-Pesa payment status is unavailable.',
  };
}

module.exports = {
  MpesaError,
  normalizePhone,
  timestamp,
  callbackUrlIsValid,
  configView,
  assertConfig,
  readSettings,
  saveSettings,
  testCredentials,
  startStkPush,
  receiveCallback,
  paymentStatus,
};
