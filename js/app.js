import { mediaUrl } from './config.js';
import { api, getAuthToken, getCachedUser, setAuthToken, subscribeLiveSync } from './api.js?v=14';
import { initImageLoaders } from './img-loader.js';
import { initPasswordToggles } from './password-toggle.js';
import { starRatingHtml, initStarRating } from './stars.js';
import { enhanceSelects } from './dropdown.js';
import { openOrderReceipt, formatOrderDate, paymentLabel } from './receipt.js';
import {
  state,
  formatMoney,
  addToCart,
  updateCartQty,
  removeFromCart,
  clearCart,
  syncCartWithProducts,
  syncCartWithAccount,
  syncWishlistWithAccount,
  detachAccountData,
  toggleWishlist,
  getCartTotals,
  couponEffectivePercent
} from './store.js?v=14';

const $ = (id) => document.getElementById(id);

let heroTimer = null;
let savedAddresses = [];
const ORDER_NOTICE_DISMISS_KEY = 'q7_order_notice_dismiss_v1';
let homeOrders = [];
let homeOrdersBusy = false;

// Phone number for the WhatsApp help button. It comes from the store contact phone.
function whatsAppUrl(text) {
  const raw = String(state.settings.contact_phone || '+91 9087289590').replace(/\D/g, '');
  const phone = raw.length === 10 ? `91${raw}` : raw;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

// Free shipping threshold from the store settings.
function freeShipThreshold() {
  return Number(state.settings.free_shipping_threshold ?? 1499);
}

const STOREFRONT_CACHE_KEY = 'q7_storefront_cache_v1';
const PRODUCTS_CACHE_KEY = 'q7_products_cache_v1';
// Cached data is shown at once. Fresh data replaces it in the background.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function readCache(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !obj.t || Date.now() - obj.t > CACHE_TTL_MS) return null;
    return obj.d || null;
  } catch {
    return null;
  }
}

function writeCache(key, data) {
  try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: data })); } catch { /* ignore quota */ }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, type = 'info') {
  const stack = $('toastStack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function openModal(id) {
  $(id)?.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  $(id)?.classList.add('hidden');
  if (id === 'productModal' && /^#product-\d+$/.test(location.hash)) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* keep the hash */ }
  }
  const anyOpen = document.querySelector('.modal:not(.hidden)') || !$('cartDrawer').classList.contains('hidden');
  if (!anyOpen) document.body.style.overflow = '';
}

function openCart() {
  $('cartBackdrop').classList.remove('hidden');
  $('cartDrawer').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  renderCart();
}

function closeCart() {
  $('cartBackdrop').classList.add('hidden');
  $('cartDrawer').classList.add('hidden');
  const anyOpen = document.querySelector('.modal:not(.hidden)');
  if (!anyOpen) document.body.style.overflow = '';
}

// Add an item to the signed-in account bag. A guest must sign in first.
function addToBag(product, size, color, qty, afterAdd = null) {
  const run = () => {
    if (addToCart(product, size, color, qty) === false) {
      toast('Sign in to add items to your bag.', 'error');
      return;
    }
    renderCartBadge();
    if (afterAdd) afterAdd();
  };
  if (!isSignedIn()) {
    promptSignIn('Sign in to your account to add items to your bag.', run);
    return;
  }
  run();
}

const USP_ICONS = {
  truck: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>',
  shield: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
  award: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>'
};

// ==================== DATA LOADING (STRICTLY FROM BACKEND DB) ====================

// Keep the social share image in sync with the first live banner.
function updateShareImage(imageUrl) {
  try {
    const raw = mediaUrl(imageUrl);
    const abs = /^https?:\/\//.test(raw) ? raw : new URL(raw, location.href).href;
    document.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"]').forEach(m => m.setAttribute('content', abs));
  } catch { /* keep the default share image */ }
}

function applyStorefront(data) {
  state.settings = data.settings || {};
  state.categories = data.categories || [];
  state.banners = data.banners || [];
  state.promotions = data.promotions || [];
  applySettings();
  renderHero();
  renderUsp();
  renderPromotions();
  renderCategories();
  renderCategoryPills();
  if (state.banners[0] && state.banners[0].image_url) updateShareImage(state.banners[0].image_url);
}

async function loadStorefront() {
  const data = await api.getStorefront();
  writeCache(STOREFRONT_CACHE_KEY, data);
  applyStorefront(data);
}

function renderAboutShowcase() {
  const img1 = $('aboutShowcaseImg1');
  const img2 = $('aboutShowcaseImg2');
  if (!img1 || !img2 || state.products.length === 0) return;
  const first = state.products[0];
  const second = state.products.find(p => p.id !== first.id && p.category_slug === 'jerseys') || state.products[1] || first;
  img1.src = mediaUrl(first.image_url);
  img1.alt = first.name;
  img2.src = mediaUrl(second.image_url);
  img2.alt = second.name;
}

function applyProducts(data) {
  state.products = data.products || [];
  syncCartWithProducts(state.products);
  applyFilters();
  renderAboutShowcase();
  renderTopRated();
  updateRatingStat();
  renderCartBadge();
}

function updateRatingStat() {
  const rated = state.products.filter(p => Number(p.review_count) > 0);
  const el = $('statRating');
  const label = $('statRatingLabel');
  if (!el) return;
  if (rated.length === 0) {
    el.textContent = 'New';
    if (label) label.textContent = 'Customer Rating';
    return;
  }
  const avg = rated.reduce((s, p) => s + Number(p.rating || 0), 0) / rated.length;
  el.textContent = `★ ${avg.toFixed(1)}`;
  if (label) label.textContent = `${rated.reduce((s, p) => s + Number(p.review_count || 0), 0)} Reviews`;
}

async function loadProducts() {
  const data = await api.getProducts();
  writeCache(PRODUCTS_CACHE_KEY, data);
  applyProducts(data);
}

function hasStaffRole() {
  const roles = String(state.user?.role || '').split(',').map(r => r.trim().toLowerCase());
  return roles.includes('admin') || roles.includes('developer');
}

// The Custom T-Shirts Editor link is only shown to admin and developer accounts.
function applyStaffNav() {
  const show = hasStaffRole();
  document.querySelectorAll('[data-staff-only]').forEach(el => el.classList.toggle('hidden', !show));
}

// Check the account bag again when the customer comes back to this tab.
let cartRefreshBusy = false;
let lastCartRefresh = 0;
async function refreshCartFromServer() {
  if (cartRefreshBusy || !state.user || !getAuthToken()) return;
  if (Date.now() - lastCartRefresh < 8000) return;
  cartRefreshBusy = true;
  lastCartRefresh = Date.now();
  try {
    await Promise.all([
      syncCartWithAccount(state.user),
      syncWishlistWithAccount(state.user),
      loadSavedAddresses(),
      loadHomeOrders()
    ]);
  } finally {
    cartRefreshBusy = false;
  }
}
window.addEventListener('focus', refreshCartFromServer);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshCartFromServer();
});
window.addEventListener('q7:cart-changed', () => { renderCart(); });
window.addEventListener('q7:wishlist-changed', () => {
  renderWishlistBadge();
  if (state.products.length) {
    renderProducts();
    renderTopRated();
  }
});

async function loadSavedAddresses() {
  if (!getAuthToken()) { savedAddresses = []; return; }
  try {
    const res = await api.getMyAddresses();
    savedAddresses = Array.isArray(res.addresses) ? res.addresses : [];
  } catch { /* keep the last known list */ }
}

async function loadCurrentUser() {
  if (!getAuthToken()) {
    state.user = null;
    applyStaffNav();
    return;
  }
  // Show the cached account at once, then check it again.
  const cached = getCachedUser();
  if (cached) {
    state.user = cached;
    applyStaffNav();
  }
  try {
    const data = await api.me();
    state.user = data.user || null;
  } catch {
    // Keep the cached account on a slow or failed connection.
    // api.me() already clears the token when the server rejects it.
    if (!getAuthToken()) state.user = null;
  }
  applyStaffNav();
}

// ==================== HOME ORDER NOTICE ====================
// Signed-in customers see their open orders and pending UPI payments on the home page.
const ORDER_STATUS_TEXT = {
  pending: 'Waiting for confirmation',
  confirmed: 'Confirmed',
  packed: 'Packed',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled'
};

function orderStatusLabel(status) {
  return ORDER_STATUS_TEXT[String(status || 'pending')] || String(status || '');
}

function orderNeedsUpiPayment(order) {
  return String(order.payment_method || '').toUpperCase() === 'UPI'
    && String(order.payment_status || 'pending') !== 'paid'
    && order.status !== 'cancelled';
}

function isOrderNoticeDismissed(key) {
  try { return localStorage.getItem(ORDER_NOTICE_DISMISS_KEY) === key; } catch { return false; }
}

function dismissOrderNotice(key) {
  try { localStorage.setItem(ORDER_NOTICE_DISMISS_KEY, key); } catch { /* ignore quota */ }
}

function homeOrderText(order) {
  const unpaid = orderNeedsUpiPayment(order);
  const submitted = String(order.payment_status) === 'submitted';
  if (unpaid && submitted) {
    return { tone: 'info', title: 'Payment check in progress', text: `We received your UTR for order ${order.order_number}. We will confirm the order after we check the bank statement.` };
  }
  if (unpaid) {
    return { tone: 'alert', title: 'Payment pending', text: `Order ${order.order_number} is waiting for a UPI payment of ${formatMoney(order.total)}. Pay now to complete your order.` };
  }
  switch (order.status) {
    case 'pending': return { tone: 'info', title: 'Order placed', text: `Order ${order.order_number} is placed and waiting for confirmation.` };
    case 'confirmed': return { tone: 'info', title: 'Order confirmed', text: `Order ${order.order_number} is confirmed. We are preparing it for dispatch.` };
    case 'packed': return { tone: 'info', title: 'Order packed', text: `Order ${order.order_number} is packed and ready for pickup by the courier.` };
    case 'shipped': return { tone: 'info', title: 'Order shipped', text: `Order ${order.order_number} is on the way to you.` };
    case 'delivered': return { tone: 'success', title: 'Order delivered', text: `Order ${order.order_number} is delivered. Thank you for shopping with Q7 Brothers.` };
    default: return { tone: 'info', title: `Order ${orderStatusLabel(order.status)}`, text: `Order ${order.order_number} is ${orderStatusLabel(order.status).toLowerCase()}.` };
  }
}

