'use strict';

const { ObjectId } = require('mongodb');
const axios = require('axios');
const mpesa = require('../../../src/services/mpesa.service');

jest.mock('axios', () => ({
  get: jest.fn(),
  post: jest.fn(),
}));

function sameValue(actual, expected) {
  if (actual instanceof ObjectId || expected instanceof ObjectId) {
    return String(actual) === String(expected);
  }
  return actual === expected;
}

function matches(document, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = document[key];
    if (expected && typeof expected === 'object' && !(expected instanceof ObjectId)) {
      if (Array.isArray(expected.$in)) return expected.$in.includes(actual);
    }
    return sameValue(actual, expected);
  });
}

function makeDb(seed = {}) {
  const rows = new Map(Object.entries(seed).map(([name, values]) => [name, values.slice()]));
  return {
    rows,
    collection(name) {
      const collectionRows = rows.get(name) || [];
      rows.set(name, collectionRows);
      return {
        createIndex: jest.fn().mockResolvedValue('index'),
        findOne: jest.fn(
          async (filter) => collectionRows.find((row) => matches(row, filter)) || null
        ),
        insertOne: jest.fn(async (value) => {
          const row = { ...value, _id: value._id || new ObjectId() };
          collectionRows.push(row);
          return { insertedId: row._id };
        }),
        updateOne: jest.fn(async (filter, update, options = {}) => {
          let row = collectionRows.find((item) => matches(item, filter));
          if (!row && options.upsert) {
            row = {
              ...filter,
              ...(update.$setOnInsert || {}),
              _id: new ObjectId(),
            };
            collectionRows.push(row);
          }
          if (!row) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(row, update.$set || {});
          for (const key of Object.keys(update.$unset || {})) delete row[key];
          return { matchedCount: 1, modifiedCount: 1 };
        }),
      };
    },
  };
}

function request(db, branchId, licenseId, user = { usertype: 'admin', _id: new ObjectId() }) {
  return {
    db,
    user,
    tenantContext: { branchId, licenseId },
  };
}

