const CART_KEY = 'q7_cart_v1';
const WISHLIST_KEY = 'q7_wishlist_v1';

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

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
  wishlist: loadJson(WISHLIST_KEY, []),
  coupon: null,
  couponDiscount: 0,
  user: null,
  heroIndex: 0,
  liveConnected: false
};

export function saveCart() {
  localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
}

export function saveWishlist() {
  localStorage.setItem(WISHLIST_KEY, JSON.stringify(state.wishlist));
}

export function getCurrency() {
  return state.settings.currency_symbol || '₹';
}

export function formatMoney(amount) {
  const n = Number(amount || 0);
  return `${getCurrency()}${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function addToCart(product, size, color, qty = 1) {
  const key = `${product.id}__${size}__${color}`;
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
  if (state.wishlist.includes(productId)) {
    state.wishlist = state.wishlist.filter(id => id !== productId);
  } else {
    state.wishlist.push(productId);
  }
  saveWishlist();
  return state.wishlist.includes(productId);
}

export function getCartTotals() {
  const subtotal = state.cart.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  const freeThreshold = Number(state.settings.free_shipping_threshold ?? 1499);
  const flatShipping = Number(state.settings.shipping_fee ?? 99);
  const taxRate = Number(state.settings.tax_rate ?? 0);

  let discount = 0;
  if (state.coupon && subtotal >= Number(state.coupon.min_order || 0)) {
    if (state.coupon.type === 'percent') {
      discount = Math.round((subtotal * Number(state.coupon.value)) / 100 * 100) / 100;
    } else {
      discount = Math.min(subtotal, Number(state.coupon.value));
    }
  }
  const afterDiscount = Math.max(0, subtotal - discount);
  const shipping = afterDiscount >= freeThreshold || afterDiscount === 0 ? 0 : flatShipping;
  const tax = taxRate > 0 ? Math.round((afterDiscount * taxRate) / 100 * 100) / 100 : 0;
  const total = Math.round((afterDiscount + shipping + tax) * 100) / 100;
  const count = state.cart.reduce((sum, item) => sum + Number(item.qty), 0);
  const freeShippingRemaining = Math.max(0, freeThreshold - afterDiscount);

  return { subtotal, discount, shipping, tax, total, count, freeThreshold, freeShippingRemaining };
}