function renderHomeOrderNotice() {
  const wrap = $('homeOrderNotice');
  if (!wrap) return;
  if (!state.user || !getAuthToken() || homeOrders.length === 0) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
    return;
  }
  const sorted = [...homeOrders].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const rows = sorted.filter(o => !['delivered', 'cancelled'].includes(o.status));
  // Show the latest delivered order for 7 days as a success message, until the customer closes it.
  const delivered = sorted.find(o => o.status === 'delivered');
  const deliveredFresh = delivered && (Date.now() - new Date(delivered.updated_at || delivered.created_at).getTime()) < 7 * 24 * 60 * 60 * 1000;
  if (deliveredFresh && !rows.some(o => o.order_number === delivered.order_number) && !isOrderNoticeDismissed(`${delivered.order_number}:delivered`)) {
    rows.push(delivered);
  }
  if (rows.length === 0) {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = rows.slice(0, 3).map(o => {
    const info = homeOrderText(o);
    // After the UTR is submitted the customer waits for the shop check. Do not ask to pay again.
    const canPay = orderNeedsUpiPayment(o) && String(o.payment_status || 'pending') === 'pending';
    return `
      <div class="home-order-item ${info.tone}">
        <div class="home-order-info">
          <strong class="home-order-title">${esc(info.title)}</strong>
          <p class="home-order-text">${esc(info.text)}</p>
        </div>
        <div class="home-order-actions">
          ${canPay ? `<button type="button" class="btn-gold btn-sm" data-home-pay="${esc(o.order_number)}">Pay Now</button>` : ''}
          <a class="btn-outline btn-sm" href="./account.html#orders">View Order</a>
          ${o.status === 'delivered' ? `<button type="button" class="home-order-close" data-home-dismiss="${esc(o.order_number)}:delivered" aria-label="Dismiss message">✕</button>` : ''}
        </div>
      </div>`;
  }).join('');
  wrap.querySelectorAll('[data-home-pay]').forEach(btn => {
    btn.addEventListener('click', () => {
      const o = homeOrders.find(x => x.order_number === btn.dataset.homePay);
      if (o) openUpiPaymentModal(o);
    });
  });
  wrap.querySelectorAll('[data-home-dismiss]').forEach(btn => {
    btn.addEventListener('click', () => {
      dismissOrderNotice(btn.dataset.homeDismiss);
      renderHomeOrderNotice();
    });
  });
}

async function loadHomeOrders() {
  if (!state.user || !getAuthToken()) {
    homeOrders = [];
    renderHomeOrderNotice();
    return;
  }
  if (homeOrdersBusy) return;
  homeOrdersBusy = true;
  try {
    const res = await api.getMyOrders();
    homeOrders = Array.isArray(res.orders) ? res.orders : [];
  } catch { /* keep the last known list */ }
  finally { homeOrdersBusy = false; }
  renderHomeOrderNotice();
}

// ==================== RENDERERS ====================

function applySettings() {
  const s = state.settings;
  const brandName = s.brand_name || 'Q7 Brothers';
  document.title = `${brandName} — Premium T-Shirts & Exclusive Jerseys`;

  $('headerBrandName').textContent = s.brand_name || 'Q7 Brothers';
  $('headerBrandSub').textContent = s.sub_tagline || 'T-SHIRTS • JERSEYS';
  $('footerBrandName').textContent = s.brand_name || 'Q7 Brothers';
  $('footerTagline').textContent = s.tagline || 'Wear Your Attitude';
  $('footerEmail').textContent = s.contact_email || 'mohamedaathif292@gmail.com';
  $('footerPhone').textContent = s.contact_phone || '+91 9087289590';
  $('footerAddress').textContent = s.contact_address || 'Tambaram, Tamil Nadu, India';
  $('footerCopy').textContent = s.footer_text || '© 2026 Q7 Brothers Apparel.';
  $('aboutHeading').textContent = s.about_heading || 'Built for Brothers Who Lead';
  $('aboutText').textContent = s.about_text || '';
  applyOwnerInfo(s);

  const instaHandle = s.instagram_handle || '@q7_brothers';
  const instaUrl = s.instagram_url || 'https://instagram.com/q7_brothers';
  $('footerInsta').textContent = instaHandle;
  $('footerInsta').href = instaUrl;

  // WhatsApp help links use the store contact phone.
  const waUrl = whatsAppUrl('Hi Q7 Brothers, I need help with my order.');
  if ($('waFloat')) $('waFloat').href = waUrl;
  if ($('cartWaBtn')) $('cartWaBtn').href = waUrl;
  $('aboutInstaLink').textContent = `Follow ${instaHandle}`;
  $('aboutInstaLink').href = instaUrl;

  if (s.announcement_enabled === false) {
    $('announcementBar').classList.add('hidden');
  } else {
    $('announcementBar').classList.remove('hidden');
    $('announcementText').textContent = s.announcement_text || '';
  }

  if (s.maintenance_mode === true) {
    $('maintenanceOverlay').classList.remove('hidden');
  } else {
    $('maintenanceOverlay').classList.add('hidden');
  }
}

// Owner card in the About section. It stays hidden until the owner details are filled in.
function applyOwnerInfo(s) {
  const card = $('ownerCard');
  if (!card) return;
  const ownerName = String(s.owner_name || '').trim();
  const ownerTitle = String(s.owner_title || '').trim();
  const ownerBio = String(s.owner_bio || '').trim();
  const rawImage = String(s.owner_image || '').trim();
  const ownerImage = /^(\/uploads\/|https?:\/\/)/.test(rawImage) ? mediaUrl(rawImage) : '';
  const hasOwner = Boolean(ownerName || ownerTitle || ownerBio || ownerImage);
  card.classList.toggle('hidden', !hasOwner);
  if (!hasOwner) return;

  const nameEl = $('ownerName');
  nameEl.textContent = ownerName || 'Owner';
  nameEl.classList.toggle('hidden', !ownerName && !ownerTitle && !ownerBio);

  const titleEl = $('ownerTitle');
  titleEl.textContent = ownerTitle;
  titleEl.classList.toggle('hidden', !ownerTitle);

  const bioEl = $('ownerBio');
  bioEl.textContent = ownerBio;
  bioEl.classList.toggle('hidden', !ownerBio);

  const imgEl = $('ownerImage');
  if (ownerImage) {
    imgEl.src = ownerImage;
    imgEl.alt = ownerName ? `${ownerName} — Q7 Brothers owner` : 'Q7 Brothers owner';
    imgEl.classList.remove('hidden');
  } else {
    imgEl.removeAttribute('src');
    imgEl.classList.add('hidden');
  }
}

function renderHero() {
  const container = $('heroSlides');
  const dots = $('heroDots');
  const banners = state.banners.length > 0 ? state.banners : [{
    title: state.settings.tagline || 'Wear Your Attitude',
    subtitle: 'Premium heavyweight T-Shirts & Exclusive Jerseys.',
    badge: 'Q7 BROTHERS',
    cta_text: 'Shop Now',
    cta_link: '#catalog',
    image_url: '/uploads/prod-obsidian-tee.jpg'
  }];

  if (state.heroIndex >= banners.length) state.heroIndex = 0;

  container.innerHTML = banners.map((b, i) => `
    <div class="hero-slide ${i === state.heroIndex ? 'active' : ''}" data-slide-idx="${i}">
      <div class="container hero-grid">
        <div class="hero-copy">
          ${b.badge ? `<span class="hero-badge">✦ ${esc(b.badge)}</span>` : ''}
          <${i === 0 ? 'h1' : 'h2'} class="hero-title">${esc(b.title)}</${i === 0 ? 'h1' : 'h2'}>
          <p class="hero-subtitle">${esc(b.subtitle)}</p>
          <div class="hero-cta-group">
            <button class="btn-gold hero-cta-btn" data-link="${esc(b.cta_link || '#catalog')}">${esc(b.cta_text || 'Shop Now')}</button>
            <a href="#categories" class="btn-outline">Explore Collections</a>
          </div>
          <div class="hero-trust">
            <span>✓ Cash on Delivery</span>
            <span>✓ Free shipping over ₹${Number(state.settings.free_shipping_threshold || 1499).toLocaleString('en-IN')}</span>
            <span>✓ Dispatch in 24 hours</span>
            <span>✓ Easy returns via support</span>
          </div>
        </div>
        <div class="hero-visual">
          <div class="hero-image-frame">
            <img src="${esc(mediaUrl(b.image_url))}" alt="${esc(b.title)}" ${i === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" />
          </div>
        </div>
      </div>
    </div>
  `).join('');

  dots.innerHTML = banners.length > 1
    ? banners.map((_, i) => `<button class="hero-dot ${i === state.heroIndex ? 'active' : ''}" data-dot="${i}" aria-label="Slide ${i + 1}"></button>`).join('')
    : '';

  container.querySelectorAll('.hero-cta-btn').forEach(btn => {
    btn.addEventListener('click', () => handleBannerLink(btn.dataset.link));
  });
  dots.querySelectorAll('.hero-dot').forEach(dot => {
    dot.addEventListener('click', () => {
      state.heroIndex = Number(dot.dataset.dot);
      renderHero();
      restartHeroAuto();
    });
  });

  restartHeroAuto();
}

function handleBannerLink(link) {
  if (!link) return;
  if (link.startsWith('#category:')) {
    const slug = link.replace('#category:', '').trim();
    state.activeCategory = slug;
    renderCategoryPills();
    applyFilters();
    document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
  } else if (link.startsWith('#')) {
    document.querySelector(link)?.scrollIntoView({ behavior: 'smooth' });
  } else {
    window.open(link, '_blank', 'noopener');
  }
}

function restartHeroAuto() {
  if (heroTimer) clearInterval(heroTimer);
  if (state.banners.length <= 1) return;
  heroTimer = setInterval(() => {
    state.heroIndex = (state.heroIndex + 1) % state.banners.length;
    document.querySelectorAll('.hero-slide').forEach((el, idx) => {
      el.classList.toggle('active', idx === state.heroIndex);
    });
    document.querySelectorAll('.hero-dot').forEach((el, idx) => {
      el.classList.toggle('active', idx === state.heroIndex);
    });
  }, 6000);
}

function renderUsp() {
  const items = Array.isArray(state.settings.usp_items) ? state.settings.usp_items : [];
  $('uspGrid').innerHTML = items.map(item => `
    <div class="usp-card">
      <div class="usp-icon">${USP_ICONS[item.icon] || USP_ICONS.award}</div>
      <div>
        <h4>${esc(item.title)}</h4>
        <p>${esc(item.desc)}</p>
      </div>
    </div>
  `).join('');
}

function renderPromotions() {
  const sec = $('promoStripSection');
  const strip = $('promoStrip');
  if (!state.promotions.length) {
    sec.classList.add('hidden');
    return;
  }
  sec.classList.remove('hidden');
  strip.innerHTML = state.promotions.slice(0, 3).map(c => {
    let label;
    if (c.type === 'shipping') {
      label = 'FREE SHIPPING';
    } else if (c.type === 'percent') {
      const tiers = Array.isArray(c.tiers) ? c.tiers : [];
      const top = Math.max(Number(c.value) || 0, ...tiers.map(t => Number(t.percent) || 0));
      label = tiers.length ? `UP TO ${top}% OFF` : `${c.value}% OFF`;
    } else {
      label = `${formatMoney(c.value)} OFF`;
    }
    const minText = Number(c.min_order) > 0 ? `on orders above ${formatMoney(c.min_order)}` : 'on every order';
    return `
      <div class="promo-chip">
        <span>🔥 <strong>${esc(label)}</strong> ${esc(minText)} — use</span>
        <code class="copy-code" data-code="${esc(c.code)}" title="Click to copy">${esc(c.code)}</code>
      </div>
    `;
  }).join('');

  strip.querySelectorAll('.copy-code').forEach(el => {
    el.addEventListener('click', () => {
      navigator.clipboard?.writeText(el.dataset.code);
      toast(`Promo code ${el.dataset.code} copied! Apply it in your bag.`, 'success');
    });
  });
}

function renderCategories() {
  $('categoriesGrid').innerHTML = state.categories.map(cat => `
    <article class="cat-card" data-cat-slug="${esc(cat.slug)}">
      <img src="${esc(mediaUrl(cat.image_url))}" alt="${esc(cat.name)}" loading="lazy" decoding="async" />
      <div class="cat-overlay">
        <h3>${esc(cat.name)}</h3>
        <span>${Number(cat.product_count || 0)} Items →</span>
      </div>
    </article>
  `).join('');

  $('categoriesGrid').querySelectorAll('.cat-card').forEach(card => {
    card.addEventListener('click', () => {
      state.activeCategory = card.dataset.catSlug;
      renderCategoryPills();
      applyFilters();
      document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
    });
  });
}

