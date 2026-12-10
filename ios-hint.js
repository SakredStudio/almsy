// Sakred "Add to Home Screen" note, v2 (2026-12-10). Shared file: the master copy is
// tools/ios-install-hint/ios-hint.js; each app carries an unchanged copy.
//   <script src="./ios-hint.js" data-name="App Name" defer></script>
// Shows one small bar at the bottom of the page telling people how to put the app on their
// home screen, on every device where that is possible:
//   iPhone / iPad: "Tap Share, then Add to Home Screen" (Safari has no install prompt).
//   Android:       an Install button when Chrome offers one, otherwise "menu, then Add to Home screen".
//   Computer:      an Install button, only when the browser (Chrome / Edge) offers one.
// Never in an installed copy, never inside Facebook / Instagram etc., and not again once closed.
// window.sakredInstall.open() shows it again (for an app's own "Install app" button).
// No network calls, no cookies; one localStorage key remembers that it was closed.
(function () {
  'use strict';
  if (window.sakredInstall) return;
  var KEY = 'sakred_ios_hint_closed';
  // [title, iPhone line, Android line, Install, Close, computer title]
  var TEXT = {
    en: ['Put {name} on your Home Screen', 'Tap Share {icon}, then "Add to Home Screen".',
      'Tap the browser menu ⋮, then "Add to Home screen" or "Install app".', 'Install', 'Close',
      'Install {name} on this computer'],
    es: ['Pon {name} en tu pantalla de inicio', 'Toca Compartir {icon} y luego "Agregar a inicio".',
      'Toca el menú ⋮ del navegador y luego "Agregar a la pantalla principal" o "Instalar app".', 'Instalar', 'Cerrar',
      'Instala {name} en esta computadora'],
    id: ['Pasang {name} di Layar Utama', 'Ketuk Bagikan {icon}, lalu "Tambah ke Layar Utama".',
      'Ketuk menu ⋮ browser, lalu "Tambahkan ke layar utama" atau "Instal aplikasi".', 'Instal', 'Tutup',
      'Instal {name} di komputer ini'],
    hi: ['{name} को होम स्क्रीन पर रखें', 'Share {icon} दबाएँ, फिर "Add to Home Screen" चुनें।',
      'ब्राउज़र मेनू ⋮ दबाएँ, फिर "Add to Home screen" या "Install app" चुनें।', 'इंस्टॉल करें', 'बंद करें',
      '{name} को इस कंप्यूटर पर इंस्टॉल करें'],
    gu: ['{name} ને હોમ સ્ક્રીન પર મૂકો', 'Share {icon} દબાવો, પછી "Add to Home Screen" પસંદ કરો.',
      'બ્રાઉઝર મેનૂ ⋮ દબાવો, પછી "Add to Home screen" અથવા "Install app" પસંદ કરો.', 'ઇન્સ્ટોલ કરો', 'બંધ કરો',
      '{name} ને આ કમ્પ્યુટર પર ઇન્સ્ટોલ કરો']
  };

  function isIOS(nav) {
    var ua = String(nav.userAgent || '').toLowerCase();
    if (/iphone|ipod|ipad/.test(ua)) return true;
    // iPadOS reports itself as a Mac; a Mac with a touch screen is an iPad.
    return /mac/.test(String(nav.platform || '').toLowerCase()) && nav.maxTouchPoints > 1;
  }
  function isAndroid(nav) { return /android/i.test(String(nav.userAgent || '')); }
  function isInAppBrowser(nav) {
    // Pages opened inside Facebook, Instagram, etc. have no "Add to Home Screen".
    return /fban|fbav|instagram|line\/|micromessenger|tiktok|snapchat|gsa\/|; wv\)/i.test(String(nav.userAgent || ''));
  }
  function isInstalled(win) {
    if (win.navigator.standalone === true) return true;
    try {
      return !!(win.matchMedia && (win.matchMedia('(display-mode: standalone)').matches ||
        win.matchMedia('(display-mode: fullscreen)').matches || win.matchMedia('(display-mode: minimal-ui)').matches));
    } catch (e) { return false; }
  }
  function wasClosed(win) {
    try { return win.localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  // Which note this device gets: 'ios', 'android', 'desktop' (only with an install prompt) or ''.
  function kind(win, hasPrompt) {
    var nav = win.navigator;
    if (isInstalled(win) || isInAppBrowser(nav)) return '';
    if (isIOS(nav)) return 'ios';
    if (isAndroid(nav)) return 'android';
    return hasPrompt ? 'desktop' : '';
  }

  var script = document.currentScript;
  var name = (script && script.getAttribute('data-name')) || document.title || 'this app';
  var deferred = null;
  var ready = false;

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    var bar = document.getElementById('sakred-ios-hint');
    if (bar) { remove(); show(true); } else if (ready) show(false);
  });
  window.addEventListener('appinstalled', function () { deferred = null; remove(); });

  function remove() {
    var bar = document.getElementById('sakred-ios-hint');
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  function install() {
    var p = deferred;
    if (!p) return;
    deferred = null;
    remove();
    try { p.prompt(); } catch (e) { /* the browser refused: nothing to do */ }
  }

  function shareIcon() {
    var svgNS = 'http://www.w3.org/2000/svg';
    var icon = document.createElementNS(svgNS, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('width', '16'); icon.setAttribute('height', '16');
    icon.setAttribute('fill', 'none'); icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '2'); icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round'); icon.setAttribute('aria-hidden', 'true');
    icon.style.verticalAlign = '-3px';
    var path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M12 15V3M8 7l4-4 4 4M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8');
    icon.appendChild(path);
    return icon;
  }

  // force = shown on request (window.sakredInstall.open), even after it was closed.
  function show(force) {
    var k = kind(window, !!deferred);
    if (!k || document.getElementById('sakred-ios-hint')) return false;
    if (!force && wasClosed(window)) return false;
    var lang = String(document.documentElement.lang || 'en').toLowerCase().slice(0, 2);
    var t = TEXT[lang] || TEXT.en;

    var bar = document.createElement('div');
    bar.id = 'sakred-ios-hint';
    bar.setAttribute('role', 'status');
    var s = bar.style;
    s.position = 'fixed'; s.left = '12px'; s.right = '12px';
    s.bottom = 'calc(12px + env(safe-area-inset-bottom, 0px))';
    s.zIndex = '2147483000'; s.display = 'flex'; s.alignItems = 'center'; s.gap = '10px';
    s.padding = '12px 12px 12px 14px'; s.borderRadius = '14px';
    s.background = '#1c1c1e'; s.color = '#ffffff';
    s.boxShadow = '0 6px 24px rgba(0,0,0,.35)';
    s.font = '14px/1.35 -apple-system, system-ui, sans-serif';
    s.maxWidth = '520px'; s.margin = '0 auto';

    var body = document.createElement('div');
    body.style.flex = '1';
    var title = document.createElement('div');
    title.style.fontWeight = '600';
    title.textContent = (k === 'desktop' ? t[5] : t[0]).replace('{name}', name);
    body.appendChild(title);
    if (k === 'ios' || (k === 'android' && !deferred)) {
      var line = document.createElement('div');
      line.style.opacity = '.85';
      if (k === 'ios') {
        var parts = t[1].split('{icon}');
        line.appendChild(document.createTextNode(parts[0]));
        line.appendChild(shareIcon());
        line.appendChild(document.createTextNode(parts[1] || ''));
      } else {
        line.textContent = t[2];
      }
      body.appendChild(line);
    }
    bar.appendChild(body);

    if (deferred && k !== 'ios') {
      var go = document.createElement('button');
      go.type = 'button';
      go.textContent = t[3];
      var g = go.style;
      g.border = '0'; g.borderRadius = '999px'; g.background = '#ffffff'; g.color = '#1c1c1e';
      g.font = '600 14px/1 -apple-system, system-ui, sans-serif';
      g.padding = '0 16px'; g.height = '36px'; g.cursor = 'pointer'; g.flex = 'none';
      go.addEventListener('click', install);
      bar.appendChild(go);
    }

    var close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', t[4]);
    close.textContent = '×';
    var c = close.style;
    c.border = '0'; c.background = 'transparent'; c.color = '#ffffff'; c.opacity = '.8';
    c.font = '24px/1 -apple-system, system-ui, sans-serif';
    c.width = '44px'; c.height = '44px'; c.padding = '0'; c.cursor = 'pointer'; c.flex = 'none';
    close.addEventListener('click', function () {
      try { window.localStorage.setItem(KEY, '1'); } catch (e) { /* private mode: closes for this visit only */ }
      remove();
    });
    bar.appendChild(close);
    document.body.appendChild(bar);
    return true;
  }

  window.sakredInstall = {
    // True when this device can put the app on its home screen and it is not installed yet.
    available: function () { return !!kind(window, !!deferred) || (!isInstalled(window) && !isInAppBrowser(window.navigator)); },
    // Opens the browser's own install prompt when there is one, otherwise shows the note.
    open: function () { if (deferred) { install(); return true; } remove(); return show(true); }
  };

  // Wait a few seconds so the bar never covers a first-run screen while it is loading.
  function start() { window.setTimeout(function () { ready = true; show(false); }, 4000); }
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
})();
