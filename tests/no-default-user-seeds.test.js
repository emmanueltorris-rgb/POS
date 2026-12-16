'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

test('local development startup does not install a shop or create a login', () => {
  const localDev = read('api', 'scripts', 'local-dev.js');
  assert.doesNotMatch(localDev, /\/api\/install\/add|register_user(?:name|email|password)/);
  assert.doesNotMatch(localDev, /local@|Local@|installed\.marker/);
});

test('sandbox seeding never creates users or writes demo credentials', () => {
  const seed = read('scripts', 'sandbox', 'seed.js');
  const nginx = read('scripts', 'sandbox', 'nginx-develop.conf');
  assert.doesNotMatch(seed, /fetch\(API\s*\+\s*['"]\/api\/install\/add|users\.insert(?:One|Many)|register_user(?:name|email|password)/);
  assert.doesNotMatch(seed, /demo-users\.json|Develop@|@develop\.posnic\.io/);
  assert.doesNotMatch(nginx, /Demo logins|Develop@|@develop\.posnic\.io|sub_filter '<form id="login_form"'/);
});

test('sandbox reset deletes user records restored from snapshots', () => {
  const reset = read('scripts', 'sandbox', 'reset.sh');
  assert.match(reset, /getCollection\("users"\)\.deleteMany\(\{\}\)/);
});

test('login starts in signup mode with no offline-recovery login entry', () => {
  const login = read('frontend', 'login.html');
  const auth = read('frontend', 'static', 'script', 'js', 'core', 'supabase-auth.js');
  const recovery = read('frontend', 'static', 'script', 'js', 'core', 'offline-recovery.js');
  assert.match(login, /id="auth_mode_signup"[^>]*active[^>]*aria-pressed="true"/);
  assert.doesNotMatch(login, /id="offline_recovery_(?:login|open|email_help)"/);
  assert.match(auth, /setMode\('signup'\)/);
  assert.doesNotMatch(auth, /data:\s*\{[^}]*role:\s*['"](?:admin|super_admin)['"]/);
  assert.doesNotMatch(recovery, /offline_recovery_login|offline_recovery_open|users\/recovery\/reset/);
  assert.match(recovery, /users\/recovery\/codes/);
});

test('login email field has no legacy local-account prefill', () => {
  const login = read('frontend', 'login.html');
  const auth = read('frontend', 'static', 'script', 'js', 'core', 'supabase-auth.js');
  assert.match(login, /id="username"[^>]*placeholder="Enter email address"[^>]*autocomplete="off"[^>]*value=""/);
  assert.doesNotMatch(login, /local@posnic\.test|posnic\.test/);
  assert.doesNotMatch(auth, /supabase_email|localStorage\.getItem\(['"](?:email|username)['"]\)/);
});

test('Supabase auth initializes on clean and .html login routes', () => {
  const auth = read('frontend', 'static', 'script', 'js', 'core', 'supabase-auth.js');
  assert.match(auth, /\^login\(\?:\\\.html\)\?/);
});
