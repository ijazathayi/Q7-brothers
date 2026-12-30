// Cookie notice. The shop stores only what it needs: bag, wishlist and sign-in.
// "Allow" also gives permission for optional cookies (for example, visit stats) later.
(function () {
  var KEY = 'q7_cookie_consent_v1';
  var bar = null;

  function getConsent() {
    try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; }
  }

  function build() {
    bar = document.createElement('div');
    bar.className = 'cookie-bar';
    bar.id = 'cookieBar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Cookie notice');
    bar.innerHTML =
      '<div class="cookie-bar-inner">' +
        '<p class="cookie-bar-text">We use cookies and browser storage to remember your bag, wishlist and sign-in. ' +
        'Tap Allow to also let us use them to improve your shopping experience.</p>' +
        '<div class="cookie-bar-actions">' +
          '<button type="button" class="btn-gold btn-sm" data-cookie-choice="all">Allow</button>' +
          '<button type="button" class="btn-outline btn-sm" data-cookie-choice="essential">Decline</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(bar);
    bar.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cookie-choice]') : null;
      if (btn) choose(btn.getAttribute('data-cookie-choice'));
    });
  }

  function show() {
    if (!bar) build();
    document.body.classList.add('cookie-open');
    setTimeout(function () { bar.classList.add('show'); }, 30);
  }

  function hide() {
    if (!bar) return;
    bar.classList.remove('show');
    document.body.classList.remove('cookie-open');
  }

  function choose(choice) {
    try { localStorage.setItem(KEY, choice); } catch (e) { /* ignore quota */ }
    window.dispatchEvent(new CustomEvent('q7:cookie-consent', { detail: { consent: choice } }));
    hide();
  }

  function init() {
    if (!getConsent()) setTimeout(show, 900);
    document.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-cookie-settings]') : null;
      if (t) {
        ev.preventDefault();
        show();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