function renderCategoryPills() {
  const pills = [{ slug: 'all', name: 'All Drops' }, ...state.categories];
  $('categoryPills').innerHTML = pills.map(p => `
    <button class="pill-btn ${state.activeCategory === p.slug ? 'active' : ''}" data-pill="${esc(p.slug)}">
      ${esc(p.name)}
    </button>
  `).join('');

  $('categoryPills').querySelectorAll('.pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeCategory = btn.dataset.pill;
      renderCategoryPills();
      applyFilters();
    });
  });
}

function applyFilters() {
  const q = state.search.trim().toLowerCase();
  let list = [...state.products];

  if (state.activeCategory && state.activeCategory !== 'all') {
    list = list.filter(p => (p.category_slug || '').toLowerCase() === state.activeCategory);
  }
  if (state.activeSize && state.activeSize !== 'ALL') {
    list = list.filter(p => (p.sizes || []).map(s => String(s).toUpperCase()).includes(state.activeSize));
  }
  if (q) {
    list = list.filter(p =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.description || '').toLowerCase().includes(q) ||
      (p.sku || '').toLowerCase().includes(q) ||
      (p.category_name || '').toLowerCase().includes(q)
    );
  }

  switch (state.sort) {
    case 'price_asc':
      list.sort((a, b) => a.price - b.price);
      break;
    case 'price_desc':
      list.sort((a, b) => b.price - a.price);
      break;
    case 'newest':
      list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      break;
    case 'rating':
      list.sort((a, b) => (b.rating - a.rating) || (b.review_count - a.review_count));
      break;
    default:
      list.sort((a, b) => Number(b.featured) - Number(a.featured) || a.id - b.id);
  }

  state.filteredProducts = list;
  renderProducts();
}

// Product list structured data for Google (JSON-LD). Google reads this after the page renders.
function updateProductSchema(list) {
  let el = document.getElementById('q7ProductSchema');
  if (!el) {
    el = document.createElement('script');
    el.type = 'application/ld+json';
    el.id = 'q7ProductSchema';
    document.head.appendChild(el);
  }
  if (!Array.isArray(list) || list.length === 0) {
    el.textContent = '';
    return;
  }
  const data = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'The Q7 Collection',
    itemListElement: list.slice(0, 30).map((p, i) => {
      let image = mediaUrl(p.image_url);
      try { image = /^https?:\/\//.test(image) ? image : new URL(image, location.href).href; } catch { /* keep as is */ }
      const productUrl = `${location.origin}/#product-${p.id}`;
      const item = {
        '@type': 'Product',
        name: p.name,
        sku: p.sku || String(p.id),
        description: p.description || undefined,
        category: p.category_name || undefined,
        image,
        url: productUrl,
        brand: { '@type': 'Brand', name: state.settings.brand_name || 'Q7 Brothers' },
        offers: {
          '@type': 'Offer',
          price: Number(p.price),
          priceCurrency: state.settings.currency_code || 'INR',
          availability: p.stock_qty > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
          itemCondition: 'https://schema.org/NewCondition',
          url: productUrl
        }
      };
      if (Number(p.review_count) > 0) {
        item.aggregateRating = {
          '@type': 'AggregateRating',
          ratingValue: Number(p.rating || 0),
          reviewCount: Number(p.review_count)
        };
      }
      return { '@type': 'ListItem', position: i + 1, item };
    })
  };
  el.textContent = JSON.stringify(data);
}

function isNewProduct(p) {
  if (!p || !p.created_at) return false;
  const t = new Date(p.created_at).getTime();
  if (!Number.isFinite(t)) return false;
  return Date.now() - t < 14 * 24 * 60 * 60 * 1000;
}

function renderProducts() {
  const grid = $('productGrid');
  const empty = $('emptyCatalog');
  const list = state.filteredProducts;

  $('catalogCountText').textContent = `Showing ${list.length} of ${state.products.length} live products`;
  updateProductSchema(list);

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  grid.innerHTML = list.map(p => {
    const outOfStock = p.stock_qty <= 0;
    const lowStock = !outOfStock && p.stock_qty <= p.low_stock_threshold;
    const discountPct = p.compare_price && p.compare_price > p.price
      ? Math.round(((p.compare_price - p.price) / p.compare_price) * 100)
      : 0;
    const wished = state.wishlist.includes(p.id);

    return `
      <article class="product-card" data-product-id="${p.id}">
        <div class="product-media" data-open-pdp="${p.id}">
          <img src="${esc(mediaUrl(p.image_url))}" alt="${esc(p.name)}" loading="lazy" decoding="async" />
          <div class="badge-stack">
            ${p.badge ? `<span class="prod-badge ${p.badge === 'SALE' ? 'sale' : ''}">${esc(p.badge)}</span>` : ''}
            ${isNewProduct(p) && String(p.badge || '').toUpperCase() !== 'NEW' ? '<span class="prod-badge new">NEW</span>' : ''}
            ${outOfStock ? '<span class="prod-badge out">OUT OF STOCK</span>' : ''}
            ${lowStock ? `<span class="prod-badge low">ONLY ${p.stock_qty} LEFT</span>` : ''}
          </div>
          <button class="wish-float ${wished ? 'active' : ''}" data-wish="${p.id}" title="Save to wishlist" aria-label="Toggle wishlist">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="${wished ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          </button>
        </div>

        <div class="product-body">
          <div class="prod-meta-top">
            <span>${esc(p.category_name || 'Q7 Drop')}</span>
            <span class="prod-rating">${Number(p.review_count || 0) > 0 ? `★ ${Number(p.rating || 0).toFixed(1)} (${p.review_count})` : 'No reviews yet'}</span>
          </div>
          <h3 class="prod-title" data-open-pdp="${p.id}">${esc(p.name)}</h3>
          <p class="prod-desc">${esc(p.description)}</p>
          <div class="prod-price-row">
            <span class="prod-price">${formatMoney(p.price)}</span>
            ${p.compare_price && p.compare_price > p.price ? `<span class="prod-compare">${formatMoney(p.compare_price)}</span>` : ''}
            ${discountPct > 0 ? `<span class="prod-discount">${discountPct}% OFF</span>` : ''}
          </div>
          ${Array.isArray(p.sizes) && p.sizes.length ? `<div class="prod-sizes">Sizes: ${p.sizes.map(s => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
          <div class="prod-footer">
            <button class="btn-gold btn-sm" data-quick-add="${p.id}" ${outOfStock ? 'disabled' : ''}>
              ${outOfStock ? 'Sold Out' : 'Add to Bag'}
            </button>
            <button class="btn-outline btn-sm" data-open-pdp="${p.id}">View</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('[data-open-pdp]').forEach(el => {
    el.addEventListener('click', () => openProductModal(Number(el.dataset.openPdp)));
  });

  grid.querySelectorAll('[data-quick-add]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = state.products.find(x => x.id === Number(btn.dataset.quickAdd));
      if (!p || p.stock_qty <= 0) return;
      addToBag(p, (p.sizes && p.sizes[0]) || 'M', (p.colors && p.colors[0] && p.colors[0].name) || 'Default', 1, () => {
        toast(`Added "${p.name}" to your bag`, 'success');
        openCart();
      });
    });
  });

  grid.querySelectorAll('[data-wish]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.wish);
      if (!isSignedIn()) {
        promptSignIn('Sign in to your account to save items to your wishlist.', () => {
          const nowWished = toggleWishlist(id);
          renderWishlistBadge();
          renderProducts();
          toast(nowWished ? 'Saved to wishlist' : 'Removed from wishlist', 'success');
        });
        return;
      }
      const nowWished = toggleWishlist(id);
      renderWishlistBadge();
      renderProducts();
      toast(nowWished ? 'Saved to wishlist' : 'Removed from wishlist');
    });
  });
}

function renderTopRated() {
  const grid = $('topRatedGrid');
  const empty = $('topRatedEmpty');
  if (!grid) return;
  const rated = [...state.products]
    .filter(p => Number(p.review_count) > 0 && Number(p.rating) > 0)
    .sort((a, b) => (Number(b.rating) - Number(a.rating)) || (Number(b.review_count) - Number(a.review_count)))
    .slice(0, 6);
  if (rated.length === 0) {
    grid.innerHTML = '';
    empty?.classList.remove('hidden');
    return;
  }
  empty?.classList.add('hidden');
  // Reuse product card markup by temporarily rendering into a wrapper then moving.
  const tmp = document.createElement('div');
  const savedFiltered = state.filteredProducts;
  state.filteredProducts = rated;
  // Build cards manually to avoid clobbering main grid
  grid.innerHTML = rated.map(p => {
    const outOfStock = p.stock_qty <= 0;
    const lowStock = !outOfStock && p.stock_qty <= p.low_stock_threshold;
    const discountPct = p.compare_price && p.compare_price > p.price
      ? Math.round(((p.compare_price - p.price) / p.compare_price) * 100)
      : 0;
    const wished = state.wishlist.includes(p.id);
    return `
      <article class="product-card" data-product-id="${p.id}">
        <div class="product-media" data-open-pdp="${p.id}">
          <img src="${esc(mediaUrl(p.image_url))}" alt="${esc(p.name)}" loading="lazy" decoding="async" />
          <div class="badge-stack">
            ${p.badge ? `<span class="prod-badge ${p.badge === 'SALE' ? 'sale' : ''}">${esc(p.badge)}</span>` : ''}
            ${isNewProduct(p) && String(p.badge || '').toUpperCase() !== 'NEW' ? '<span class="prod-badge new">NEW</span>' : ''}
            ${outOfStock ? '<span class="prod-badge out">OUT OF STOCK</span>' : ''}
            ${lowStock ? `<span class="prod-badge low">ONLY ${p.stock_qty} LEFT</span>` : ''}
          </div>
          <button class="wish-float ${wished ? 'active' : ''}" data-wish="${p.id}" title="Save to wishlist" aria-label="Toggle wishlist">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="${wished ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          </button>
        </div>
        <div class="product-body">
          <div class="prod-meta-top">
            <span>${esc(p.category_name || 'Q7 Drop')}</span>
            <span class="prod-rating">★ ${Number(p.rating || 0).toFixed(1)} (${p.review_count})</span>
          </div>
          <h3 class="prod-title" data-open-pdp="${p.id}">${esc(p.name)}</h3>
          <p class="prod-desc">${esc(p.description)}</p>
          <div class="prod-price-row">
            <span class="prod-price">${formatMoney(p.price)}</span>
            ${p.compare_price && p.compare_price > p.price ? `<span class="prod-compare">${formatMoney(p.compare_price)}</span>` : ''}
            ${discountPct > 0 ? `<span class="prod-discount">${discountPct}% OFF</span>` : ''}
          </div>
          ${Array.isArray(p.sizes) && p.sizes.length ? `<div class="prod-sizes">Sizes: ${p.sizes.map(s => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
          <div class="prod-footer">
            <button class="btn-gold btn-sm" data-quick-add="${p.id}" ${outOfStock ? 'disabled' : ''}>
              ${outOfStock ? 'Sold Out' : 'Add to Bag'}
            </button>
            <button class="btn-outline btn-sm" data-open-pdp="${p.id}">View</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('[data-open-pdp]').forEach(el => {
    el.addEventListener('click', () => openProductModal(Number(el.dataset.openPdp)));
  });
  grid.querySelectorAll('[data-quick-add]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = state.products.find(x => x.id === Number(btn.dataset.quickAdd));
      if (!p || p.stock_qty <= 0) return;
      addToBag(p, (p.sizes && p.sizes[0]) || 'M', (p.colors && p.colors[0] && p.colors[0].name) || 'Default', 1, () => {
        toast(`Added "${p.name}" to your bag`, 'success');
        openCart();
      });
    });
  });
  grid.querySelectorAll('[data-wish]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.wish);
      if (!isSignedIn()) {
        promptSignIn('Sign in to your account to save items to your wishlist.', () => {
          const nowWished = toggleWishlist(id);
          renderWishlistBadge();
          renderTopRated();
          toast(nowWished ? 'Saved to wishlist' : 'Removed from wishlist', 'success');
        });
        return;
      }
      const nowWished = toggleWishlist(id);
      renderWishlistBadge();
      renderTopRated();
      toast(nowWished ? 'Saved to wishlist' : 'Removed from wishlist');
    });
  });
  state.filteredProducts = savedFiltered;
}

