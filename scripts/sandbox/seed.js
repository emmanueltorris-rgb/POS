#!/usr/bin/env node
'use strict';

/*
 * Prepare non-user demo business data for an already-installed develop sandbox.
 *
 * An empty sandbox is barely better than no sandbox: whoever arrives has to
 * walk the setup wizard before they can look at the thing they came to look
 * at, and most will not bother. This may prepare business data for an
 * existing shop, but never creates users or credentials. Create the owner
 * explicitly through setup.
 *
 * Run on the sandbox:
 *   node seed.js            add sandbox-only business data to an existing shop
 *
 * An empty database is left empty: this seeder never calls /api/install/add.
 */

const path = require('path');
const fs = require('fs');

const API = process.env.SEED_API || 'http://127.0.0.1:3000';
const APP_DIR = process.env.SEED_APP_DIR || path.join(process.env.HOME || '/home/ubuntu', 'posnic-develop');
const ENV_FILE = path.join(APP_DIR, 'api', '.env');
const say = (m) => console.log('  ' + m);
const die = (m) => { console.error('\n  ' + m + '\n'); process.exit(1); };

function envValue(key) {
  try {
    const m = new RegExp('^' + key + '=(.*)$', 'm').exec(fs.readFileSync(ENV_FILE, 'utf8'));
    return m ? m[1].trim() : null;
  } catch (e) { return null; }
}

async function waitForApi() {
  for (let i = 1; i <= 30; i += 1) {
    try {
      const r = await fetch(API + '/public/login.html', { signal: AbortSignal.timeout(5000) });
      if (r.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  die('the API never came up at ' + API);
}

async function main() {
  say('waiting for the API');
  await waitForApi();

  const { MongoClient } = require(path.join(APP_DIR, 'api', 'node_modules', 'mongodb'));
  const uri = envValue('MONGODB_URI') || 'mongodb://127.0.0.1:27017/PosnicDevelop';
  const client = await MongoClient.connect(uri);
  const db = client.db();

  const branchCount = await db.collection('branches').countDocuments({});
  if (!branchCount) {
    say('no installed shop; leaving the database empty and creating no users');
    await client.close();
    return;
  }
  say(`found installed shop (${branchCount} branch(es)); no user accounts will be created`);

  /* ---- a history to test reports against -------------------------------- */

  /*
   * The installer's own demo activity is wrapped in a try/catch that
   * deliberately swallows failures - "a shop with products and no sample sales
   * is a working shop" - and on this box it produced nothing without saying
   * why. For a dev server that is not good enough: reports, returns and the
   * dashboard all read as empty, so the screens most worth testing show
   * nothing at all.
   *
   * So the sales are built here, from the same module the demo shops use.
   * Dated into the past on purpose, which is that module's whole point: a
   * shop's takings must be its own from the first sale it rings up.
   */
  const salesCol = db.collection('sales');
  if (await salesCol.countDocuments({}) === 0) {
    const demoSeed = require(path.join(APP_DIR, 'api', 'src', 'services', 'demo-seed.js'));
    const items = await db.collection('items').find({}).toArray();
    const branchDoc = await db.collection('branches').findOne({});
    const customers = await db.collection('customers').find({}).toArray();
    const suppliers = await db.collection('suppliers').find({}).toArray();

    if (items.length && branchDoc) {
      const branch = { branch_id: branchDoc._id, branch_name: branchDoc.branch_name };
      const pack = items[0].demo_pack || 'develop-sandbox';
      const now = new Date();
      const common = { items, branch, pack, now };

      const sales = demoSeed.buildSales({
        ...common, customers, customer: customers[0], userName: 'Sandbox',
      });
      if (sales.length) await salesCol.insertMany(sales);

      if (suppliers.length) {
        const purchases = demoSeed.buildPurchases({ ...common, suppliers });
        if (purchases.length) await db.collection('receivings').insertMany(purchases);
      }

      const quotes = demoSeed.buildQuotes(common);
      if (quotes.length) await db.collection('quotations').insertMany(quotes).catch(() => {});

      say(`history: ${sales.length} sale(s), and purchases and quotes where the data allowed`);
    }
  }

  /* ---- the ordering page, which is most of what this box is for --------
   *
   * seed.js has never done this, so a sandbox rebuilt from scratch came up
   * with no store address: /online-ordering answered "none_configured" and
   * every QR link 404'd. It went unnoticed because the nightly reset usually
   * RESTORES a snapshot, where the address was already set by hand.
   *
   * The address is FIXED rather than generated. It is printed in QR codes,
   * pasted into messages and typed into phones, and one that changes on
   * every rebuild breaks every one of them - which is exactly what happened
   * when it went ABC123, then FJ5AF, then ABC.
   */
  const STORE_ADDRESS = process.env.SEED_STORE_ADDRESS || 'ABC';
  {
    const branches = db.collection('branches');
    const shop = await branches.findOne({});
    if (shop && !(shop.online_ordering && shop.online_ordering.store_id)) {
      const onlineOrdering = require(
        path.join(APP_DIR, 'api', 'src', 'utils', 'online-ordering.js')
      );
      await branches.updateOne(
        { _id: shop._id },
        {
          $set: {
            online_ordering: {
              ...onlineOrdering.defaultConfig(),
              store_id: STORE_ADDRESS,
              branch_id: shop._id,
            },
          },
        }
      );
      say('online ordering: on, at /order/' + STORE_ADDRESS);
    } else if (shop) {
      say('online ordering: already at /order/' + shop.online_ordering.store_id);
    }
  }

  /* ---- what is actually in there --------------------------------------- */

  const counts = {};
  for (const c of ['items', 'customers', 'suppliers', 'sales', 'receivings', 'users', 'branches']) {
    counts[c] = await db.collection(c).countDocuments({}).catch(() => 0);
  }
  say('contents: ' + Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', '));

  if (!counts.items) {
    say('note: this shop has no items to use for sample history');
  }

  await client.close();
}

main().catch((e) => die(e.stack || e.message));
