import { API_BASE_URL } from './config.js';

const TOKEN_KEY = 'q7_customer_token';
const REFRESH_KEY = 'q7_customer_refresh';
const USER_KEY = 'q7_user_cache_v1';

export function getAuthToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

// Last known account details. Pages use it to show content at once,
// then they check the account again in the background.
export function getCachedUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setCachedUser(user) {
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_KEY);
  } catch { /* ignore quota */ }
}

function getRefreshToken() {
  return localStorage.getItem(REFRESH_KEY) || '';
}

export function setAuthToken(token, refreshToken) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
  } else {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_KEY);
    localStorage.removeItem(USER_KEY);
  }
}

let refreshPromise = null;

// Supabase access tokens expire after a short time. Use the refresh token to get a new one.
async function refreshSession() {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: refreshToken })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.token) return false;
        setAuthToken(data.token, data.refresh_token || refreshToken);
        return true;
      } catch {
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

async function request(path, options = {}, allowRetry = true) {
  const token = getAuthToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {})
  };

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers
  });

  const data = await res.json().catch(() => ({}));

  if (res.status === 401 && allowRetry && path !== '/api/auth/login' && path !== '/api/auth/refresh' && getRefreshToken()) {
    if (await refreshSession()) return request(path, options, false);
  }

  if (!res.ok) {
    if (res.status === 401 && path !== '/api/auth/login') setAuthToken('');
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getStorefront: () => request('/api/storefront'),
  getProducts: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const q = qs.toString();
    return request(`/api/products${q ? `?${q}` : ''}`);
  },
  getProduct: (idOrSlug) => request(`/api/products/${encodeURIComponent(idOrSlug)}`),
  submitReview: (productId, payload) => request(`/api/products/${productId}/reviews`, {
    method: 'POST',
    body: JSON.stringify(payload)
  }),
  validateCoupon: (code, subtotal, items = []) => request('/api/coupons/validate', {
    method: 'POST',
    body: JSON.stringify({ code, subtotal, items })
  }),
  placeOrder: (payload) => request('/api/orders', {
    method: 'POST',
    body: JSON.stringify(payload)
  }),
  trackOrder: (orderNumber, email) => {
    const qs = new URLSearchParams({ order_number: orderNumber, email });
    return request(`/api/orders/track?${qs.toString()}`);
  },
  submitUtr: (orderNumber, utr) => request('/api/orders/utr', {
    method: 'POST',
    body: JSON.stringify({ order_number: orderNumber, utr })
  }),
  subscribe: (email) => request('/api/subscribers', {
    method: 'POST',
    body: JSON.stringify({ email })
  }),
  register: async (payload) => {
    const data = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (data.user) setCachedUser(data.user);
    return data;
  },
  login: async (payload) => {
    const data = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (data.user) setCachedUser(data.user);
    return data;
  },
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  me: async () => {
    const data = await request('/api/auth/me');
    setCachedUser(data.user || null);
    return data;
  },
  getMyOrders: () => request('/api/account/orders'),
  getMyCart: () => request('/api/account/cart'),
  saveMyCart: (items) => request('/api/account/cart', {
    method: 'PUT',
    body: JSON.stringify({ items })
  }),
  getMyWishlist: () => request('/api/account/wishlist'),
  saveMyWishlist: (productIds) => request('/api/account/wishlist', {
    method: 'PUT',
    body: JSON.stringify({ product_ids: productIds })
  }),
  getMyAddresses: () => request('/api/account/addresses'),
  addAddress: (payload) => request('/api/account/addresses', {
    method: 'POST',
    body: JSON.stringify(payload)
  }),
  deleteAddress: (id) => request(`/api/account/addresses/${id}`, { method: 'DELETE' }),
  updateProfile: async (payload) => {
    const data = await request('/api/account/profile', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    if (data.user) setCachedUser(data.user);
    return data;
  },
  changePassword: (payload) => request('/api/account/password', {
    method: 'POST',
    body: JSON.stringify(payload)
  }),
  uploadImage: (dataUrl) => request('/api/account/upload', {
    method: 'POST',
    body: JSON.stringify({ dataUrl })
  }),
  getMyDesigns: () => request('/api/account/designs'),
  getMyDesign: (id) => request(`/api/account/designs/${id}`),
  saveMyDesign: (payload) => request('/api/account/designs', {
    method: 'POST',
    body: JSON.stringify(payload)
  }),
  updateMyDesign: (id, payload) => request(`/api/account/designs/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload)
  }),
  deleteMyDesign: (id) => request(`/api/account/designs/${id}`, {
    method: 'DELETE'
  })
};

// Subscribe to live database change notifications from the Backend API (SSE).
// Whenever the backend commits a DB change (e.g., officer updates a product/banner in back office),
// the backend broadcasts the event and the storefront re-fetches fresh data from the backend DB.
export function subscribeLiveSync(onEvent, onStatusChange) {
  let es = null;
  let retryTimer = null;

  function connect() {
    if (retryTimer) clearTimeout(retryTimer);
    try {
      es = new EventSource(`${API_BASE_URL}/api/events`);
      es.onopen = () => {
        if (onStatusChange) onStatusChange(true);
      };
      es.onmessage = (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          if (payload.type === 'db_change' && onEvent) {
            onEvent(payload);
          }
        } catch {
          // ignore malformed heartbeat
        }
      };
      es.onerror = () => {
        if (onStatusChange) onStatusChange(false);
        es.close();
        retryTimer = setTimeout(connect, 4000);
      };
    } catch {
      if (onStatusChange) onStatusChange(false);
      retryTimer = setTimeout(connect, 4000);
    }
  }

  connect();
  return () => {
    if (retryTimer) clearTimeout(retryTimer);
    if (es) es.close();
  };
}