function renderPdpRelated(p) {
  const grid = $('pdpRelatedGrid');
  const block = $('pdpRelatedBlock');
  if (!grid || !block) return;
  const sameCat = state.products
    .filter(x => x.id !== p.id && (x.category_slug || '') === (p.category_slug || ''));
  const others = state.products.filter(x => x.id !== p.id && (x.category_slug || '') !== (p.category_slug || ''));
  const related = sameCat.concat(others).slice(0, 4);
  if (related.length === 0) { block.classList.add('hidden'); return; }
  const items = related;
  grid.innerHTML = items.map(x => `
    <button type="button" class="pdp-related-card" data-pdp-related="${x.id}">
      <img src="${esc(mediaUrl(x.image_url))}" alt="${esc(x.name)}" loading="lazy" decoding="async" />
      <span class="pdp-related-name">${esc(x.name)}</span>
      <span class="pdp-related-price">${formatMoney(x.price)}</span>
    </button>
  `).join('');
  grid.querySelectorAll('[data-pdp-related]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.pdpRelated);
      closeModal('productModal');
      setTimeout(() => openProductModal(id), 120);
    });
  });
}

function renderCartBadge() {
  const { count } = getCartTotals();
  $('cartCount').textContent = count;
  $('drawerCartCount').textContent = count;
}

function renderWishlistBadge() {
  const el = $('wishlistCount');
  el.textContent = state.wishlist.length;
  el.classList.toggle('hidden', state.wishlist.length === 0);
}

function renderCart() {
  renderCartBadge();
  const container = $('cartItems');
  const totals = getCartTotals();

  if (totals.freeShippingRemaining <= 0 && state.cart.length > 0) {
    $('shippingProgressText').innerHTML = '🎉 You unlocked <strong class="gold-text">FREE Shipping</strong>!';
    $('shippingProgressFill').style.width = '100%';
  } else {
    const pct = Math.min(100, (totals.subtotal / Math.max(1, totals.freeThreshold)) * 100);
    $('shippingProgressText').innerHTML = `Add <strong>${formatMoney(totals.freeShippingRemaining)}</strong> more for FREE shipping`;
    $('shippingProgressFill').style.width = `${pct}%`;
  }

  if (state.cart.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3>Your bag is empty</h3>
        <p>Add a premium Q7 tee or jersey to get started.</p>
      </div>
    `;
    $('checkoutBtn').disabled = true;
  } else {
    $('checkoutBtn').disabled = false;
    container.innerHTML = state.cart.map(item => `
      <div class="cart-item">
        <img src="${esc(mediaUrl(item.image_url))}" alt="${esc(item.name)}" decoding="async" />
        <div>
          <div class="cart-item-title">${esc(item.name)}</div>
          <div class="cart-item-meta">Size: ${esc(item.size)} • ${esc(item.color)}</div>
          <div class="cart-item-bottom">
            <div class="qty-stepper">
              <button data-cart-dec="${esc(item.key)}">−</button>
              <span>${item.qty}</span>
              <button data-cart-inc="${esc(item.key)}">+</button>
            </div>
            <strong>${formatMoney(item.price * item.qty)}</strong>
          </div>
          <button class="remove-link" data-cart-rm="${esc(item.key)}">Remove</button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('[data-cart-dec]').forEach(btn => {
      btn.addEventListener('click', () => {
        updateCartQty(btn.dataset.cartDec, -1);
        renderCart();
      });
    });
    container.querySelectorAll('[data-cart-inc]').forEach(btn => {
      btn.addEventListener('click', () => {
        updateCartQty(btn.dataset.cartInc, 1);
        renderCart();
      });
    });
    container.querySelectorAll('[data-cart-rm]').forEach(btn => {
      btn.addEventListener('click', () => {
        removeFromCart(btn.dataset.cartRm);
        renderCart();
      });
    });
  }

  if (state.coupon) {
    const c = state.coupon;
    $('appliedCouponBadge').classList.remove('hidden');
    const remaining = Number(c.min_order || 0) - totals.couponEligible;
    const moreItems = Number(c.min_items || 0) - totals.count;
    const note = c.description ? ` — ${c.description}` : '';
    const restricted = c.applies_to && c.applies_to !== 'all' && totals.couponEligible <= 0;
    if (restricted) {
      $('appliedCouponText').textContent = `Code ${c.code} applied — add a selected ${c.applies_to === 'categories' ? 'category item' : 'product'} to use it${note}`;
    } else if (moreItems > 0) {
      $('appliedCouponText').textContent = `Code ${c.code} applied — add ${moreItems} more item${moreItems > 1 ? 's' : ''} to use it${note}`;
    } else if (remaining > 0) {
      $('appliedCouponText').textContent = `Code ${c.code} applied — add ${formatMoney(remaining)} more to use it${note}`;
    } else if (c.type === 'shipping') {
      $('appliedCouponText').textContent = `Code ${c.code} applied (free shipping)${note}`;
    } else if (c.type === 'percent') {
      const pct = couponEffectivePercent(c, totals.couponEligible);
      const cap = Number(c.max_discount) > 0 ? `, up to ${formatMoney(c.max_discount)}` : '';
      $('appliedCouponText').textContent = `Code ${c.code} applied (${pct}% off${cap})${note}`;
    } else {
      $('appliedCouponText').textContent = `Code ${c.code} applied (${formatMoney(c.value)} off)${note}`;
    }
  } else {
    $('appliedCouponBadge').classList.add('hidden');
  }

  $('cartSubtotal').textContent = formatMoney(totals.subtotal);
  $('cartDiscount').textContent = `-${formatMoney(totals.discount)}`;
  $('cartDiscountRow').classList.toggle('hidden', totals.discount <= 0);
  $('cartShipping').textContent = totals.shipping === 0 ? 'FREE' : formatMoney(totals.shipping);
  $('cartTax').textContent = formatMoney(totals.tax);
  $('cartTaxRow').classList.toggle('hidden', totals.tax <= 0);
  $('cartTotal').textContent = formatMoney(totals.total);
  if ($('cartShipNote')) {
    $('cartShipNote').textContent = `Ships in 2–3 working days • Free shipping over ${formatMoney(totals.freeThreshold)}`;
  }
}

// ==================== PRODUCT DETAIL MODAL ====================

const PDP_CACHE_KEY = 'q7_pdp_cache_v1';

