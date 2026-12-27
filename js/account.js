import { mediaUrl } from './config.js';
import { api, getAuthToken, setAuthToken } from './api.js';
import { initImageLoaders } from './img-loader.js';
import { initPasswordToggles } from './password-toggle.js';
import { state, addToCart, toggleWishlist, formatMoney } from './store.js';

const $ = (id) => document.getElementById(id);

let currentUser = null;
let myOrders = [];
let allProducts = [];
let activeTab = 'overview';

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
  setTimeout(() => el.remove(), 3200);
}

function getAddressesKey() {
  return `q7_addresses_${(currentUser?.email || 'guest').toLowerCase()}`;
}

function loadAddresses() {
  try { return JSON.parse(localStorage.getItem(getAddressesKey()) || '[]'); }
  catch { return []; }
}

function saveAddresses(list) {
  localStorage.setItem(getAddressesKey(), JSON.stringify(list));
}

function renderStatusTimeline(status) {
  const steps = ['pending', 'confirmed', 'packed', 'shipped', 'delivered'];
  if (status === 'cancelled') {
    return '<div style="padding:8px;border-radius:8px;background:rgba(239,68,68,.16);color:#fca5a5;text-align:center;font-weight:700;margin:12px 0;font-size:12px">ORDER CANCELLED</div>';
  }
  const idx = steps.indexOf(status);
  return `
    <div class="status-steps">
      ${steps.map((s, i) => `<div class="status-step ${i < idx ? 'done' : i === idx ? 'current' : ''}">${s}</div>`).join('')}
    </div>
  `;
}

function showAuth() {
  $('accountLoading').classList.add('hidden');
  $('dashboardSection').classList.add('hidden');
  $('authSection').classList.remove('hidden');
}

function showDashboard() {
  $('accountLoading').classList.add('hidden');
  $('authSection').classList.add('hidden');
  $('dashboardSection').classList.remove('hidden');
  $('userAvatar').textContent = (currentUser.name || 'Q').charAt(0).toUpperCase();
  $('sidebarUserName').textContent = currentUser.name;
  $('sidebarUserEmail').textContent = currentUser.email;
  const totalSpent = myOrders.filter(o => o.status !== 'cancelled').reduce((s, o) => s + Number(o.total || 0), 0);
  if ($('heroOrderCount')) $('heroOrderCount').textContent = myOrders.length;
  if ($('heroWishCount')) $('heroWishCount').textContent = state.wishlist.length;
  if ($('heroSpent')) $('heroSpent').textContent = formatMoney(totalSpent);
  renderTab(activeTab);
}

function renderTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.acc-nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });

  const c = $('accContent');
  if (tab === 'overview') {
    const activeOrders = myOrders.filter(o => !['delivered', 'cancelled'].includes(o.status)).length;
    const totalSpent = myOrders.filter(o => o.status !== 'cancelled').reduce((s, o) => s + Number(o.total || 0), 0);
    const savedCount = allProducts.filter(p => state.wishlist.includes(p.id)).length;
    c.innerHTML = `
      <div class="bento-grid">
        <div class="acc-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
            <h3 style="font-family:var(--font-display);font-size:22px;text-transform:uppercase">Latest Order</h3>
            <button class="btn-outline btn-sm" id="goOrdersBtn">View All Orders</button>
          </div>
          ${myOrders[0] ? `
            <div class="order-card-head">
              <div>
                <strong class="gold-text">${esc(myOrders[0].order_number)}</strong>
                <span style="color:var(--text-muted);font-size:12.5px;margin-left:8px">${esc(myOrders[0].created_at.slice(0, 10))}</span>
              </div>
              <span class="prod-badge">${esc(myOrders[0].status)}</span>
            </div>
            ${renderStatusTimeline(myOrders[0].status)}
            <div style="display:flex;justify-content:space-between;font-size:13.5px">
              <span style="color:var(--text-muted)">${myOrders[0].items.length} item(s) • ${esc(myOrders[0].payment_method)}</span>
              <strong>${formatMoney(myOrders[0].total)}</strong>
            </div>
          ` : '<p style="color:var(--text-muted)">No orders yet. Explore our latest tees & jerseys!</p>'}
        </div>

        <div class="acc-card" style="display:flex;flex-direction:column;gap:12px">
          <h3 style="font-family:var(--font-display);font-size:22px;text-transform:uppercase">Quick Actions</h3>
          <button class="btn-gold btn-block" id="qaShopBtn">Explore New Drops</button>
          <button class="btn-outline btn-block" id="qaWishBtn">View Wishlist (${savedCount})</button>
          <button class="btn-outline btn-block" id="qaAddrBtn">Manage Addresses</button>
          <button class="btn-outline btn-block" id="qaProfBtn">Edit Profile & Password</button>
          <div style="margin-top:auto;padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;color:var(--text-muted)">
            Active orders: <strong class="gold-text">${activeOrders}</strong> • Lifetime spend: <strong>${formatMoney(totalSpent)}</strong>
          </div>
        </div>
      </div>
    `;
    $('goOrdersBtn')?.addEventListener('click', () => renderTab('orders'));
    $('qaShopBtn')?.addEventListener('click', () => { window.location.href = './index.html#catalog'; });
    $('qaWishBtn')?.addEventListener('click', () => renderTab('wishlist'));
    $('qaAddrBtn')?.addEventListener('click', () => renderTab('addresses'));
    $('qaProfBtn')?.addEventListener('click', () => renderTab('profile'));
    return;
  }

  if (tab === 'orders') {
    c.innerHTML = `
      <h2 class="acc-section-title">My Orders (${myOrders.length})</h2>
      ${myOrders.length ? myOrders.map(o => `
        <article class="order-card">
          <div class="order-card-head">
            <div>
              <strong class="gold-text">${esc(o.order_number)}</strong>
              <div style="font-size:12px;color:var(--text-muted)">Placed on ${esc(o.created_at.slice(0, 10))} • ${esc(o.payment_method)}</div>
            </div>
            <span class="prod-badge">${esc(o.status)}</span>
          </div>
          ${renderStatusTimeline(o.status)}
          <div class="order-items-mini">
            ${o.items.map(i => `
              <div class="order-item-row">
                <img src="${esc(mediaUrl(i.image_url))}" alt="${esc(i.product_name)}" />
                <div style="flex:1">
                  <strong>${esc(i.product_name)}</strong>
                  <div style="font-size:12px;color:var(--text-muted)">Size ${esc(i.size)} • ${esc(i.color)} • Qty ${i.qty}</div>
                </div>
                <strong>${formatMoney(i.line_total)}</strong>
              </div>
            `).join('')}
          </div>
          <div style="display:flex;justify-content:space-between;border-top:1px solid var(--border);padding-top:12px;font-size:14px">
            <span style="color:var(--text-muted)">Ship to: ${esc(o.city)}, ${esc(o.state)}</span>
            <strong>Total: ${formatMoney(o.total)}</strong>
          </div>
        </article>
      `).join('') : '<div class="acc-card"><p style="color:var(--text-muted)">You have not placed any orders yet.</p></div>'}
    `;
    return;
  }

  if (tab === 'wishlist') {
    const saved = allProducts.filter(p => state.wishlist.includes(p.id));
    c.innerHTML = `
      <h2 class="acc-section-title">Saved Wishlist (${saved.length})</h2>
      ${saved.length ? `
        <div class="product-grid" style="grid-template-columns:repeat(2,1fr)">
          ${saved.map(p => `
            <article class="product-card">
              <div class="product-media" style="aspect-ratio:1/1">
                <img src="${esc(mediaUrl(p.image_url))}" alt="${esc(p.name)}" />
              </div>
              <div class="product-body">
                <h3 class="prod-title">${esc(p.name)}</h3>
                <div class="prod-price-row"><span class="prod-price">${formatMoney(p.price)}</span></div>
                <div class="prod-footer">
                  <button class="btn-gold btn-sm" data-wl-add="${p.id}" ${p.stock_qty <= 0 ? 'disabled' : ''}>Add to Bag</button>
                  <button class="btn-outline btn-sm" data-wl-rm="${p.id}">Remove</button>
                </div>
              </div>
            </article>
          `).join('')}
        </div>
      ` : '<div class="acc-card"><p style="color:var(--text-muted)">Your wishlist is empty. Tap the heart icon on any product to save it here.</p></div>'}
    `;

    c.querySelectorAll('[data-wl-add]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = allProducts.find(x => x.id === Number(btn.dataset.wlAdd));
        if (!p) return;
        addToCart(p, (p.sizes && p.sizes[0]) || 'M', (p.colors && p.colors[0] && p.colors[0].name) || 'Default', 1);
        toast(`Added "${p.name}" to your bag`, 'success');
      });
    });
    c.querySelectorAll('[data-wl-rm]').forEach(btn => {
      btn.addEventListener('click', () => {
        toggleWishlist(Number(btn.dataset.wlRm));
        renderTab('wishlist');
      });
    });
    return;
  }

  if (tab === 'addresses') {
    const addrs = loadAddresses();
    c.innerHTML = `
      <h2 class="acc-section-title">Saved Addresses</h2>
      <div class="addr-grid">
        ${addrs.map((a, idx) => `
          <div class="addr-card ${a.isDefault ? 'default' : ''}">
            <div style="display:flex;justify-content:space-between;margin-bottom:6px">
              <strong>${esc(a.label || 'Home')}</strong>
              ${a.isDefault ? '<span class="prod-badge">DEFAULT</span>' : ''}
            </div>
            <p style="font-size:13.5px;color:var(--text-muted)">${esc(a.address)}<br>${esc(a.city)}, ${esc(a.state)} ${esc(a.postal)}</p>
            <button class="remove-link" data-rm-addr="${idx}">Remove Address</button>
          </div>
        `).join('') || '<p style="color:var(--text-muted);margin-bottom:16px">No saved addresses yet.</p>'}
      </div>

      <div class="acc-card">
        <h3 style="font-family:var(--font-display);font-size:20px;text-transform:uppercase;margin-bottom:14px">Add New Address</h3>
        <form id="addrForm" class="stack-form">
          <div class="form-grid-2">
            <div class="form-group"><label>Label</label><input id="addrLabel" placeholder="Home / Office" required /></div>
            <div class="form-group"><label>Postal / PIN Code</label><input id="addrPostal" required /></div>
          </div>
          <div class="form-group"><label>Street Address</label><textarea id="addrStreet" rows="2" required></textarea></div>
          <div class="form-grid-2">
            <div class="form-group"><label>City</label><input id="addrCity" required /></div>
            <div class="form-group"><label>State</label><input id="addrState" required /></div>
          </div>
          <button type="submit" class="btn-gold">Save Address</button>
        </form>
      </div>
    `;

    c.querySelectorAll('[data-rm-addr]').forEach(btn => {
      btn.addEventListener('click', () => {
        const list = loadAddresses();
        list.splice(Number(btn.dataset.rmAddr), 1);
        saveAddresses(list);
        renderTab('addresses');
        toast('Address removed');
      });
    });

    $('addrForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const list = loadAddresses();
      list.push({
        label: $('addrLabel').value.trim(),
        address: $('addrStreet').value.trim(),
        city: $('addrCity').value.trim(),
        state: $('addrState').value.trim(),
        postal: $('addrPostal').value.trim(),
        isDefault: list.length === 0
      });
      saveAddresses(list);
      toast('Address saved!', 'success');
      renderTab('addresses');
    });
    return;
  }

  if (tab === 'profile') {
    c.innerHTML = `
      <h2 class="acc-section-title">Profile & Security</h2>
      <div class="acc-card" style="margin-bottom:20px">
        <h3 style="font-family:var(--font-display);font-size:20px;text-transform:uppercase;margin-bottom:14px">Personal Details</h3>
        <form id="profileForm" class="stack-form">
          <div class="form-grid-2">
            <div class="form-group"><label>Full Name</label><input id="profName" value="${esc(currentUser.name)}" required /></div>
            <div class="form-group"><label>Mobile Number (unique ID)</label><input type="tel" id="profPhone" value="${esc(currentUser.phone || '')}" placeholder="+91 98765 43210" required /></div>
          </div>
          <div class="form-group"><label>Email Address</label><input value="${esc(currentUser.email)}" disabled style="opacity:.65" /></div>
          <button type="submit" class="btn-gold">Save Profile Changes</button>
        </form>
      </div>

      <div class="acc-card">
        <h3 style="font-family:var(--font-display);font-size:20px;text-transform:uppercase;margin-bottom:14px">Change Password</h3>
        <form id="passForm" class="stack-form">
          <div class="form-grid-2">
            <div class="form-group"><label>Current Password</label><input type="password" id="currPass" required /></div>
            <div class="form-group"><label>New Password (min 6 chars)</label><input type="password" id="newPass" minlength="6" required /></div>
          </div>
          <button type="submit" class="btn-outline">Update Password</button>
        </form>
      </div>
    `;
    initPasswordToggles(c);

    $('profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api.updateProfile({ name: $('profName').value.trim(), phone: $('profPhone').value.trim() });
        currentUser = res.user;
        $('sidebarUserName').textContent = currentUser.name;
        $('userAvatar').textContent = (currentUser.name || 'Q').charAt(0).toUpperCase();
        toast('Profile saved to database!', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('passForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.changePassword({ current_password: $('currPass').value, new_password: $('newPass').value });
        $('passForm').reset();
        toast('Password updated successfully!', 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }
}

function wireEvents() {
  $('tabLoginBtn').addEventListener('click', () => {
    $('tabLoginBtn').classList.add('active');
    $('tabRegisterBtn').classList.remove('active');
    $('loginForm').classList.remove('hidden');
    $('registerForm').classList.add('hidden');
  });

  $('tabRegisterBtn').addEventListener('click', () => {
    $('tabRegisterBtn').classList.add('active');
    $('tabLoginBtn').classList.remove('active');
    $('registerForm').classList.remove('hidden');
    $('loginForm').classList.add('hidden');
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { token, refresh_token, user } = await api.login({
        email: $('loginEmail').value.trim(),
        password: $('loginPass').value
      });
      setAuthToken(token, refresh_token);
      toast(`Welcome back, ${user.name}!`, 'success');
      // Go to the home page after sign-in.
      window.location.href = './index.html';
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api.register({
        name: $('regName').value.trim(),
        email: $('regEmail').value.trim(),
        phone: $('regPhone').value.trim(),
        password: $('regPass').value
      });
      if (!res.token) {
        $('registerForm').reset();
        $('tabLoginBtn').click();
        toast(res.message || 'Check your email to confirm your account, then sign in.', 'success');
        return;
      }
      setAuthToken(res.token, res.refresh_token);
      toast('Account created! Welcome to Q7 Brothers.', 'success');
      // Go to the home page after sign-up.
      window.location.href = './index.html';
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('.acc-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => renderTab(btn.dataset.tab));
  });

  $('accLogoutBtn').addEventListener('click', async () => {
    try { await api.logout(); } catch { /* ignore */ }
    setAuthToken('');
    currentUser = null;
    myOrders = [];
    toast('Signed out');
    showAuth();
  });
}

async function loadUserData() {
  const [sfRes, ordersRes, prodsRes] = await Promise.all([
    api.getStorefront(),
    api.getMyOrders(),
    api.getProducts()
  ]);
  state.settings = sfRes.settings || {};
  myOrders = ordersRes.orders || [];
  allProducts = prodsRes.products || [];
}

async function init() {
  initImageLoaders();
  wireEvents();
  initPasswordToggles();
  if (!getAuthToken()) {
    showAuth();
    return;
  }
  try {
    const { user } = await api.me();
    currentUser = user;
    await loadUserData();
    showDashboard();
  } catch {
    setAuthToken('');
    showAuth();
  }
}

init();
