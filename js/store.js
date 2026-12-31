import { api, getAuthToken } from './api.js?v=12';

const CART_KEY = 'q7_cart_v1';
const WISHLIST_KEY = 'q7_wishlist_v1';
// Which account owns the bag saved on this device. Empty means a guest bag.
const CART_OWNER_KEY = 'q7_cart_owner_v1';
// '1' means the local bag has changes that are not saved to the account yet.
const CART_DIRTY_KEY = 'q7_cart_dirty_v1';
// Same two marks for the wishlist.
const WISHLIST_OWNER_KEY = 'q7_wishlist_owner_v1';
const WISHLIST_DIRTY_KEY = 'q7_wishlist_dirty_v1';

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function getOwner(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function setOwner(key, id) {
  try {
    if (id) localStorage.setItem(key, String(id));
    else localStorage.removeItem(key);
  } catch { /* ignore quota */ }
}
function isDirty(key) {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}
function setDirty(key, value) {
  try {
    if (value) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch { /* ignore quota */ }
}

function getCartOwner() { return getOwner(CART_OWNER_KEY); }
function setCartOwner(id) { setOwner(CART_OWNER_KEY, id); }
function isCartDirty() { return isDirty(CART_DIRTY_KEY); }
function setCartDirty(value) { setDirty(CART_DIRTY_KEY, value); }

export const state = {
  settings: {},
  categories: [],
  banners: [],
  promotions: [],
  products: [],
  filteredProducts: [],
  activeCategory: 'all',
  activeSize: 'ALL',
  search: '',
  sort: 'featured',
  maxPrice: 5000,
  cart: loadJson(CART_KEY, []),
  wishlist: (Array.isArray(loadJson(WISHLIST_KEY, [])) ? loadJson(WISHLIST_KEY, []) : [])
    .map(Number).filter(n => Number.isInteger(n) && n > 0),
  coupon: null,
  couponDiscount: 0,
  user: null,
  heroIndex: 0,
  liveConnected: false
};

function writeCart() {
  try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch { /* ignore quota */ }
}

function emitCartChanged() {
  try { window.dispatchEvent(new Event('q7:cart-changed')); } catch { /* not in a browser */ }
}

// Replace the local bag with the given list. This does not send anything to the server.
function applyCart(items) {
  state.cart = Array.isArray(items) ? items : [];
  writeCart();
}

let cartSyncTimer = null;

function queueCartSync() {
  const owner = getCartOwner();
  if (!owner || !getAuthToken()) return; // A guest bag stays on this device until sign-in.
  setCartDirty(true);
  if (cartSyncTimer) clearTimeout(cartSyncTimer);
  cartSyncTimer = setTimeout(pushCartToServer, 500);
}

async function pushCartToServer() {
  cartSyncTimer = null;
  const owner = getCartOwner();
  if (!owner || !getAuthToken()) return;
  const snapshot = JSON.stringify(state.cart);
  try {
    const res = await api.saveMyCart(JSON.parse(snapshot));
    if (JSON.stringify(state.cart) === snapshot) {
      setCartDirty(false);
      // The server can fix an old price or stock value. Apply it when it differs.
      if (Array.isArray(res.items) && JSON.stringify(res.items) !== snapshot) {
        applyCart(res.items);
        emitCartChanged();
      }
    } else {
      queueCartSync(); // The bag changed again during the save. Save it again.
    }
  } catch {
    // Keep the dirty mark. The next change or the next page load will try again.
  }
}

// Two bags for the same account: same product joins and adds the quantity.
function mergeCartItems(serverItems, localItems) {
  const map = new Map();
  for (const it of serverItems) {
    if (it && it.key) map.set(it.key, { ...it });
  }
  for (const it of localItems) {
    if (!it || !it.key) continue;
    const prev = map.get(it.key);
    if (prev) {
      const stock = Math.max(1, Number(prev.stock_qty || it.stock_qty || 99));
      map.set(it.key, {
        ...prev,
        qty: Math.min(stock, (Number(prev.qty) || 1) + (Number(it.qty) || 1))
      });
    } else {
      map.set(it.key, { ...it });
    }
  }
  return [...map.values()];
}

// Load the bag of this account and join it with the bag on this device.
// Rules:
// - First sign-in with a guest bag: join both bags and save them to the account.
// - Same account on a second device: the account bag wins.
// - Local changes that failed to save: send the local bag again.
export async function syncCartWithAccount(user) {
  const uid = user && user.id ? String(user.id) : '';
  if (!uid || !getAuthToken()) return false;
  const tokenAtStart = getAuthToken();
  const owner = getCartOwner();

  let serverItems;
  try {
    const res = await api.getMyCart();
    serverItems = Array.isArray(res.items) ? res.items : [];
  } catch {
    return false; // Offline: keep the local bag.
  }
  if (getAuthToken() !== tokenAtStart) return false; // Signed out during the call.

  let next;
  try {
    if (owner !== uid && !owner && state.cart.length > 0) {
      // Guest bag joins the account bag.
      const merged = mergeCartItems(serverItems, state.cart);
      const res = await api.saveMyCart(merged);
      next = Array.isArray(res.items) ? res.items : merged;
    } else if (owner === uid && isCartDirty()) {
      const res = await api.saveMyCart(state.cart);
      next = Array.isArray(res.items) ? res.items : state.cart;
    } else {
      // Same account (fresh copy of the account bag) or a different account (replace it).
      next = serverItems;
    }
  } catch {
    if (owner === uid || !owner) {
      setCartOwner(uid);
      setCartDirty(true);
    }
    return false;
  }

  applyCart(next);
  setCartOwner(uid);
  setCartDirty(false);
  emitCartChanged();
  return true;
}

// ==================== WISHLIST SYNC (ACCOUNT-BASED) ====================

function writeWishlist() {
  try { localStorage.setItem(WISHLIST_KEY, JSON.stringify(state.wishlist)); } catch { /* ignore quota */ }
}

function emitWishlistChanged() {
  try { window.dispatchEvent(new Event('q7:wishlist-changed')); } catch { /* not in a browser */ }
}

function applyWishlist(ids) {
  state.wishlist = Array.isArray(ids)
    ? [...new Set(ids.map(Number).filter(n => Number.isInteger(n) && n > 0))]
    : [];
  writeWishlist();
}

let wishlistSyncTimer = null;

function queueWishlistSync() {
  const owner = getOwner(WISHLIST_OWNER_KEY);
  if (!owner || !getAuthToken()) return;
  setDirty(WISHLIST_DIRTY_KEY, true);
  if (wishlistSyncTimer) clearTimeout(wishlistSyncTimer);
  wishlistSyncTimer = setTimeout(pushWishlistToServer, 400);
}

async function pushWishlistToServer() {
  wishlistSyncTimer = null;
  const owner = getOwner(WISHLIST_OWNER_KEY);
  if (!owner || !getAuthToken()) return;
  const snapshot = JSON.stringify(state.wishlist);
  try {
    const res = await api.saveMyWishlist(JSON.parse(snapshot));
    if (JSON.stringify(state.wishlist) === snapshot) {
      setDirty(WISHLIST_DIRTY_KEY, false);
      if (Array.isArray(res.product_ids) && JSON.stringify(res.product_ids) !== snapshot) {
        applyWishlist(res.product_ids);
        emitWishlistChanged();
      }
    } else {
      queueWishlistSync();
    }
  } catch {
    // Keep the dirty mark. Try again on the next change or the next page load.
  }
}

// Load the wishlist of this account and join it with the wishlist on this device.
export async function syncWishlistWithAccount(user) {
  const uid = user && user.id ? String(user.id) : '';
  if (!uid || !getAuthToken()) return false;
  const tokenAtStart = getAuthToken();
  const owner = getOwner(WISHLIST_OWNER_KEY);

  let serverIds;
  try {
    const res = await api.getMyWishlist();
    serverIds = Array.isArray(res.product_ids) ? res.product_ids : [];
  } catch {
    return false;
  }
  if (getAuthToken() !== tokenAtStart) return false;

  let next;
  try {
    if (owner !== uid && !owner && state.wishlist.length > 0) {
      const merged = [...new Set([...serverIds.map(Number), ...state.wishlist.map(Number)])]
        .filter(n => Number.isInteger(n) && n > 0);
      const res = await api.saveMyWishlist(merged);
      next = Array.isArray(res.product_ids) ? res.product_ids : merged;
    } else if (owner === uid && isDirty(WISHLIST_DIRTY_KEY)) {
      const res = await api.saveMyWishlist(state.wishlist);
      next = Array.isArray(res.product_ids) ? res.product_ids : state.wishlist;
    } else {
      next = serverIds;
    }
  } catch {
    if (owner === uid || !owner) {
      setOwner(WISHLIST_OWNER_KEY, uid);
      setDirty(WISHLIST_DIRTY_KEY, true);
    }
    return false;
  }

  applyWishlist(next);
  setOwner(WISHLIST_OWNER_KEY, uid);
  setDirty(WISHLIST_DIRTY_KEY, false);
  emitWishlistChanged();
  return true;
}

// Sign-out: remove the account bag and wishlist from this device.
export function detachAccountData() {
  if (cartSyncTimer) { clearTimeout(cartSyncTimer); cartSyncTimer = null; }
  if (wishlistSyncTimer) { clearTimeout(wishlistSyncTimer); wishlistSyncTimer = null; }
  setCartOwner('');
  setCartDirty(false);
  applyCart([]);
  emitCartChanged();
  setOwner(WISHLIST_OWNER_KEY, '');
  setDirty(WISHLIST_DIRTY_KEY, false);
  applyWishlist([]);
  emitWishlistChanged();
}

// Save the bag on this device and send it to the account when signed in.
export function saveCart() {
  writeCart();
  emitCartChanged();
  queueCartSync();
}

// Save the wishlist on this device and send it to the account when signed in.
export function saveWishlist() {
  writeWishlist();
  emitWishlistChanged();
  queueWishlistSync();
}

export function getCurrency() {
  return state.settings.currency_symbol || '₹';
}

export function formatMoney(amount) {
  const n = Number(amount || 0);
  return `${getCurrency()}${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function addToCart(product, size, color, qty = 1) {
  const key = product.cart_key || `${product.id}__${size}__${color}`;
  const existing = state.cart.find(item => item.key === key);
  if (existing) {
    const nextQty = Math.min(product.stock_qty || 99, existing.qty + qty);
    existing.qty = nextQty;
    existing.price = Number(product.price);
    existing.name = product.name;
    existing.image_url = product.image_url;
    existing.stock_qty = Number(product.stock_qty);
  } else {
    state.cart.push({
      key,
      product_id: product.id,
      sku: product.sku,
      name: product.name,
      price: Number(product.price),
      image_url: product.image_url,
      size: size || (product.sizes && product.sizes[0]) || 'M',
      color: color || (product.colors && product.colors[0] && product.colors[0].name) || 'Default',
      qty: Math.min(product.stock_qty || 99, qty),
      stock_qty: Number(product.stock_qty)
    });
  }
  saveCart();
}

export function updateCartQty(key, delta) {
  const item = state.cart.find(i => i.key === key);
  if (!item) return;
  const next = item.qty + delta;
  if (next <= 0) {
    state.cart = state.cart.filter(i => i.key !== key);
  } else {
    item.qty = Math.min(item.stock_qty || 99, next);
  }
  saveCart();
}

export function removeFromCart(key) {
  state.cart = state.cart.filter(i => i.key !== key);
  saveCart();
}

export function clearCart() {
  state.cart = [];
  state.coupon = null;
  state.couponDiscount = 0;
  saveCart();
}

export function syncCartWithProducts(products) {
  const pMap = new Map(products.map(p => [p.id, p]));
  let changed = false;
  state.cart = state.cart.map(item => {
    const p = pMap.get(item.product_id);
    if (!p) return item;
    if (item.price !== Number(p.price) || item.name !== p.name || item.image_url !== p.image_url || item.stock_qty !== Number(p.stock_qty)) {
      changed = true;
      return {
        ...item,
        price: Number(p.price),
        name: p.name,
        image_url: p.image_url,
        stock_qty: Number(p.stock_qty),
        qty: Math.min(item.qty, Math.max(1, Number(p.stock_qty)))
      };
    }
    return item;
  });
  if (changed) saveCart();
}

export function toggleWishlist(productId) {
  const id = Number(productId);
  if (state.wishlist.includes(id)) {
    state.wishlist = state.wishlist.filter(x => x !== id);
  } else {
    state.wishlist.push(id);
  }
  saveWishlist();
  return state.wishlist.includes(id);
}

// Coupon math must match the backend (backend/src/coupons.js).
export function couponTiers(coupon) {
  const raw = coupon && coupon.tiers;
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map(t => ({ min_order: Number(t.min_order), percent: Number(t.percent) }))
    .filter(t => Number.isFinite(t.min_order) && t.min_order >= 0 && Number.isFinite(t.percent) && t.percent > 0 && t.percent <= 100)
    .sort((a, b) => a.min_order - b.min_order);
}

// Percent that applies to this subtotal. The best matching slab wins.
export function couponEffectivePercent(coupon, subtotal) {
  let percent = Number(coupon.value) || 0;
  for (const t of couponTiers(coupon)) {
    if (subtotal >= t.min_order) percent = Math.max(percent, t.percent);
  }
  return Math.min(100, Math.max(0, percent));
}

// Rupee discount for this subtotal. Free-shipping coupons give 0 rupees off.
export function couponDiscountFor(coupon, subtotal) {
  const sub = Math.max(0, Number(subtotal) || 0);
  if (!coupon || coupon.type === 'shipping') return 0;
  if (coupon.type === 'fixed') return Math.min(sub, Math.max(0, Number(coupon.value) || 0));
  const raw = Math.round((sub * couponEffectivePercent(coupon, sub)) / 100 * 100) / 100;
  const cap = Number(coupon.max_discount) || 0;
  return Math.min(sub, cap > 0 ? Math.min(raw, cap) : raw);
}

// Value of the cart items this coupon can discount (must match backend/src/coupons.js).
// For an "all products" coupon, the full subtotal is eligible.
export function couponEligibleSubtotal(coupon, cart = state.cart, products = state.products) {
  const subtotal = cart.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  if (!coupon || !coupon.applies_to || coupon.applies_to === 'all') return subtotal;
  const ids = (coupon.applies_to === 'categories' ? coupon.category_ids : coupon.product_ids || []).map(Number).filter(n => n > 0);
  if (!ids.length) return 0;
  let sum = 0;
  for (const item of cart) {
    if (!item.product_id) continue;
    if (coupon.applies_to === 'products') {
      if (ids.includes(Number(item.product_id))) sum += Number(item.price) * Number(item.qty);
    } else {
      const product = (products || []).find(p => Number(p.id) === Number(item.product_id));
      if (product && ids.includes(Number(product.category_id))) sum += Number(item.price) * Number(item.qty);
    }
  }
  return Math.round(sum * 100) / 100;
}

export function getCartTotals() {
  const subtotal = state.cart.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  const freeThreshold = Number(state.settings.free_shipping_threshold ?? 1499);
  const flatShipping = Number(state.settings.shipping_fee ?? 99);
  const taxRate = Number(state.settings.tax_rate ?? 0);
  const count = state.cart.reduce((sum, item) => sum + Number(item.qty), 0);

  const couponEligible = couponEligibleSubtotal(state.coupon, state.cart, state.products);
  const couponOk = !!state.coupon && state.cart.length > 0
    && count >= Number(state.coupon.min_items || 0)
    && couponEligible > 0
    && couponEligible >= Number(state.coupon.min_order || 0);
  const discount = couponOk ? couponDiscountFor(state.coupon, couponEligible) : 0;
  const afterDiscount = Math.max(0, subtotal - discount);
  const freeByCoupon = couponOk && state.coupon.type === 'shipping';
  const shipping = freeByCoupon || afterDiscount >= freeThreshold || afterDiscount === 0 ? 0 : flatShipping;
  const tax = taxRate > 0 ? Math.round((afterDiscount * taxRate) / 100 * 100) / 100 : 0;
  const total = Math.round((afterDiscount + shipping + tax) * 100) / 100;
  const freeShippingRemaining = freeByCoupon ? 0 : Math.max(0, freeThreshold - afterDiscount);

  return { subtotal, discount, shipping, tax, total, count, freeThreshold, freeShippingRemaining, couponEligible };
}
