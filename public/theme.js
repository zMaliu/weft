(function () {
  var KEY = 'mlserver-theme';
  var COOKIE = 'mlserver_theme';
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function stored() {
    try {
      var value = localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch (error) { return null; }
  }
  function cookie() {
    var parts = document.cookie ? document.cookie.split('; ') : [];
    for (var i = 0; i < parts.length; i++) {
      var pair = parts[i].split('=');
      if (pair[0] === COOKIE && (pair[1] === 'light' || pair[1] === 'dark')) return pair[1];
    }
    return null;
  }
  function saved() { return cookie() || stored(); }
  function system() { return media && media.matches ? 'dark' : 'light'; }
  function labels(theme) {
    var next = theme === 'dark' ? '切换到浅色模式' : '切换到深色模式';
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-label', next);
      buttons[i].setAttribute('title', next);
    }
  }
  function apply(theme) {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    labels(theme);
  }
  function save(theme) {
    try { localStorage.setItem(KEY, theme); } catch (error) {}
    var secure = location.protocol === 'https:' ? '; Secure' : '';
    var domain = /(^|\.)mlserver\.us\.ci$/.test(location.hostname) ? '; Domain=.mlserver.us.ci' : '';
    document.cookie = COOKIE + '=' + theme + '; Path=/; Max-Age=31536000; SameSite=Lax' + secure + domain;
  }
  apply(saved() || system());
  if (media && media.addEventListener) {
    media.addEventListener('change', function (event) {
      if (!saved()) apply(event.matches ? 'dark' : 'light');
    });
  }
  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-theme-toggle]');
    if (!button) return;
    event.preventDefault();
    var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    save(next);
    apply(next);
  });
  document.addEventListener('DOMContentLoaded', function () {
    labels(root.dataset.theme);
    var header = document.getElementById('site-header');
    if (header) new MutationObserver(function () { labels(root.dataset.theme); }).observe(header, { childList: true });
  });
})();