function readPdpCache() {
  try {
    const raw = localStorage.getItem(PDP_CACHE_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

function writePdpCache(id, data) {
  try {
    const cache = readPdpCache();
    cache[id] = data;
    const ids = Object.keys(cache);
    if (ids.length > 20) delete cache[ids[0]];
    localStorage.setItem(PDP_CACHE_KEY, JSON.stringify(cache));
  } catch { /* ignore quota */ }
}

async function openProductModal(productId) {
  const body = $('productModalBody');
  openModal('productModal');
  body.dataset.pdpId = String(productId);
  try { history.replaceState(null, '', `#product-${productId}`); } catch { /* keep the page URL */ }

  // Show saved details at once, then fetch fresh details in the background.
  const cached = readPdpCache()[productId];
  if (cached) {
    renderProductModal(body, productId, cached);
  } else {
    body.innerHTML = `
      <div class="pdp-skeleton" aria-hidden="true">
        <div class="pdp-grid">
          <div class="pdp-skeleton-media">
            <div class="skeleton pdp-skeleton-img"></div>
            <div class="pdp-skeleton-thumbs">
              <span class="skeleton"></span><span class="skeleton"></span><span class="skeleton"></span>
            </div>
          </div>
          <div class="pdp-skeleton-info">
            <span class="skeleton sk-line sk-w-30"></span>
            <span class="skeleton sk-title-lg sk-w-90"></span>
            <span class="skeleton sk-line sk-price sk-w-40"></span>
            <span class="skeleton sk-line"></span>
            <span class="skeleton sk-line sk-w-90"></span>
            <span class="skeleton sk-line sk-w-70"></span>
            <div class="pdp-skeleton-actions">
              <span class="skeleton sk-btn sk-btn-sm"></span>
              <span class="skeleton sk-btn sk-btn-sm"></span>
            </div>
          </div>
        </div>
      </div>
      <p class="sr-only" role="status">Loading product details...</p>`;
  }

  try {
    const data = await api.getProduct(productId);
    writePdpCache(productId, data);
    const stillOpen = body.dataset.pdpId === String(productId) && !$('productModal').classList.contains('hidden');
    if (stillOpen) renderProductModal(body, productId, data);
  } catch (err) {
    if (!cached) {
      body.innerHTML = `<p style="padding:30px;color:var(--danger)">${esc(err.message)}</p>`;
    }
  }
}

function renderProductModal(body, productId, data) {
  {
    const { product: p, reviews, review_status: reviewStatus = 'guest' } = data;
    let selectedSize = (p.sizes && p.sizes[0]) || 'M';
    let selectedColor = (p.colors && p.colors[0] && p.colors[0].name) || 'Default';
    let qty = 1;
    const gallery = p.gallery && p.gallery.length ? p.gallery : [p.image_url];
    const outOfStock = p.stock_qty <= 0;
    const reviewAvg = reviews.length
      ? reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / reviews.length
      : 0;
    const ratingLabel = reviews.length
      ? `★ ${reviewAvg.toFixed(1)} (${reviews.length} review${reviews.length === 1 ? '' : 's'})`
      : 'No reviews yet';

    // Only a customer with a delivered order can write a review.
    let reviewActionHtml = '';
    const reviewNote = (title, text, btnHtml = '') => `
      <div class="review-note">
        <strong>${title}</strong>
        <p>${text}</p>
        ${btnHtml}
      </div>`;
    if (reviewStatus === 'eligible') {
      reviewActionHtml = `
        <form id="reviewForm" class="stack-form" style="margin-top:16px;padding:16px;background:var(--bg-card);border:1px solid var(--border);border-radius:12px">
          <strong style="font-size:13px">Write a Review</strong>
          <div class="form-grid-2">
            <div class="form-group">
              <label>Your Name</label>
              <input type="text" id="revName" value="${esc(state.user?.name || '')}" readonly style="opacity:.75" required />
            </div>
            <div class="form-group">
              <label>Rating</label>
              ${starRatingHtml('revRating')}
            </div>
          </div>
          <div class="form-group">
            <label>Headline</label>
            <input type="text" id="revTitle" placeholder="Sum up your experience" />
          </div>
          <div class="form-group">
            <label>Review</label>
            <textarea id="revComment" rows="2" placeholder="How is the fit, fabric, and print quality?" required></textarea>
          </div>
          <button type="submit" class="btn-outline btn-sm">Submit Review</button>
        </form>
      `;
    } else if (reviewStatus === 'reviewed') {
      reviewActionHtml = reviewNote('Thank you for your review!', 'You already shared your experience for this product.');
    } else if (reviewStatus === 'awaiting_delivery') {
      reviewActionHtml = reviewNote('Review after delivery', 'Your order is on the way. You can write a review after the order is delivered.');
    } else if (reviewStatus === 'guest') {
      reviewActionHtml = reviewNote('Bought this product?', 'Sign in to write a review. Only customers who bought this product can review it.', '<button type="button" class="btn-outline btn-sm" id="reviewSignInBtn">Sign In</button>');
    } else {
      reviewActionHtml = reviewNote('Only verified buyers can review', 'Please buy this product first. You can write a review after the order is delivered.');
    }

    body.innerHTML = `
      <div class="pdp-grid">
        <div>
          <img id="pdpMainImg" src="${esc(mediaUrl(gallery[0]))}" alt="${esc(p.name)}" class="pdp-main-img" fetchpriority="high" decoding="async" />
          ${gallery.length > 1 ? `
            <div class="pdp-thumbs">
              ${gallery.map((g, i) => `<img src="${esc(mediaUrl(g))}" class="pdp-thumb ${i === 0 ? 'active' : ''}" data-thumb="${esc(mediaUrl(g))}" loading="lazy" decoding="async" />`).join('')}
            </div>
          ` : ''}
        </div>
        <div>
          <span class="eyebrow">${esc(p.category_name || 'Q7 Brothers')} • SKU: ${esc(p.sku)}</span>
          <h2 class="modal-title">${esc(p.name)}</h2>
          <div class="prod-price-row" style="margin:8px 0 14px">
            <span class="prod-price" style="font-size:28px">${formatMoney(p.price)}</span>
            ${p.compare_price && p.compare_price > p.price ? `<span class="prod-compare" style="font-size:16px">${formatMoney(p.compare_price)}</span>` : ''}
            <button type="button" class="prod-rating pdp-rating-jump" id="pdpRatingJump" style="margin-left:auto" title="Go to customer reviews">${ratingLabel}</button>
          </div>
          <p style="color:var(--text-muted);font-size:14px;margin-bottom:14px">${esc(p.description)}</p>

          <div class="pdp-specs">
            <div class="spec-box"><strong>Material</strong>${esc(p.material)}</div>
            <div class="spec-box"><strong>Fit</strong>${esc(p.fit)}</div>
            <div class="spec-box"><strong>Availability</strong>${outOfStock ? 'Sold out' : (p.stock_qty <= p.low_stock_threshold ? `Only ${p.stock_qty} left in stock` : 'In stock')}</div>
            <div class="spec-box"><strong>Dispatch</strong>Within 24 hours</div>
          </div>
          <div class="pdp-trust">
            <span>✓ Cash on Delivery</span>
            <span>✓ UPI / QR</span>
            <span>✓ Free shipping over ${formatMoney(freeShipThreshold())}</span>
            <span>✓ Verified buyer reviews</span>
          </div>

          <div style="margin:14px 0">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <strong style="font-size:12px;text-transform:uppercase;letter-spacing:.08em">Select Size</strong>
              <button type="button" id="pdpSizeGuide" style="background:none;border:none;color:var(--gold-bright);font-size:12px;cursor:pointer;font-weight:700">Size Guide</button>
            </div>
            <div class="size-row" id="pdpSizes">
              ${(p.sizes || ['M']).map((sz, i) => `<button type="button" class="size-chip ${i === 0 ? 'active' : ''}" data-sz="${esc(sz)}" ${outOfStock ? 'disabled' : ''}>${esc(sz)}</button>`).join('')}
            </div>
            ${outOfStock ? '<p class="form-hint" style="margin-top:6px">This product is sold out right now. Check back soon or pick another style.</p>' : ''}
          </div>

          <div style="margin:14px 0">
            <strong style="font-size:12px;text-transform:uppercase;letter-spacing:.08em">Color</strong>
            <div class="color-row" id="pdpColors">
              ${(p.colors || [{ name: 'Obsidian Black', hex: '#111' }]).map((c, i) => `
                <button type="button" class="color-chip ${i === 0 ? 'active' : ''}" data-color="${esc(c.name)}">
                  <span class="color-dot" style="background:${esc(c.hex)}"></span>
                  <span>${esc(c.name)}</span>
                </button>
              `).join('')}
            </div>
          </div>

          <div style="display:flex;gap:12px;align-items:center;margin-top:20px">
            <div class="qty-stepper" style="height:46px">
              <button type="button" id="pdpQtyDec" style="height:44px;width:36px">−</button>
              <span id="pdpQtyVal" style="padding:0 14px;font-size:15px">1</span>
              <button type="button" id="pdpQtyInc" style="height:44px;width:36px">+</button>
            </div>
            <button type="button" class="btn-gold" style="flex:1;height:46px" id="pdpAddBtn" ${outOfStock ? 'disabled' : ''}>
              ${outOfStock ? 'Out of Stock' : `Add to Bag • ${formatMoney(p.price)}`}
            </button>
          </div>
          <p class="ship-note">Free shipping over ${formatMoney(freeShipThreshold())} • Ships in 2–3 working days</p>
          <a class="wa-help-link" href="${esc(whatsAppUrl(`Hi Q7 Brothers, I want to know more about "${p.name}" (${formatMoney(p.price)}).`))}" target="_blank" rel="noopener">Ask about this product on WhatsApp</a>
        </div>
      </div>

      <div class="reviews-block" id="pdpReviews">
        <button type="button" class="reviews-toggle" id="pdpReviewsToggle" aria-expanded="false" aria-controls="pdpReviewsPanel">
          <span>Customer Reviews (${reviews.length})</span>
          <span class="reviews-caret" aria-hidden="true">▾</span>
        </button>
        <div class="reviews-panel hidden" id="pdpReviewsPanel">
        <div id="pdpReviewsList">
          ${reviews.length ? reviews.map(r => `
            <div class="review-card">
              <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px">
                <strong>${esc(r.customer_name)} <span style="color:#4ade80;font-weight:600">✓ Verified</span></strong>
                <span class="gold-text">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span>
              </div>
              ${r.title ? `<div style="font-weight:700;font-size:13.5px;margin-bottom:3px">${esc(r.title)}</div>` : ''}
              <p style="font-size:13px;color:var(--text-muted)">${esc(r.comment)}</p>
            </div>
          `).join('') : '<p style="color:var(--text-muted);font-size:13px">Be the first to review this piece!</p>'}
        </div>

                ${reviewActionHtml}
      </div>
      </div>
      <div class="pdp-related" id="pdpRelatedBlock">
        <h3 class="pdp-related-title">You may also like</h3>
        <div class="pdp-related-grid" id="pdpRelatedGrid"></div>
      </div>
    `;

    initStarRating(body.querySelector('#reviewForm .star-rating'));
    renderPdpRelated(p);

    const reviewsPanel = $('pdpReviewsPanel');
    const reviewsToggle = $('pdpReviewsToggle');
    const setReviewsOpen = (open) => {
      reviewsPanel.classList.toggle('hidden', !open);
      reviewsToggle.setAttribute('aria-expanded', String(open));
      reviewsToggle.classList.toggle('open', open);
    };
    reviewsToggle.addEventListener('click', () => setReviewsOpen(reviewsPanel.classList.contains('hidden')));
    $('pdpRatingJump')?.addEventListener('click', () => {
      setReviewsOpen(true);
      $('pdpReviews').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    body.querySelectorAll('.pdp-thumb').forEach(th => {
      th.addEventListener('click', () => {
        body.querySelectorAll('.pdp-thumb').forEach(x => x.classList.remove('active'));
        th.classList.add('active');
        $('pdpMainImg').src = th.dataset.thumb;
      });
    });

    body.querySelectorAll('[data-sz]').forEach(btn => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('[data-sz]').forEach(x => x.classList.remove('active'));
        btn.classList.add('active');
        selectedSize = btn.dataset.sz;
      });
    });

    body.querySelectorAll('[data-color]').forEach(btn => {
      btn.addEventListener('click', () => {
        body.querySelectorAll('[data-color]').forEach(x => x.classList.remove('active'));
        btn.classList.add('active');
        selectedColor = btn.dataset.color;
      });
    });

    $('pdpSizeGuide')?.addEventListener('click', () => openModal('sizeGuideModal'));
    $('pdpQtyDec')?.addEventListener('click', () => {
      if (qty > 1) qty -= 1;
      $('pdpQtyVal').textContent = qty;
    });
    $('pdpQtyInc')?.addEventListener('click', () => {
      if (qty < p.stock_qty) qty += 1;
      $('pdpQtyVal').textContent = qty;
    });
    $('pdpAddBtn')?.addEventListener('click', () => {
      addToBag(p, selectedSize, selectedColor, qty, () => {
        closeModal('productModal');
        toast(`Added ${qty}× "${p.name}" to your bag`, 'success');
        openCart();
      });
    });

    $('reviewSignInBtn')?.addEventListener('click', () => {
      promptSignIn('Sign in to your account to write a review.', () => openProductModal(p.id));
    });

    $('reviewForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.submitReview(p.id, {
          customer_name: $('revName').value.trim(),
          rating: Number($('reviewForm').querySelector('input[name="revRating"]:checked')?.value || 5),
          title: $('revTitle').value.trim(),
          comment: $('revComment').value.trim()
        });
        toast('Thank you! Your review has been published.', 'success');
        await loadProducts();
        openProductModal(p.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }
}

// ==================== CHECKOUT MODAL ====================

// ==================== UPI PAYMENT HELPERS ====================

function isPendingUpiOrder(order) {
  return String(order.payment_method || '').toUpperCase() === 'UPI'
    && String(order.payment_status || 'pending') !== 'paid'
    && order.status !== 'cancelled';
}

function paymentStatusText(order) {
  if (String(order.payment_method || '').toUpperCase() !== 'UPI') return 'Cash on Delivery';
  const ps = String(order.payment_status || 'pending');
  if (ps === 'paid') return 'Paid';
  if (ps === 'submitted') return 'UTR submitted — checking';
  return 'Payment pending';
}

// True on phones and tablets, where the customer pays in a UPI app on the same device.
function isMobileUpi() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
}

// Build app links from the server UPI link. The amount and order number stay the same.
function upiAppLinks(link) {
  const m = String(link || '').match(/^upi:\/\/pay\?(.+)$/i);
  if (!m) return null;
  const q = m[1];
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  return {
    gpay: `${ios ? 'gpay' : 'tez'}://upi/pay?${q}`,
    phonepe: `phonepe://pay?${q}`,
    paytm: `paytmmp://pay?${q}`,
    any: link
  };
}

// Show a return hint after the customer comes back from the UPI app.
function wireUpiAppReturn(root) {
  if (!root || root.dataset.upiReturnWired === '1') return;
  root.dataset.upiReturnWired = '1';
  root.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('[data-upi-app]');
    if (!a) return;
    const block = a.closest('.upi-pay');
    if (block) block.dataset.upiLaunched = '1';
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    root.querySelectorAll('.upi-pay[data-upi-launched="1"]').forEach(block => {
      block.dataset.upiLaunched = '';
      const note = block.querySelector('.upi-return-note');
      if (note) note.hidden = false;
    });
  });
}

