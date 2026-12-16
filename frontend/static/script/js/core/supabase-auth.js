/* Cloudstack Supabase Auth v2 browser client. */
(function (window, document) {
    'use strict';

    var configPromise = null;
    var client = null;

    function config() {
        if (!configPromise) {
            configPromise = (async function () {
                var candidates = ['/supabase-config.json', '/static/supabase-config.json', '/public/supabase-config.json'];
                var seen = {};
                var failures = [];
                for (var i = 0; i < candidates.length; i++) {
                    var candidate = candidates[i];
                    if (seen[candidate]) continue;
                    seen[candidate] = true;
                    try {
                        var response = await fetch(candidate, { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
                        if (!response.ok) { failures.push(candidate + ' -> HTTP ' + response.status); continue; }
                        var settings = await response.json();
                        var url = String(settings && (settings.url || settings.SUPABASE_URL) || '').trim();
                        var anonKey = String(settings && (settings.anonKey || settings.anon_key || settings.SUPABASE_ANON_KEY) || '').trim();
                        if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
                        if (url && anonKey) {
                            console.info('[Cloudstack][Supabase] Loaded config from ' + candidate);
                            return { url: url.replace(/\/$/, ''), anonKey: anonKey };
                        }
                        failures.push(candidate + ' -> missing url or anonKey');
                    } catch (error) {
                        failures.push(candidate + ' -> ' + (error && error.message ? error.message : 'load failed'));
                    }
                }
                console.error('[Cloudstack][Supabase] Could not load supabase-config.json.', failures.join('; '));
                return {};
            })();
        }
        return configPromise;
    }

    function getClient() {
        if (client) return Promise.resolve(client);
        return config().then(function (settings) {
            if (!settings.url || !settings.anonKey) {
                console.error('[Cloudstack][Supabase] Authentication config is missing: url or anonKey is empty.');
                throw new Error('Supabase authentication is not configured.');
            }
            if (!window.supabase || !window.supabase.createClient) {
                console.error('[Cloudstack][Supabase] Supabase JS SDK did not load.');
                throw new Error('Supabase authentication is not configured.');
            }
            var keyFormat = String(settings.anonKey).startsWith('sb_publishable_')
                ? 'publishable'
                : (String(settings.anonKey).startsWith('eyJ') ? 'JWT anon' : 'custom');
            console.info('[Cloudstack][Supabase] Creating auth client with ' + keyFormat + ' key.');
            client = window.supabase.createClient(settings.url, settings.anonKey, {
                auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
            });
            window.CloudstackSupabase = client;
            return client;
        });
    }

    function displayName(user) {
        if (!user) return '';
        var data = user.user_metadata || {};
        return data.full_name || data.name || user.email || '';
    }

    function applyProfile(user) {
        var name = displayName(user);
        document.querySelectorAll('.user-name').forEach(function (element) { element.textContent = name; });
        var topName = document.querySelector('.profilebar .user-name');
        if (topName) topName.textContent = name;
        if (name) {
            try {
                localStorage.setItem('supabase_display_name', name);
            } catch (_) {}
        }
    }

    function redirectToLogin() {
        var path = window.location.pathname || '';
        if (!/login\.html$/.test(path)) window.location.replace('login.html');
    }

    function clearLocalSession() {
        try {
            localStorage.removeItem('posnic_jwt_token');
            localStorage.removeItem('supabase_display_name');
        } catch (_) {}
    }

    function initLogin() {
        getClient().then(function (supabase) {
            supabase.auth.getSession().then(function (result) {
                if (result.data && result.data.session) {
                    window.location.replace('dashboard.html#/dashboard');
                }
            });

            supabase.auth.onAuthStateChange(function (event, session) {
                if (event === 'SIGNED_IN' && session) window.location.replace('dashboard.html#/dashboard');
            });

            var loginForm = document.getElementById('login_form');
            var mode = 'login';
            var email = document.getElementById('username');
            var password = document.getElementById('password');
            var submit = document.getElementById('login_button');
            var fullName = document.getElementById('auth_full_name');
            var heading = loginForm ? loginForm.querySelector('h4') : null;
            var errorBox = document.getElementById('login_error');

            function showError(message) {
                if (errorBox) {
                    errorBox.classList.remove('alert-success');
                    errorBox.classList.add('alert-danger');
                    errorBox.textContent = message;
                    errorBox.style.display = 'block';
                } else if (window.PosnicPro) {
                    window.PosnicPro.alert('error', message);
                }
            }

            function showSuccess(message) {
                if (errorBox) {
                    errorBox.classList.remove('alert-danger');
                    errorBox.classList.add('alert-success');
                    errorBox.textContent = message;
                    errorBox.style.display = 'block';
                } else if (window.PosnicPro) {
                    window.PosnicPro.alert('success', message);
                }
            }

            function clearError() {
                if (errorBox) {
                    errorBox.textContent = '';
                    errorBox.style.display = 'none';
                    errorBox.classList.remove('alert-success', 'alert-danger');
                }
            }

            function setMode(next) {
                mode = next;
                if (heading) heading.textContent = next === 'signup' ? 'Sign Up' : 'Log In';
                if (submit) submit.textContent = next === 'signup' ? 'Create Account' : 'Log In';
                if (fullName) fullName.closest('.form-group').style.display = next === 'signup' ? '' : 'none';
                if (password) password.autocomplete = next === 'signup' ? 'new-password' : 'current-password';
                var loginTab = document.getElementById('auth_mode_login');
                var signupTab = document.getElementById('auth_mode_signup');
                if (loginTab) {
                    loginTab.classList.toggle('active', next === 'login');
                    loginTab.setAttribute('aria-pressed', String(next === 'login'));
                }
                if (signupTab) {
                    signupTab.classList.toggle('active', next === 'signup');
                    signupTab.setAttribute('aria-pressed', String(next === 'signup'));
                }
                clearError();
            }

            var loginTab = document.getElementById('auth_mode_login');
            var signupTab = document.getElementById('auth_mode_signup');
            if (loginTab) loginTab.addEventListener('click', function (event) { event.preventDefault(); setMode('login'); });
            if (signupTab) signupTab.addEventListener('click', function (event) { event.preventDefault(); setMode('signup'); });

            if (loginForm) loginForm.addEventListener('submit', async function (event) {
                event.preventDefault();
                clearError();
                var mail = String(email ? email.value : '').trim();
                var pass = String(password ? password.value : '');
                var name = fullName ? String(fullName.value || '').trim() : '';
                if (!mail) { showError('Please enter a valid email address.'); if (email) email.focus(); return; }
                if (!pass) { showError('Please enter your password.'); if (password) password.focus(); return; }
                submit.disabled = true;
                try {
                    if (mode === 'signup') {
                        if (!name) { showError('Please enter your full name.'); submit.disabled = false; return; }
                        var signedUp = await supabase.auth.signUp({
                            email: mail,
                            password: pass,
                            options: { data: { full_name: name } }
                        });
                        if (signedUp.error) throw signedUp.error;
                        if (signedUp.data && signedUp.data.user && !signedUp.data.session) {
                            showSuccess('Account created. Check your email to confirm your account before logging in.');
                        } else if (signedUp.data && signedUp.data.session) {
                            window.location.replace('dashboard.html#/dashboard');
                        }
                    } else {
                        var signedIn = await supabase.auth.signInWithPassword({ email: mail, password: pass });
                        if (signedIn.error) throw signedIn.error;
                        if (signedIn.data && signedIn.data.session) window.location.replace('dashboard.html#/dashboard');
                    }
                } catch (error) {
                    showError(error && error.message ? error.message : 'Authentication failed.');
                } finally {
                    submit.disabled = false;
                }
            });

            setMode('signup');
        }).catch(function (error) {
            var box = document.getElementById('login_error');
            if (box) {
                box.classList.remove('alert-success');
                box.classList.add('alert-danger');
                box.textContent = error.message || 'Supabase authentication is unavailable.';
                box.style.display = 'block';
            }
        });
    }

    function initDashboard() {
        getClient().then(function (supabase) {
            supabase.auth.getSession().then(function (result) {
                var session = result.data && result.data.session;
                if (!session) { redirectToLogin(); return; }
                applyProfile(session.user);
                supabase.auth.onAuthStateChange(function (event, nextSession) {
                    if (event === 'SIGNED_OUT' || !nextSession) redirectToLogin();
                    else applyProfile(nextSession.user);
                });
            });

            var logout = document.getElementById('logout');
            if (logout) {
                var replacement = logout.cloneNode(true);
                logout.parentNode.replaceChild(replacement, logout);
                replacement.addEventListener('click', function (event) {
                    event.preventDefault();
                    supabase.auth.signOut().then(function () {
                        clearLocalSession();
                        window.location.replace('login.html');
                    }).catch(function (error) {
                        clearLocalSession();
                        window.location.replace('login.html');
                    });
                });
            }
        }).catch(function () { redirectToLogin(); });
    }

    window.CloudstackSupabaseAuth = {
        client: getClient,
        getSession: function () { return getClient().then(function (supabase) { return supabase.auth.getSession(); }); },
        getAccessToken: function () {
            return getClient().then(function (supabase) {
                return supabase.auth.getSession().then(function (result) {
                    var session = result.data && result.data.session;
                    return session ? session.access_token : null;
                });
            });
        },
        displayName: displayName,
        applyProfile: applyProfile
    };

    if (window.PosnicPro && window.PosnicPro.users) {
        window.PosnicPro.users.loginCheck = function () {};
    }

    var page = (window.location.pathname || '').split('/').pop() || '';
    if (/^login(?:\.html)?$/.test(page) || page === '') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLogin);
        else initLogin();
    } else if (/dashboard\.html$/.test(page)) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDashboard);
        else initDashboard();
    }
})(window, document);