describe('M-Pesa payment service', () => {
  let originalEncryptionKey;

  beforeEach(() => {
    originalEncryptionKey = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = 'test-encryption-key-for-mpesa';
    axios.get.mockReset();
    axios.post.mockReset();
  });

  afterEach(() => {
    if (originalEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalEncryptionKey;
  });

  test.each([
    ['0712345678', '254712345678'],
    ['0112345678', '254112345678'],
    ['+254 712 345 678', '254712345678'],
    ['712345678', '254712345678'],
    ['12345678', null],
    ['2547123456789', null],
    ['+25471234567x', null],
  ])('normalizes Kenya phone %s', (input, expected) => {
    expect(mpesa.normalizePhone(input)).toBe(expected);
  });

  test('requires a public HTTPS callback endpoint and masks encrypted credentials', () => {
    expect(mpesa.callbackUrlIsValid('https://pos.example.com/api/mpesa/callback')).toBe(true);
    expect(mpesa.callbackUrlIsValid('http://pos.example.com/api/mpesa/callback')).toBe(false);
    expect(mpesa.callbackUrlIsValid('https://localhost/api/mpesa/callback')).toBe(false);
    expect(mpesa.callbackUrlIsValid('https://pos.example.com/other')).toBe(false);

    const view = mpesa.configView({
      enabled: true,
      consumer_key: 'enc:v1:encrypted',
      consumer_secret: 'enc:v1:encrypted',
      passkey: 'enc:v1:encrypted',
    });
    expect(view).toMatchObject({
      enabled: true,
      consumerKeyConfigured: true,
      consumerSecretConfigured: true,
      passkeyConfigured: true,
    });
    expect(view).not.toHaveProperty('consumer_key');
    expect(view).not.toHaveProperty('consumerKey');
  });

  test('defaults M-Pesa off and preserves its saved opt-in on partial updates', async () => {
    const branchId = new ObjectId();
    const licenseId = new ObjectId();
    const db = makeDb({ branches: [{ _id: branchId, license: licenseId }] });
    const req = request(db, branchId, licenseId);

    expect(await mpesa.saveSettings(req, {})).toMatchObject({ enabled: false });
    const enabled = await mpesa.saveSettings(req, {
      enabled: true,
      environment: 'sandbox',
      shortcodeType: 'paybill',
      businessShortcode: '174379',
      consumerKey: 'consumer-key',
      consumerSecret: 'consumer-secret',
      passkey: 'test-passkey',
      callbackUrl: 'https://pos.example.com/api/mpesa/callback',
    });
    expect(enabled).toMatchObject({ enabled: true });
    expect(await mpesa.saveSettings(req, { environment: 'production' })).toMatchObject({
      enabled: true,
      environment: 'production',
    });
  });

  test('encrypts credentials, starts one STK request and settles only after verified callback', async () => {
    const branchId = new ObjectId();
    const licenseId = new ObjectId();
    const saleId = new ObjectId();
    const branch = { _id: branchId, license: licenseId, currency: 'KES' };
    const sale = {
      _id: saleId,
      license: licenseId,
      branch_id: branchId,
      sale_process: 'Add',
      payment_status: 'Unpaid',
      payment_pending: 125,
      payment_mode: 'M-Pesa',
      multi_payment: { 'M-Pesa': 125 },
      customer_phone: '0712345678',
      sales_id: 'CLOUD-123',
    };
    const db = makeDb({ branches: [branch], sales: [sale], cashregister: [] });
    const req = request(db, branchId, licenseId);

    const config = await mpesa.saveSettings(req, {
      enabled: true,
      environment: 'sandbox',
      shortcodeType: 'paybill',
      businessShortcode: '174379',
      consumerKey: 'consumer-key',
      consumerSecret: 'consumer-secret',
      passkey: 'test-passkey',
      callbackUrl: 'https://pos.example.com/api/mpesa/callback',
    });
    const savedConfig = db.rows.get('mpesa_configs')[0];
    expect(savedConfig.consumer_key).toMatch(/^enc:v1:/);
    expect(savedConfig.consumer_secret).toMatch(/^enc:v1:/);
    expect(savedConfig.passkey).toMatch(/^enc:v1:/);
    expect(savedConfig.provider_config).toBeUndefined();
    expect(config).not.toHaveProperty('consumerKey');
    expect(config.consumerKeyConfigured).toBe(true);

    axios.get.mockResolvedValue({ data: { access_token: 'test-token' } });
    axios.post
      .mockResolvedValueOnce({
        data: {
          ResponseCode: '0',
          CheckoutRequestID: 'ws_CO_123',
          MerchantRequestID: 'merchant_123',
        },
      })
      .mockResolvedValueOnce({ data: { ResponseCode: '0', ResultCode: '0' } });

    const started = await mpesa.startStkPush(req, { saleId: saleId.toString() });
    expect(started.state).toBe('pending');
    expect(db.rows.get('mpesa_transactions')[0].provider_config.consumer_secret).toMatch(
      /^enc:v1:/
    );
    expect(axios.post.mock.calls[0][0]).toBe(
      'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
    );
    expect(axios.post.mock.calls[0][1]).toMatchObject({
      Amount: 125,
      PartyA: '254712345678',
      PartyB: '174379',
      PhoneNumber: '254712345678',
      TransactionType: 'CustomerPayBillOnline',
    });

    await mpesa.saveSettings(req, { environment: 'production' });
    await mpesa.receiveCallback({
      db,
      body: {
        Body: {
          stkCallback: {
            CheckoutRequestID: 'ws_CO_123',
            MerchantRequestID: 'merchant_123',
            ResultCode: 0,
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: 125 },
                { Name: 'PhoneNumber', Value: 254712345678 },
                { Name: 'MpesaReceiptNumber', Value: 'QJK1234567' },
              ],
            },
          },
        },
      },
    });

    expect(sale).toMatchObject({
      payment_status: 'Paid',
      payment_pending: 0,
      paid_amount: 125,
      balance: 0,
      payment_mode: 'M-Pesa',
      mpesa_receipt: 'QJK1234567',
    });
    expect(db.rows.get('mpesa_transactions')[0].state).toBe('settled');
    expect(axios.post.mock.calls[1][0]).toBe(
      'https://sandbox.safaricom.co.ke/mpesa/stkpushquery/v1/query'
    );
  });

  test('does not round a fractional sale balance into an M-Pesa charge', async () => {
    const branchId = new ObjectId();
    const licenseId = new ObjectId();
    const saleId = new ObjectId();
    const branch = { _id: branchId, license: licenseId, currency: 'KES' };
    const sale = {
      _id: saleId,
      license: licenseId,
      branch_id: branchId,
      sale_process: 'Add',
      payment_status: 'Unpaid',
      payment_pending: 125.49,
      payment_mode: 'M-Pesa',
      multi_payment: { 'M-Pesa': 125.49 },
      customer_phone: '0712345678',
    };
    const db = makeDb({ branches: [branch], sales: [sale] });
    const req = request(db, branchId, licenseId);
    await mpesa.saveSettings(req, {
      enabled: true,
      environment: 'sandbox',
      shortcodeType: 'paybill',
      businessShortcode: '174379',
      consumerKey: 'consumer-key',
      consumerSecret: 'consumer-secret',
      passkey: 'test-passkey',
      callbackUrl: 'https://pos.example.com/api/mpesa/callback',
    });

    await expect(mpesa.startStkPush(req, { saleId: saleId.toString() })).rejects.toMatchObject({
      status: 422,
      message: 'M-Pesa requires a positive whole-number KES balance.',
    });
    expect(db.rows.get('mpesa_transactions')).toEqual([]);
  });

  test('rejects callback metadata that does not match the saved payment request', async () => {
    const branchId = new ObjectId();
    const licenseId = new ObjectId();
    const db = makeDb({
      mpesa_transactions: [
        {
          _id: new ObjectId(),
          license: licenseId,
          branch_id: branchId,
          sale_id: new ObjectId(),
          active_sale_id: 'sale',
          state: 'pending',
          amount: 125,
          phone: '254712345678',
          checkout_request_id: 'checkout_1',
          merchant_request_id: 'merchant_1',
          provider_config: {
            environment: 'sandbox',
            business_shortcode: '174379',
            consumer_key: 'consumer-key',
            consumer_secret: 'consumer-secret',
            passkey: 'test-passkey',
          },
        },
      ],
    });
    axios.get.mockResolvedValue({ data: { access_token: 'test-token' } });
    axios.post.mockResolvedValue({ data: { ResponseCode: '0', ResultCode: '0' } });
    await mpesa.receiveCallback({
      db,
      body: {
        Body: {
          stkCallback: {
            CheckoutRequestID: 'checkout_1',
            MerchantRequestID: 'merchant_1',
            ResultCode: 0,
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: 124 },
                { Name: 'PhoneNumber', Value: 254712345678 },
                { Name: 'MpesaReceiptNumber', Value: 'QJK1234567' },
              ],
            },
          },
        },
      },
    });
    expect(db.rows.get('mpesa_transactions')[0].state).toBe('review_required');
  });

  test('does not trust an unverified failure callback to release an active sale', async () => {
    const branchId = new ObjectId();
    const licenseId = new ObjectId();
    const activeSaleId = new ObjectId().toString();
    const transaction = {
      _id: new ObjectId(),
      license: licenseId,
      branch_id: branchId,
      sale_id: new ObjectId(),
      active_sale_id: activeSaleId,
      state: 'pending',
      amount: 125,
      phone: '254712345678',
      checkout_request_id: 'checkout_failure',
      merchant_request_id: 'merchant_failure',
      provider_config: {
        environment: 'sandbox',
        business_shortcode: '174379',
        consumer_key: 'consumer-key',
        consumer_secret: 'consumer-secret',
        passkey: 'test-passkey',
      },
    };
    const db = makeDb({ mpesa_transactions: [transaction] });
    axios.get.mockResolvedValue({ data: { access_token: 'test-token' } });
    axios.post.mockResolvedValue({ data: { ResponseCode: '0', ResultCode: '0' } });

    await mpesa.receiveCallback({
      db,
      body: {
        Body: {
          stkCallback: {
            CheckoutRequestID: 'checkout_failure',
            MerchantRequestID: 'merchant_failure',
            ResultCode: 1032,
          },
        },
      },
    });

    expect(transaction).toMatchObject({ state: 'pending', active_sale_id: activeSaleId });
  });

  test('can check an in-flight payment after the branch configuration changes', async () => {
    const branchId = new ObjectId();
    const licenseId = new ObjectId();
    const transactionId = new ObjectId();
    const transaction = {
      _id: transactionId,
      license: licenseId,
      branch_id: branchId,
      sale_id: new ObjectId(),
      active_sale_id: new ObjectId().toString(),
      state: 'pending',
      amount: 125,
      phone: '254712345678',
      checkout_request_id: 'checkout_status',
      provider_config: {
        environment: 'sandbox',
        business_shortcode: '174379',
        consumer_key: 'consumer-key',
        consumer_secret: 'consumer-secret',
        passkey: 'test-passkey',
      },
    };
    const db = makeDb({
      branches: [{ _id: branchId, license: licenseId }],
      mpesa_transactions: [transaction],
    });
    const req = request(db, branchId, licenseId);
    axios.get.mockResolvedValue({ data: { access_token: 'test-token' } });
    axios.post.mockResolvedValue({ data: { ResponseCode: '0', ResultCode: '0' } });

    await expect(mpesa.paymentStatus(req, transactionId.toString())).resolves.toMatchObject({
      state: 'awaiting_callback',
    });
    expect(axios.post.mock.calls[0][0]).toBe(
      'https://sandbox.safaricom.co.ke/mpesa/stkpushquery/v1/query'
    );
  });

  test('refuses settings access without branch or sales write permission', async () => {
    const req = request(new Object(), new ObjectId(), new ObjectId(), {
      usertype: 'cashier',
      access: { sales: { read: true }, branch: { read: true } },
    });
    await expect(mpesa.readSettings(req)).rejects.toMatchObject({ status: 403 });
  });
});