function upiPaymentBlockHtml(order) {
  const submitted = String(order.payment_status) === 'submitted';
  const apps = isMobileUpi() && order.upi_link ? upiAppLinks(order.upi_link) : null;
  return `
    <div class="upi-pay">
      <h2 class="modal-title">${order.upi_link ? 'Complete Your UPI Payment' : 'Payment Pending'}</h2>
      <p class="modal-subtitle">Order <strong class="gold-text">${esc(order.order_number)}</strong> • <span data-upi-state>${esc(paymentStatusText(order))}</span></p>
      <div class="upi-amount">${formatMoney(order.total)}</div>
      ${apps
        ? `<p class="upi-note">Tap your UPI app below. The amount and order number fill in by themselves.</p>
           <div class="upi-apps">
             <a class="btn-gold btn-block" href="${esc(apps.gpay)}" data-upi-app="gpay" rel="noopener">Pay with Google Pay</a>
             <a class="btn-outline btn-block" href="${esc(apps.phonepe)}" data-upi-app="phonepe" rel="noopener">Pay with PhonePe</a>
             <a class="btn-outline btn-block" href="${esc(apps.paytm)}" data-upi-app="paytm" rel="noopener">Pay with Paytm</a>
             <a class="btn-outline btn-block" href="${esc(apps.any)}" data-upi-app="any" rel="noopener">Other UPI App</a>
           </div>`
        : order.upi_link
          ? `${order.upi_qr ? `<div class="upi-qr"><img src="${order.upi_qr}" alt="UPI QR code for order ${esc(order.order_number)}" /></div>` : ''}
             <p class="upi-note">Scan this QR with any UPI app on your phone. The amount is fixed for this order.</p>`
          : `<p class="upi-note">UPI payment details are not available right now. Please contact support.</p>`}
      ${order.upi_id ? `<p class="upi-note">${apps ? 'Button not working?' : 'QR not working?'} Open your UPI app, choose Pay to UPI ID, and enter <strong style="user-select:all">${esc(order.upi_id)}</strong> with the amount ${formatMoney(order.total)}.</p>` : ''}
      <p class="upi-note upi-return-note" hidden>Welcome back. If your payment is done, enter the UTR below and tap Submit. We check it in our bank statement.</p>
      <form id="upiUtrForm" class="stack-form" style="margin-top:16px">
        <div class="form-group">
          <label for="upiUtr">UTR / Reference Number *</label>
          <input type="text" id="upiUtr" value="${esc(order.upi_utr || '')}" placeholder="UTR from your payment app" autocomplete="off" required minlength="6" maxlength="30" ${submitted ? 'disabled' : ''} />
        </div>
        <button type="submit" class="btn-outline btn-block" id="upiUtrBtn" ${submitted ? 'disabled' : ''}>${submitted ? 'UTR Submitted' : "I've Paid — Submit UTR"}</button>
      </form>
      <p class="upi-note">We ship after we check the payment in our bank statement. Enter the UTR to help us find it faster.</p>
    </div>
  `;
}

// Update the payment status text on screen after the customer submits the UTR.
function refreshUpiStatusText(root, order) {
  if (!root) return;
  const label = paymentStatusText(order);
  root.querySelectorAll('[data-upi-state], [data-upi-status]').forEach(el => { el.textContent = label; });
}

function wireUpiUtrForm(order, onUpdated) {
  const form = $('upiUtrForm');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('upiUtr');
    const btn = $('upiUtrBtn');
    const utrValue = (input?.value || '').trim();
    if (!utrValue) {
      toast('Enter the UTR / reference number from your payment app.', 'error');
      input?.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const res = await api.submitUtr(order.order_number, utrValue);
      if (res.order) Object.assign(order, res.order);
      if (input) input.disabled = true;
      btn.textContent = 'UTR Submitted';
      toast(res.message || 'UTR saved. We will check the payment.', 'success');
      if (onUpdated) onUpdated(order);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "I've Paid — Submit UTR";
      toast(err.message, 'error');
    }
  });
}

function openUpiPaymentModal(order) {
  closeModal('accountModal');
  const body = $('checkoutModalBody');
  const items = Array.isArray(order.items) ? order.items : [];
  body.innerHTML = `
    <div class="order-success">
      ${upiPaymentBlockHtml(order)}
      <div class="order-receipt-card">
        <div class="receipt-row"><span>Order Number</span><strong class="gold-text">${esc(order.order_number)}</strong></div>
        <div class="receipt-row"><span>Total</span><strong>${formatMoney(order.total)}</strong></div>
        <div class="receipt-row"><span>Payment Status</span><strong data-upi-status>${esc(paymentStatusText(order))}</strong></div>
        ${items.length ? `<div class="receipt-items">${items.map(i => `
          <div class="receipt-item">
            <span class="receipt-item-name">${esc(i.product_name)}<small>Size ${esc(i.size)} • ${esc(i.color)} • Qty ${Number(i.qty) || 1}</small></span>
            <strong>${formatMoney(i.line_total)}</strong>
          </div>`).join('')}</div>` : ''}
      </div>
      <div class="order-success-actions">
        <button type="button" class="btn-outline btn-block" id="receiptOrderBtn">View / Download Receipt</button>
        <button type="button" class="btn-gold btn-block" id="doneOrderBtn">Continue Shopping</button>
      </div>
    </div>
  `;
  wireUpiUtrForm(order, (updated) => refreshUpiStatusText(body, updated));
  wireUpiAppReturn(body);
  $('receiptOrderBtn')?.addEventListener('click', () => openOrderReceipt(order));
  $('doneOrderBtn')?.addEventListener('click', () => closeModal('checkoutModal'));
  openModal('checkoutModal');
}

