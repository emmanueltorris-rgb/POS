'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { protect } = require('../middleware/auth');
const mpesa = require('../services/mpesa.service');

const router = express.Router();
const callbackLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});
const requestLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

function respondError(res, error) {
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status === 500) console.error('[mpesa] Request failed.');
  return res.status(status).json({
    type: 'error',
    message:
      status === 500
        ? 'M-Pesa request failed. Please retry or contact an administrator.'
        : error.message,
    data: null,
  });
}

router.post('/callback', callbackLimit, async (req, res) => {
  try {
    await mpesa.receiveCallback(req);
    return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    return respondError(res, error);
  }
});

router.use(protect);

router.get('/settings', async (req, res) => {
  try {
    return res.json({ type: 'success', data: await mpesa.readSettings(req) });
  } catch (error) {
    return respondError(res, error);
  }
});

router.put('/settings', requestLimit, async (req, res) => {
  try {
    return res.json({ type: 'success', data: await mpesa.saveSettings(req, req.body || {}) });
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/test', requestLimit, async (req, res) => {
  try {
    return res.json({ type: 'success', data: await mpesa.testCredentials(req) });
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/stkpush/v1/processrequest', requestLimit, async (req, res) => {
  try {
    return res.json({
      type: 'success',
      data: await mpesa.startStkPush(req, req.body || {}),
    });
  } catch (error) {
    return respondError(res, error);
  }
});

router.get('/status/:id', async (req, res) => {
  try {
    return res.json({
      type: 'success',
      data: await mpesa.paymentStatus(req, req.params.id),
    });
  } catch (error) {
    return respondError(res, error);
  }
});

module.exports = router;