async function openCheckoutModal() {
  if (state.cart.length === 0) return;
  if (!isSignedIn()) {
    promptSignIn('Sign in to your account to place your order.', () => openCheckoutModal());
    return;
  }
  closeCart();
  await loadSavedAddresses();
  const totals = getCartTotals();
  const body = $('checkoutModalBody');
  const u = state.user;
  const upiEnabled = state.settings && state.settings.upi_enabled === true;
  const defaultAddr = savedAddresses.find(a => a.is_default) || savedAddresses[0] || null;

  body.innerHTML = `
    <h2 class="modal-title">Secure Checkout</h2>
    <p class="modal-subtitle">Order total: <strong class="gold-text">${formatMoney(totals.total)}</strong> (${totals.count} item${totals.count > 1 ? 's' : ''})</p>
    <form id="checkoutForm" class="stack-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label>Full Name *</label>
          <input type="text" id="coName" value="${esc(u?.name || '')}" required />
        </div>
        <div class="form-group">
          <label>Phone Number *</label>
          <input type="tel" id="coPhone" value="${esc(u?.phone || '')}" placeholder="+91 98765 43210" required />
        </div>
      </div>
      <div class="form-group">
        <label>Email Address (account email) *</label>
        <input type="email" id="coEmail" value="${esc(u?.email || '')}" readonly style="opacity:.7" required />
      </div>
      ${savedAddresses.length ? `
        <div class="form-group">
          <label>Saved Addresses</label>
          <div class="addr-picker" id="checkoutAddrPicker">
            ${savedAddresses.map(a => `
              <button type="button" class="addr-pick ${defaultAddr && a.id === defaultAddr.id ? 'active' : ''}" data-addr-id="${Number(a.id)}">
                <strong>${esc(a.label || 'Home')}${a.is_default ? ' • Default' : ''}</strong>
                <span>${esc(a.address)}, ${esc(a.city)}, ${esc(a.state)} - ${esc(a.postal)}</span>
              </button>
            `).join('')}
          </div>
          <p class="form-hint">Tap a saved address to fill the form. You can edit the fields after.</p>
        </div>
      ` : ''}
      <div class="form-group">
        <label>Delivery Address *</label>
        <textarea id="coAddress" rows="2" placeholder="House / Flat, Street, Landmark" required>${esc(defaultAddr?.address || '')}</textarea>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label>City *</label>
          <input type="text" id="coCity" value="${esc(defaultAddr?.city || '')}" required />
        </div>
        <div class="form-group">
          <label>State *</label>
          <input type="text" id="coState" value="${esc(defaultAddr?.state || '')}" required />
        </div>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label>Postal / PIN Code *</label>
          <input type="text" id="coPostal" value="${esc(defaultAddr?.postal || '')}" required />
        </div>
        <div class="form-group">
          <label>Order Notes (Optional)</label>
          <input type="text" id="coNotes" placeholder="Delivery instructions" />
        </div>
      </div>
      <label class="check-line"><input type="checkbox" id="coSaveAddr" ${defaultAddr ? '' : 'checked'} /> Save this address to my account for next time</label>
      <div class="form-group">
        <label>Payment Method</label>
        <div class="radio-group" id="paymentRadios">
          <label class="radio-card selected"><input type="radio" name="pay" value="COD" checked />Cash on Delivery</label>
          ${upiEnabled ? '<label class="radio-card"><input type="radio" name="pay" value="UPI" />UPI / QR</label>' : ''}
        </div>
        ${upiEnabled ? '<p class="form-hint" style="margin-top:6px">UPI orders stay pending until we check the payment in our bank statement.</p>' : ''}
      </div>
      <button type="submit" class="btn-gold btn-block" id="placeOrderSubmit">Place Order • ${formatMoney(totals.total)}</button>
    </form>
  `;

  body.querySelectorAll('.radio-card').forEach(card => {
    card.addEventListener('click', () => {
      body.querySelectorAll('.radio-card').forEach(x => x.classList.remove('selected'));
      card.classList.add('selected');
      card.querySelector('input').checked = true;
    });
  });

  body.querySelectorAll('[data-addr-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const addr = savedAddresses.find(a => Number(a.id) === Number(btn.dataset.addrId));
      if (!addr) return;
      $('coAddress').value = addr.address || '';
      $('coCity').value = addr.city || '';
      $('coState').value = addr.state || '';
      $('coPostal').value = addr.postal || '';
      $('coSaveAddr').checked = false;
      body.querySelectorAll('.addr-pick').forEach(x => x.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  $('checkoutForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('placeOrderSubmit');
    btn.disabled = true;
    btn.textContent = 'Processing order...';
    const payMethod = body.querySelector('input[name="pay"]:checked')?.value || 'COD';

    try {
      const { order, email_sent } = await api.placeOrder({
        customer_name: $('coName').value.trim(),
        email: $('coEmail').value.trim(),
        phone: $('coPhone').value.trim(),
        address: $('coAddress').value.trim(),
        city: $('coCity').value.trim(),
        state: $('coState').value.trim(),
        postal_code: $('coPostal').value.trim(),
        payment_method: payMethod,
        coupon_code: state.coupon ? state.coupon.code : '',
        notes: $('coNotes').value.trim(),
        items: state.cart.map(i => ({
          product_id: i.product_id,
          product_name: i.name,
          sku: i.sku,
          size: i.size,
          color: i.color,
          qty: i.qty,
          unit_price: i.price,
          image_url: i.image_url
        }))
      });

      // Save the address to the account when the box is ticked and the address is new.
      const addrValues = {
        label: 'Home',
        address: $('coAddress').value.trim(),
        city: $('coCity').value.trim(),
        state: $('coState').value.trim(),
        postal: $('coPostal').value.trim()
      };
      if ($('coSaveAddr')?.checked) {
        const norm = (v) => String(v || '').trim().toLowerCase();
        const exists = savedAddresses.some(a => norm(a.address) === norm(addrValues.address)
          && norm(a.city) === norm(addrValues.city)
          && norm(a.state) === norm(addrValues.state)
          && norm(a.postal) === norm(addrValues.postal));
        if (!exists) {
          api.addAddress(addrValues)
            .then(res => { if (Array.isArray(res.addresses)) savedAddresses = res.addresses; })
            .catch(() => {});
        }
      }

      clearCart();
      renderCartBadge();
      await loadProducts();
      loadHomeOrders();

      const emailSent = Boolean(email_sent);
      const payLabel = paymentLabel(order.payment_method);
      const orderItems = Array.isArray(order.items) ? order.items : [];
      const hasDiscount = Number(order.discount) > 0;
      const hasTax = Number(order.tax) > 0;
      const pendingUpi = isPendingUpiOrder(order);

      body.innerHTML = `
        <div class="order-success">
          ${pendingUpi ? upiPaymentBlockHtml(order) : `
            <div class="order-success-icon">✓</div>
            <h2 class="modal-title">Order Placed!</h2>
            <p class="modal-subtitle">Thank you, <strong>${esc(order.customer_name)}</strong>. Your Q7 Brothers gear is locked in.</p>
            <p class="order-email-note">We will confirm your order shortly. Track the status in My Account.</p>
            <p class="order-email-note">${emailSent
              ? `A confirmation email is on its way to <strong>${esc(order.email)}</strong>.`
              : `Keep your order number safe. You can find this order in <a href="./account.html" class="gold-text">My Account</a>.`}</p>
          `}
          <div class="order-receipt-card">
            <div class="receipt-row"><span>Order Number</span><strong class="gold-text">${esc(order.order_number)}</strong></div>
            <div class="receipt-row"><span>Date</span><strong>${esc(formatOrderDate(order.created_at))}</strong></div>
            <div class="receipt-row"><span>Payment</span><strong>${esc(payLabel)}</strong></div>
            ${String(order.payment_method || '').toUpperCase() === 'UPI' ? `<div class="receipt-row"><span>Payment Status</span><strong data-upi-status>${esc(paymentStatusText(order))}</strong></div>` : ''}
            <div class="receipt-row"><span>Status</span><strong class="receipt-status">${esc(orderStatusLabel(order.status))}</strong></div>
            <div class="receipt-items">
              ${orderItems.map(i => `
                <div class="receipt-item">
                  <span class="receipt-item-name">${esc(i.product_name)}<small>Size ${esc(i.size)} • ${esc(i.color)} • Qty ${Number(i.qty) || 1}</small></span>
                  <strong>${formatMoney(i.line_total)}</strong>
                </div>`).join('')}
            </div>
            <div class="receipt-total-row"><span>Subtotal</span><span>${formatMoney(order.subtotal)}</span></div>
            ${hasDiscount ? `<div class="receipt-total-row"><span>Discount</span><span class="gold-text">-${formatMoney(order.discount)}</span></div>` : ''}
            <div class="receipt-total-row"><span>Shipping</span><span>${Number(order.shipping) > 0 ? formatMoney(order.shipping) : 'Free'}</span></div>
            ${hasTax ? `<div class="receipt-total-row"><span>Tax</span><span>${formatMoney(order.tax)}</span></div>` : ''}
            <div class="receipt-total-row grand"><span>Total</span><span>${formatMoney(order.total)}</span></div>
            <div class="receipt-address">
              <strong>Deliver to</strong>
              <span>${esc(order.customer_name)}, ${esc(order.address)}, ${esc(order.city)}, ${esc(order.state)}${order.postal_code ? ` - ${esc(order.postal_code)}` : ''} • Phone: ${esc(order.phone)}</span>
            </div>
          </div>
          <div class="order-success-actions">
            <button type="button" class="btn-outline btn-block" id="receiptOrderBtn">View / Download Receipt</button>
            <button type="button" class="btn-gold btn-block" id="doneOrderBtn">Continue Shopping</button>
          </div>
        </div>
      `;
      if (pendingUpi) {
        wireUpiUtrForm(order, (updated) => { refreshUpiStatusText(body, updated); loadHomeOrders(); });
        wireUpiAppReturn(body);
      }
      $('receiptOrderBtn').addEventListener('click', () => openOrderReceipt(order));
      $('doneOrderBtn').addEventListener('click', () => closeModal('checkoutModal'));
      toast(pendingUpi ? `Order ${order.order_number} placed. Complete the UPI payment to confirm it.` : `Order ${order.order_number} placed successfully!`, 'success');
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = `Place Order • ${formatMoney(totals.total)}`;
    }
  });

  openModal('checkoutModal');
}

// ==================== ACCOUNT & WISHLIST ====================

let afterLoginAction = null;

function isSignedIn() {
  return Boolean(state.user && getAuthToken());
}

// Ask a guest to sign in, then run `onSignedIn` after a successful login or sign-up.
function promptSignIn(message, onSignedIn = null) {
  afterLoginAction = onSignedIn;
  closeCart();
  closeModal('productModal');
  closeModal('wishlistModal');
  closeModal('checkoutModal');
  openModal('accountModal');
  renderAuthForm($('accountModalBody'), 'login', message);
}

async function finishSignedIn(user) {
  state.user = user;
  applyStaffNav();
  // Load the account bag and wishlist first, then run the action that waited for sign-in.
  try {
    await Promise.all([
      syncCartWithAccount(user),
      syncWishlistWithAccount(user),
      loadSavedAddresses(),
      loadHomeOrders()
    ]);
  } catch { /* keep the local bag */ }
  syncCartWithProducts(state.products);
  renderCart();
  renderWishlistBadge();
  const next = afterLoginAction;
  afterLoginAction = null;
  closeModal('accountModal');
  if (next) next();
  // No pending action: stay on the home page after sign-in.
}

async function applyCouponCode(code) {
  try {
    const { subtotal } = getCartTotals();
    const items = state.cart.map(i => ({ product_id: i.product_id, qty: i.qty, unit_price: i.price }));
    const res = await api.validateCoupon(code, subtotal, items);
    state.coupon = res.coupon;
    state.couponDiscount = res.discount;
    $('couponInput').value = '';
    renderCart();
    toast(`Promo code ${res.coupon.code} applied!`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function openAccountModal() {
  const body = $('accountModalBody');
  openModal('accountModal');

  if (!state.user) {
    renderAuthForm(body, 'login');
    return;
  }

  body.innerHTML = `
    <h2 class="modal-title">Welcome, ${esc(state.user.name)}</h2>
    <p class="modal-subtitle">${esc(state.user.email)}</p>
    <div id="accountOrdersWrap"><p style="color:var(--text-muted)">Loading your orders...</p></div>
    <div style="margin-top:18px;display:flex;justify-content:flex-end">
      <button class="btn-outline btn-sm" id="logoutBtn">Sign Out</button>
    </div>
  `;

  $('logoutBtn').addEventListener('click', async () => {
    try { await api.logout(); } catch { /* ignore */ }
    setAuthToken('');
    state.user = null;
    detachAccountData();
    savedAddresses = [];
    homeOrders = [];
    renderHomeOrderNotice();
    applyStaffNav();
    toast('Signed out');
    closeModal('accountModal');
  });

  try {
    const { orders } = await api.getMyOrders();
    const wrap = $('accountOrdersWrap');
    if (!orders.length) {
      wrap.innerHTML = '<div class="empty-state"><p>You have not placed any orders yet.</p></div>';
      return;
    }
    wrap.innerHTML = `<h3 style="font-size:14px;text-transform:uppercase;color:var(--gold-bright);margin-bottom:10px">Order History (${orders.length})</h3>` +
      orders.map(o => {
        const canPay = isPendingUpiOrder(o) && o.upi_link;
        return `
        <div class="review-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
            <strong>${esc(o.order_number)}</strong>
            <span style="display:flex;gap:6px;flex-wrap:wrap">
              <span class="prod-badge">${esc(o.status)}</span>
              <span class="prod-badge">${esc(paymentStatusText(o))}</span>
            </span>
          </div>
          <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:6px">
            ${o.items.map(i => `${i.qty}× ${esc(i.product_name)} (${esc(i.size)})`).join(', ')}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px">
            <span style="color:var(--text-muted)">${esc(o.created_at.slice(0, 10))}</span>
            <span style="display:flex;align-items:center;gap:8px">
              <strong>${formatMoney(o.total)}</strong>
              ${canPay ? `<button type="button" class="btn-gold btn-sm" data-pay-order="${esc(o.order_number)}">Pay Now</button>` : ''}
            </span>
          </div>
        </div>
      `;
      }).join('');
    wrap.querySelectorAll('[data-pay-order]').forEach(btn => {
      btn.addEventListener('click', () => {
        const o = orders.find(x => x.order_number === btn.dataset.payOrder);
        if (o) openUpiPaymentModal(o);
      });
    });
  } catch (err) {
    $('accountOrdersWrap').innerHTML = `<p style="color:var(--danger)">${esc(err.message)}</p>`;
  }
}

function renderAuthForm(body, mode, notice = '') {
  body.innerHTML = `
    <h2 class="modal-title">Q7 Account</h2>
    ${notice ? `<p style="margin-bottom:14px;padding:10px 12px;border-radius:10px;background:rgba(212,175,55,.12);border:1px solid rgba(212,175,55,.35);color:var(--gold-bright);font-size:13px">${esc(notice)}</p>` : ''}
    <div class="tab-row">
      <button class="tab-btn ${mode === 'login' ? 'active' : ''}" id="tabLogin">Sign In</button>
      <button class="tab-btn ${mode === 'register' ? 'active' : ''}" id="tabReg">Create Account</button>
    </div>
    ${mode === 'login' ? `
      <form id="loginForm" class="stack-form">
        <div class="form-group"><label>Email</label><input type="email" id="authEmail" required /></div>
        <div class="form-group"><label>Password</label><input type="password" id="authPass" required /></div>
        <button type="submit" class="btn-gold btn-block">Sign In</button>
      </form>
    ` : `
      <form id="regForm" class="stack-form">
        <div class="form-group"><label>Full Name</label><input type="text" id="regName" required /></div>
        <div class="form-group"><label>Email</label><input type="email" id="regEmail" required /></div>
        <div class="form-group"><label>Mobile Number (unique ID)</label><input type="tel" id="regPhone" placeholder="+91 98765 43210" required /></div>
        <div class="form-group"><label>Password (min 6 chars)</label><input type="password" id="regPass" minlength="6" required /></div>
        <button type="submit" class="btn-gold btn-block">Create Account</button>
      </form>
    `}
  `;

  initPasswordToggles(body);

  $('tabLogin').addEventListener('click', () => renderAuthForm(body, 'login', notice));
  $('tabReg').addEventListener('click', () => renderAuthForm(body, 'register', notice));

  $('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { token, refresh_token, user } = await api.login({ email: $('authEmail').value.trim(), password: $('authPass').value });
      setAuthToken(token, refresh_token);
      toast(`Welcome back, ${user.name}!`, 'success');
      finishSignedIn(user);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('regForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api.register({
        name: $('regName').value.trim(),
        email: $('regEmail').value.trim(),
        phone: $('regPhone').value.trim(),
        password: $('regPass').value
      });
      if (!res.token) {
        toast(res.message || 'Check your email to confirm your account, then sign in.', 'success');
        renderAuthForm(body, 'login', res.message || 'Check your email to confirm your account, then sign in.');
        return;
      }
      setAuthToken(res.token, res.refresh_token);
      toast('Account created! Welcome to Q7 Brothers.', 'success');
      finishSignedIn(res.user);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function openWishlistModal() {
  const body = $('wishlistModalBody');
  const items = state.products.filter(p => state.wishlist.includes(p.id));
  if (!items.length) {
    body.innerHTML = '<div class="empty-state"><p>No saved items yet. Tap the heart icon on any piece.</p></div>';
  } else {
    body.innerHTML = items.map(p => `
      <div class="cart-item" style="margin-bottom:10px">
        <img src="${esc(mediaUrl(p.image_url))}" alt="${esc(p.name)}" loading="lazy" decoding="async" />
        <div>
          <div class="cart-item-title">${esc(p.name)}</div>
          <div class="cart-item-meta">${formatMoney(p.price)}</div>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button class="btn-gold btn-sm" data-wish-add="${p.id}" ${p.stock_qty <= 0 ? 'disabled' : ''}>Add to Bag</button>
            <button class="btn-outline btn-sm" data-wish-rm="${p.id}">Remove</button>
          </div>
        </div>
      </div>
    `).join('');
    body.querySelectorAll('[data-wish-add]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = state.products.find(x => x.id === Number(btn.dataset.wishAdd));
        if (!p) return;
        addToBag(p, (p.sizes && p.sizes[0]) || 'M', (p.colors && p.colors[0] && p.colors[0].name) || 'Default', 1, () => {
          closeModal('wishlistModal');
          openCart();
        });
      });
    });
    body.querySelectorAll('[data-wish-rm]').forEach(btn => {
      btn.addEventListener('click', () => {
        toggleWishlist(Number(btn.dataset.wishRm));
        renderWishlistBadge();
        renderProducts();
        openWishlistModal();
      });
    });
  }
  openModal('wishlistModal');
}

// ==================== ORDER TRACKING ====================

function renderOrderStatusTimeline(status) {
  const steps = ['pending', 'confirmed', 'packed', 'shipped', 'delivered'];
  if (status === 'cancelled') {
    return '<div style="padding:10px;border-radius:8px;background:rgba(239,68,68,.15);color:#fca5a5;text-align:center;font-weight:700;margin:12px 0">ORDER CANCELLED</div>';
  }
  const idx = steps.indexOf(status);
  return `
    <div class="status-steps">
      ${steps.map((s, i) => `
        <div class="status-step ${i < idx ? 'done' : i === idx ? 'current' : ''}">${s}</div>
      `).join('')}
    </div>
  `;
}

// ==================== EVENT WIRING ====================

function wireEvents() {
  enhanceSelects();
  $('cartBtn').addEventListener('click', () => {
    if (!isSignedIn()) {
      promptSignIn('Sign in to your account to see your bag.');
      return;
    }
    openCart();
  });
  $('closeCartBtn').addEventListener('click', closeCart);
  $('cartBackdrop').addEventListener('click', closeCart);
  $('checkoutBtn').addEventListener('click', openCheckoutModal);
  $('wishlistBtn').addEventListener('click', () => {
    if (!isSignedIn()) {
      promptSignIn('Sign in to your account to view and manage your wishlist.');
      return;
    }
    openWishlistModal();
  });
  $('accountBtn').addEventListener('click', () => {
    window.location.href = './account.html';
  });

  $('sizeGuideBtn').addEventListener('click', () => openModal('sizeGuideModal'));
  $('footerSizeGuideBtn').addEventListener('click', (e) => { e.preventDefault(); openModal('sizeGuideModal'); });

  const openTrack = (e) => { e.preventDefault(); openModal('trackModal'); };
  $('navTrackBtn').addEventListener('click', openTrack);
  $('mobileTrackBtn').addEventListener('click', openTrack);
  $('footerTrackBtn').addEventListener('click', openTrack);
  $('howToTrackBtn')?.addEventListener('click', openTrack);
  initScrollReveal();

  $('mobileMenuBtn').addEventListener('click', () => {
    $('mobileNav').classList.toggle('hidden');
  });

  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modal.id);
    });
  });

  document.querySelectorAll('[data-nav-cat]').forEach(link => {
    link.addEventListener('click', () => {
      state.activeCategory = link.dataset.navCat;
      renderCategoryPills();
      applyFilters();
      $('mobileNav').classList.add('hidden');
    });
  });

  $('viewAllCats').addEventListener('click', () => {
    state.activeCategory = 'all';
    renderCategoryPills();
    applyFilters();
  });

  let searchTimer = null;
  function syncSearchUrl() {
    try {
      const url = new URL(location.href);
      const q = state.search.trim();
      if (q) url.searchParams.set('q', q);
      else url.searchParams.delete('q');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch { /* keep the page URL */ }
  }
  function queueApplyFilters() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      applyFilters();
      syncSearchUrl();
    }, 200);
  }

  $('headerSearch').addEventListener('input', (e) => {
    state.search = e.target.value;
    const ms = $('mobileSearch');
    if (ms && ms.value !== e.target.value) ms.value = e.target.value;
    queueApplyFilters();
  });

  $('mobileSearch')?.addEventListener('input', (e) => {
    state.search = e.target.value;
    const hs = $('headerSearch');
    if (hs && hs.value !== e.target.value) hs.value = e.target.value;
    queueApplyFilters();
  });

  $('mobileSearch')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      $('mobileNav').classList.add('hidden');
      document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
    }
  });

  $('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    applyFilters();
  });

  $('sizeFilter').addEventListener('change', (e) => {
    state.activeSize = e.target.value;
    applyFilters();
  });

  $('resetFiltersBtn').addEventListener('click', () => {
    state.activeCategory = 'all';
    state.activeSize = 'ALL';
    state.search = '';
    state.sort = 'featured';
    $('headerSearch').value = '';
    $('sortSelect').value = 'featured';
    $('sizeFilter').value = 'ALL';
    renderCategoryPills();
    applyFilters();
    syncSearchUrl();
  });

  $('couponForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('couponInput').value.trim();
    if (!code) return;
    if (!isSignedIn()) {
      promptSignIn('Sign in to your account to apply a redeem code.', () => {
        openCart();
        $('couponInput').value = code;
        applyCouponCode(code);
      });
      return;
    }
    applyCouponCode(code);
  });

  $('removeCouponBtn').addEventListener('click', () => {
    state.coupon = null;
    state.couponDiscount = 0;
    renderCart();
  });

  $('trackOrderForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('trackOrderResult');
    box.classList.remove('hidden');
    box.innerHTML = '<p style="color:var(--text-muted)">Checking database...</p>';
    try {
      const { order } = await api.trackOrder($('trackOrderNumber').value.trim(), $('trackOrderEmail').value.trim());
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong>${esc(order.order_number)}</strong>
          <span class="prod-badge">${esc(order.status)}</span>
        </div>
        ${renderOrderStatusTimeline(order.status)}
        <div style="font-size:12.5px;color:var(--text-muted)">
          <div><strong>Items:</strong> ${order.items.map(i => `${i.qty}× ${esc(i.product_name)} (${esc(i.size)})`).join(', ')}</div>
          <div style="margin-top:4px"><strong>Total:</strong> ${formatMoney(order.total)} • ${esc(order.payment_method)}</div>
          <div style="margin-top:4px"><strong>Destination:</strong> ${esc(order.city)}, ${esc(order.state)}</div>
        </div>
      `;
    } catch (err) {
      box.innerHTML = `<p style="color:var(--danger)">${esc(err.message)}</p>`;
    }
  });

  $('newsletterForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api.subscribe($('newsletterEmail').value.trim());
      $('newsletterEmail').value = '';
      toast(res.message, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ==================== INITIALIZATION + REAL-TIME DB SYNC ====================

// Show an error with a retry button when the first load fails and no saved copy exists.
function showCatalogError(err) {
  const msg = (err && err.message) ? err.message : 'Unknown error';
  const stillSkeleton = (id) => {
    const el = $(id);
    return Boolean(el && el.querySelector('[data-skeleton]'));
  };
  if (stillSkeleton('heroSlides')) {
    $('heroSlides').innerHTML = '';
    $('heroDots').innerHTML = '';
    document.querySelector('.hero-section')?.classList.add('hidden');
  }
  if (stillSkeleton('uspGrid')) {
    $('uspGrid').innerHTML = '';
    document.querySelector('.usp-section')?.classList.add('hidden');
  }
  if (stillSkeleton('categoriesGrid')) {
    $('categoriesGrid').innerHTML = '';
    $('categories')?.classList.add('hidden');
  }
  if (stillSkeleton('categoryPills')) $('categoryPills').innerHTML = '';
  if (stillSkeleton('productGrid')) {
    $('catalogCountText').textContent = 'The Q7 collection did not load.';
    $('emptyCatalog').classList.add('hidden');
    $('productGrid').innerHTML = `
      <div class="catalog-error" role="alert">
        <h3>We could not load the collection</h3>
        <p>The server may be waking up. Check your internet connection and try again.</p>
        <p class="catalog-error-detail">${esc(msg)}</p>
        <button type="button" class="btn-gold" id="catalogRetryBtn">Try Again</button>
      </div>`;
    $('catalogRetryBtn').addEventListener('click', () => window.location.reload());
  }
  toast(`Backend connection issue: ${msg}`, 'error');
}

function initScrollReveal() {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.querySelectorAll('.reveal-on-scroll').forEach(el => el.classList.add('is-visible'));
    return;
  }
  if (!('IntersectionObserver' in window)) {
    document.querySelectorAll('.reveal-on-scroll').forEach(el => el.classList.add('is-visible'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('is-visible');
        io.unobserve(e.target);
      }
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.reveal-on-scroll').forEach(el => io.observe(el));
}

async function init() {
  initImageLoaders();
  wireEvents();
  renderCartBadge();
  renderWishlistBadge();

  // Read the search word from the URL (for example /?q=oversized).
  const initialQuery = new URLSearchParams(location.search).get('q');
  if (initialQuery) {
    state.search = initialQuery;
    $('headerSearch').value = initialQuery;
    const ms = $('mobileSearch');
    if (ms) ms.value = initialQuery;
  }

  // Show cached data immediately so repeat page loads feel fast.
  const cachedStore = readCache(STOREFRONT_CACHE_KEY);
  if (cachedStore) applyStorefront(cachedStore);
  const cachedProducts = readCache(PRODUCTS_CACHE_KEY);
  if (cachedProducts) applyProducts(cachedProducts);
  const hadCache = Boolean(cachedStore || cachedProducts);

  try {
    await Promise.all([loadStorefront(), loadProducts(), loadCurrentUser()]);
  } catch (err) {
    // Keep the cached shop on screen when the server is slow or asleep.
    if (!hadCache) showCatalogError(err);
  }

  // The bag and wishlist belong to an account. Remove old local data for a guest.
  if (!state.user) detachAccountData();

  // Bring in the saved bag and wishlist of the signed-in account (from any device).
  if (state.user) {
    try {
      await Promise.all([
        syncCartWithAccount(state.user),
        syncWishlistWithAccount(state.user),
        loadSavedAddresses(),
        loadHomeOrders()
      ]);
    } catch { /* keep the local bag */ }
  }
  renderCart();
  renderWishlistBadge();

  // Open a product from a shared link, for example /#product-12.
  const productHash = /^#product-(\d+)$/.exec(location.hash);
  if (productHash && state.products.some(p => p.id === Number(productHash[1]))) {
    openProductModal(Number(productHash[1]));
  }

  // Subscribe to backend SSE stream so DB changes reflect in real time on the storefront
  subscribeLiveSync(
    async (evt) => {
      if (evt.entity === 'products') {
        await loadProducts();
        toast('Catalog synced with latest database updates', 'success');
      } else if (evt.entity === 'storefront') {
        await loadStorefront();
        await loadProducts();
        toast('Storefront updated from database', 'success');
      } else if (evt.entity === 'orders') {
        await loadProducts();
        if (state.user) await loadHomeOrders();
      }
    },
    (connected) => {
      state.liveConnected = connected;
    }
  );
}

init();
