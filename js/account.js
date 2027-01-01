import { mediaUrl } from './config.js';
import { api, getAuthToken, getCachedUser, setAuthToken } from './api.js?v=14';
import { initImageLoaders } from './img-loader.js';
import { initPasswordToggles } from './password-toggle.js';
import { starRatingHtml, initStarRating } from './stars.js';
import { state, addToCart, toggleWishlist, formatMoney, syncCartWithAccount, syncWishlistWithAccount, detachAccountData } from './store.js?v=14';
import { openOrderReceipt } from './receipt.js';

const $ = (id) => document.getElementById(id);
const ACCOUNT_CACHE_KEY = 'q7_account_cache_v1';

let currentUser = null;
let myOrders = [];
let allProducts = [];
let reviewableItems = [];
let reviewedIds = [];
let myDesigns = [];
let myAddresses = [];
let activeTab = 'overview';

// Saved dashboard data, so the account opens at once on the next visit.
function readAccountCache() {
  try {
    const raw = localStorage.getItem(ACCOUNT_CACHE_KEY);
    const obj = raw ? JSON.parse(raw) : null;
    return obj && obj.user && Array.isArray(obj.orders) ? obj : null;
  } catch {
    return null;
  }
}

function writeAccountCache() {
  try {
    localStorage.setItem(ACCOUNT_CACHE_KEY, JSON.stringify({
      user: currentUser,
      orders: myOrders,
      reviewable: reviewableItems,
      reviewedIds,
      products: allProducts,
      designs: myDesigns
    }));
  } catch { /* ignore quota */ }
}

function applyAccountCache(data) {
  currentUser = data.user;
  myOrders = data.orders || [];
  reviewableItems = data.reviewable || [];
  reviewedIds = data.reviewedIds || [];
  allProducts = data.products || [];
  myDesigns = data.designs || [];
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const TEE_IMAGES = { front: './assets/tee-front.webp', back: './assets/tee-back.webp' };

// UPI payment state helpers (same rules as the storefront checkout).
function isPendingUpiOrder(o) {
  return String(o.payment_method || '').toUpperCase() === 'UPI'
    && String(o.payment_status || 'pending') !== 'paid'
    && o.status !== 'cancelled';
}
function paymentStatusText(o) {
  if (String(o.payment_method || '').toUpperCase() !== 'UPI') return 'Cash on Delivery';
  const ps = String(o.payment_status || 'pending');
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

function upiPayBlockHtml(o) {
  if (!isPendingUpiOrder(o) || !o.upi_link) return '';
  const submitted = String(o.payment_status) === 'submitted';
  const apps = isMobileUpi() ? upiAppLinks(o.upi_link) : null;
  return `
    <div class="upi-pay" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
      <div style="font-weight:700;color:var(--gold-bright);margin-bottom:6px">Complete your UPI payment</div>
      <div class="upi-amount">${formatMoney(o.total)}</div>
      ${apps
        ? `<p class="upi-note">Tap your UPI app below. The amount and order number fill in by themselves.</p>
           <div class="upi-apps">
             <a class="btn-gold btn-block" href="${esc(apps.gpay)}" data-upi-app="gpay" rel="noopener">Pay with Google Pay</a>
             <a class="btn-outline btn-block" href="${esc(apps.phonepe)}" data-upi-app="phonepe" rel="noopener">Pay with PhonePe</a>
             <a class="btn-outline btn-block" href="${esc(apps.paytm)}" data-upi-app="paytm" rel="noopener">Pay with Paytm</a>
             <a class="btn-outline btn-block" href="${esc(apps.any)}" data-upi-app="any" rel="noopener">Other UPI App</a>
           </div>`
        : `${o.upi_qr ? `<div class="upi-qr"><img src="${o.upi_qr}" alt="UPI QR code for order ${esc(o.order_number)}" /></div>` : ''}
           <p class="upi-note">Scan the QR with any UPI app on your phone. The amount is fixed for this order.</p>`}
      ${o.upi_id ? `<p class="upi-note">${apps ? 'Button not working?' : 'QR not working?'} Open your UPI app, choose Pay to UPI ID, and enter <strong style="user-select:all">${esc(o.upi_id)}</strong> with the amount ${formatMoney(o.total)}.</p>` : ''}
      <p class="upi-note upi-return-note" hidden>Welcome back. If your payment is done, enter the UTR below and tap Submit. We check it in our bank statement.</p>
      <form class="stack-form upi-utr-form" data-utr-form="${esc(o.order_number)}" style="margin-top:12px">
        <div class="form-group">
          <label for="upiUtr-${esc(o.order_number)}">UTR / Reference Number *</label>
          <input type="text" id="upiUtr-${esc(o.order_number)}" value="${esc(o.upi_utr || '')}" placeholder="UTR from your payment app" autocomplete="off" required minlength="6" maxlength="30" ${submitted ? 'disabled' : ''} />
        </div>
        <button type="submit" class="btn-outline btn-block" ${submitted ? 'disabled' : ''}>${submitted ? 'UTR Submitted' : "I've Paid — Submit UTR"}</button>
      </form>
      <p class="upi-note">We ship after we check the payment in our bank statement.</p>
    </div>
  `;
}

// Sides of a saved design that have a print image.
function designSides(design) {
  const sides = [];
  if (design.image_front_url) sides.push('front');
  if (design.image_back_url) sides.push('back');
  return sides;
}

// 2D T-shirt mockup: the T-shirt template with the saved print image on top.
// The print image has the same aspect ratio as the template, so it maps 1:1.
function teeMockupHtml(design, side) {
  const print = side === 'back' ? design.image_back_url : design.image_front_url;
  return `
    <div class="tee-mockup">
      <img class="tee-mockup-base" src="${TEE_IMAGES[side]}" alt="" loading="lazy" />
      ${print ? `<img class="tee-mockup-print" src="${esc(mediaUrl(print))}" alt="" loading="lazy" />` : ''}
    </div>
  `;
}

// Larger preview of a saved design on the 2D T-shirt (front and back).
function openDesignPreview(design) {
  const sides = designSides(design);
  const overlay = document.createElement('div');
  overlay.className = 'design-preview-overlay';
  overlay.innerHTML = `
    <div class="design-preview-dialog" role="dialog" aria-modal="true" aria-label="Design preview">
      <div class="design-preview-head">
        <div>
          <h3 class="design-preview-title">${esc(design.name || 'Untitled design')}</h3>
          <p class="design-preview-sub">This is how your design looks on the T-shirt.</p>
        </div>
        <button type="button" class="design-preview-close" aria-label="Close preview">✕</button>
      </div>
      <div class="design-preview-body">
        ${sides.length ? sides.map(side => `
          <figure class="design-preview-view">
            ${teeMockupHtml(design, side)}
            <figcaption>${side === 'back' ? 'Back view' : 'Front view'}</figcaption>
          </figure>
        `).join('') : '<p class="design-preview-empty">This design has no print image yet. Open the editor to add your image.</p>'}
      </div>
      <div class="design-preview-actions">
        <button type="button" class="btn-outline" data-close-preview>Close</button>
        <a class="btn-gold" href="./custom-tshirts.html?design=${Number(design.id)}">Edit Design</a>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('.design-preview-close').addEventListener('click', close);
  overlay.querySelector('[data-close-preview]').addEventListener('click', close);
  overlay.querySelector('.design-preview-close').focus();
}

function toast(msg, type = 'info') {
  const stack = $('toastStack');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

// Older versions kept addresses on this device only. Move them into the account once.
async function migrateLegacyAddresses() {
  const key = `q7_addresses_${(currentUser?.email || '').toLowerCase()}`;
  let legacy = [];
  try { legacy = JSON.parse(localStorage.getItem(key) || '[]'); } catch { legacy = []; }
  if (!Array.isArray(legacy) || legacy.length === 0) return;
  for (const a of legacy.slice(0, 20)) {
    try {
      const res = await api.addAddress({
        label: a.label || 'Home',
        address: a.address || '',
        city: a.city || '',
        state: a.state || '',
        postal: a.postal || ''
      });
      if (Array.isArray(res.addresses)) myAddresses = res.addresses;
    } catch { /* skip an old entry that is not complete */ }
  }
  try { localStorage.removeItem(key); } catch { /* ignore */ }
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
    const reviewPrompt = reviewableItems.length ? `
      <div class="acc-card" style="margin-bottom:20px;border-color:var(--border-gold)">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px">
          <h3 style="font-family:var(--font-display);font-size:20px;text-transform:uppercase;margin:0">How was your order?</h3>
          <span class="prod-badge">DELIVERED</span>
        </div>
        <p style="color:var(--text-muted);font-size:13px;margin-bottom:12px">Your order is delivered. Share your experience with other customers.</p>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${reviewableItems.map(item => `
            <div class="order-item-row" style="margin:0">
              <img src="${esc(mediaUrl(item.image_url))}" alt="${esc(item.product_name)}" />
              <div style="flex:1">
                <strong>${esc(item.product_name)}</strong>
                <div style="font-size:12px;color:var(--text-muted)">Order ${esc(item.order_number)}</div>
              </div>
              <button type="button" class="btn-gold btn-sm" data-review-product="${item.product_id}">Write a Review</button>
            </div>
          `).join('')}
        </div>
      </div>
    ` : '';
    c.innerHTML = `
      ${reviewPrompt}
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
          <button class="btn-outline btn-block" id="qaDesignsBtn">My Designs (${myDesigns.length})</button>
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
    $('qaDesignsBtn')?.addEventListener('click', () => renderTab('designs'));
    $('qaAddrBtn')?.addEventListener('click', () => renderTab('addresses'));
    $('qaProfBtn')?.addEventListener('click', () => renderTab('profile'));
    c.querySelectorAll('[data-review-product]').forEach(btn => {
      btn.addEventListener('click', () => openReviewModal(Number(btn.dataset.reviewProduct)));
    });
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
            <span style="display:flex;gap:6px;flex-wrap:wrap"><span class="prod-badge">${esc(o.status)}</span>${String(o.payment_method || '').toUpperCase() === 'UPI' ? `<span class="prod-badge">${esc(paymentStatusText(o))}</span>` : ''}</span>
          </div>
          ${renderStatusTimeline(o.status)}
          <div class="order-items-mini">
            ${o.items.map(i => `
              <div class="order-item-row">
                <img src="${esc(mediaUrl(i.image_url))}" alt="${esc(i.product_name)}" />
                <div style="flex:1">
                  <strong>${esc(i.product_name)}</strong>
                  <div style="font-size:12px;color:var(--text-muted)">Size ${esc(i.size)} • ${esc(i.color)} • Qty ${i.qty}</div>
                  ${o.status === 'delivered' && i.product_id ? (
                    reviewedIds.includes(Number(i.product_id))
                      ? '<div class="review-done">✓ You reviewed this item</div>'
                      : `<button type="button" class="btn-gold btn-sm" style="margin-top:6px" data-review-product="${Number(i.product_id)}">Write a Review</button>`
                  ) : ''}
                </div>
                <strong>${formatMoney(i.line_total)}</strong>
              </div>
            `).join('')}
          </div>
          <div style="display:flex;justify-content:space-between;border-top:1px solid var(--border);padding-top:12px;font-size:14px">
            <span style="color:var(--text-muted)">Ship to: ${esc(o.city)}, ${esc(o.state)}</span>
            <strong>Total: ${formatMoney(o.total)}</strong>
          </div>
          ${upiPayBlockHtml(o)}
          <div class="order-card-actions">
            <button type="button" class="btn-outline btn-sm" data-receipt-order="${esc(o.order_number)}">View Receipt</button>
          </div>
        </article>
      `).join('') : '<div class="acc-card"><p style="color:var(--text-muted)">You have not placed any orders yet.</p></div>'}
    `;
    c.querySelectorAll('[data-receipt-order]').forEach(btn => {
      btn.addEventListener('click', () => {
        const o = myOrders.find(x => x.order_number === btn.dataset.receiptOrder);
        if (o) openOrderReceipt(o);
      });
    });
    c.querySelectorAll('[data-review-product]').forEach(btn => {
      btn.addEventListener('click', () => openReviewModal(Number(btn.dataset.reviewProduct)));
    });
    wireUpiAppReturn(c);
    c.querySelectorAll('[data-utr-form]').forEach(form => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const orderNumber = form.dataset.utrForm;
        const input = form.querySelector('input');
        const btn = form.querySelector('button');
        const utrValue = (input?.value || '').trim();
        if (!utrValue) {
          toast('Enter the UTR / reference number from your payment app.', 'error');
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Saving...';
        try {
          const res = await api.submitUtr(orderNumber, utrValue);
          const o = myOrders.find(x => x.order_number === orderNumber);
          if (o && res.order) Object.assign(o, res.order);
          writeAccountCache();
          toast(res.message || 'UTR saved. We will check the payment.', 'success');
          renderTab('orders');
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "I've Paid — Submit UTR";
          toast(err.message, 'error');
        }
      });
    });
    return;
  }

  if (tab === 'designs') {
    c.innerHTML = `
      <h2 class="acc-section-title">My Designs (${myDesigns.length})</h2>
      ${myDesigns.length ? `
        <div class="design-grid">
          ${myDesigns.map(d => {
            const designSideList = designSides(d);
            const cover = designSideList[0] || 'front';
            const metaSides = (d.metadata && d.metadata.sides) || {};
            const imgCount = ['front', 'back'].reduce((n, k) => n + (Array.isArray(metaSides[k]) ? metaSides[k].length : 0), 0);
            const date = String(d.updated_at || d.created_at || '').slice(0, 10);
            const sideLabel = designSideList.length > 1 ? 'Front + Back' : designSideList[0] === 'back' ? 'Back' : 'Front';
            return `
              <article class="design-card">
                <button type="button" class="design-thumb" data-preview-design="${d.id}" aria-label="Preview ${esc(d.name || 'Untitled design')} on a T-shirt">
                  ${teeMockupHtml(d, cover)}
                  <span class="design-preview-hint">Click to preview</span>
                </button>
                <div class="design-info">
                  <strong>${esc(d.name || 'Untitled design')}</strong>
                  <div class="design-meta">${sideLabel} print • ${imgCount} image(s) • Updated ${esc(date)}</div>
                  <div class="design-actions">
                    <a class="btn-gold btn-sm" href="./custom-tshirts.html?design=${d.id}">Edit Design</a>
                    <button type="button" class="btn-outline btn-sm" data-del-design="${d.id}">Delete</button>
                  </div>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      ` : '<div class="acc-card"><p style="color:var(--text-muted)">No saved designs yet. Open the Custom T-Shirts Editor, make a design, and click Save Design. Your designs stay here for next time.</p></div>'}
    `;
    c.querySelectorAll('[data-preview-design]').forEach(btn => {
      btn.addEventListener('click', () => {
        const design = myDesigns.find(x => x.id === Number(btn.dataset.previewDesign));
        if (design) openDesignPreview(design);
      });
    });
    c.querySelectorAll('[data-del-design]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.delDesign);
        if (!window.confirm('Delete this saved design?')) return;
        try {
          await api.deleteMyDesign(id);
          myDesigns = myDesigns.filter(d => d.id !== id);
          toast('Design deleted', 'success');
          renderTab('designs');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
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
        toast('Removed from wishlist');
      });
    });
    return;
  }

  if (tab === 'addresses') {
    const addrs = myAddresses;
    c.innerHTML = `
      <h2 class="acc-section-title">Saved Addresses</h2>
      <div class="addr-grid">
        ${addrs.map(a => `
          <div class="addr-card ${a.is_default ? 'default' : ''}">
            <div style="display:flex;justify-content:space-between;margin-bottom:6px">
              <strong>${esc(a.label || 'Home')}</strong>
              ${a.is_default ? '<span class="prod-badge">DEFAULT</span>' : ''}
            </div>
            <p style="font-size:13.5px;color:var(--text-muted)">${esc(a.address)}<br>${esc(a.city)}, ${esc(a.state)} ${esc(a.postal)}</p>
            <button class="remove-link" data-rm-addr="${Number(a.id)}">Remove Address</button>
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
      btn.addEventListener('click', async () => {
        try {
          const res = await api.deleteAddress(Number(btn.dataset.rmAddr));
          myAddresses = res.addresses || [];
          renderTab('addresses');
          toast('Address removed');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    $('addrForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = e.target.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await api.addAddress({
          label: $('addrLabel').value.trim(),
          address: $('addrStreet').value.trim(),
          city: $('addrCity').value.trim(),
          state: $('addrState').value.trim(),
          postal: $('addrPostal').value.trim()
        });
        myAddresses = res.addresses || [];
        toast('Address saved!', 'success');
        renderTab('addresses');
      } catch (err) {
        toast(err.message, 'error');
        if (submitBtn) submitBtn.disabled = false;
      }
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
        writeAccountCache();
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

// Ask for a review after the order is delivered. Shown when a delivered item is not reviewed yet.
function openReviewModal(productId) {
  const item = reviewableItems.find(r => r.product_id === productId);
  if (!item) return;
  const overlay = document.createElement('div');
  overlay.className = 'review-overlay';
  overlay.innerHTML = `
    <div class="review-dialog">
      <h3 class="modal-title" style="font-size:22px">Write a Review</h3>
      <p class="modal-subtitle" style="margin-bottom:14px">${esc(item.product_name)}</p>
      <form id="accReviewForm" class="stack-form">
        <div class="form-grid-2">
          <div class="form-group">
            <label>Your Name</label>
            <input type="text" value="${esc(currentUser.name || '')}" readonly style="opacity:.75" />
          </div>
          <div class="form-group">
            <label>Rating</label>
            ${starRatingHtml('accRevRating')}
          </div>
        </div>
        <div class="form-group">
          <label>Headline</label>
          <input type="text" id="accRevTitle" placeholder="Sum up your experience" />
        </div>
        <div class="form-group">
          <label>Review</label>
          <textarea id="accRevComment" rows="3" placeholder="How is the fit, fabric, and print quality?" required></textarea>
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button type="button" class="btn-outline" id="accRevCancel">Cancel</button>
          <button type="submit" class="btn-gold">Submit Review</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(overlay);
  initStarRating(overlay.querySelector('.star-rating'));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('#accRevCancel').addEventListener('click', () => overlay.remove());
  overlay.querySelector('#accReviewForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.submitReview(productId, {
        customer_name: currentUser.name,
        rating: Number(overlay.querySelector('input[name="accRevRating"]:checked')?.value || 5),
        title: overlay.querySelector('#accRevTitle').value.trim(),
        comment: overlay.querySelector('#accRevComment').value.trim()
      });
      overlay.remove();
      toast('Thank you! Your review has been published.', 'success');
      const ordersRes = await api.getMyOrders();
      myOrders = ordersRes.orders || [];
      reviewableItems = ordersRes.reviewable || [];
      reviewedIds = ordersRes.reviewed_product_ids || [];
      writeAccountCache();
      renderTab(activeTab);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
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
      localStorage.removeItem(ACCOUNT_CACHE_KEY);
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
      localStorage.removeItem(ACCOUNT_CACHE_KEY);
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
    detachAccountData();
    localStorage.removeItem(ACCOUNT_CACHE_KEY);
    currentUser = null;
    myOrders = [];
    myAddresses = [];
    toast('Signed out');
    showAuth();
  });
}

async function loadUserData() {
  // Load the account and all dashboard data at the same time.
  const [meRes, addrRes, sfRes, ordersRes, prodsRes, designsRes] = await Promise.all([
    api.me(),
    api.getMyAddresses().catch(() => ({ addresses: [] })),
    api.getStorefront(),
    api.getMyOrders(),
    api.getProducts(),
    api.getMyDesigns().catch(() => ({ designs: [] }))
  ]);
  currentUser = meRes.user || null;
  myAddresses = addrRes.addresses || [];
  // Keep the account bag, wishlist, and addresses in step with the other devices.
  if (currentUser) {
    await Promise.all([
      syncCartWithAccount(currentUser).catch(() => {}),
      syncWishlistWithAccount(currentUser).catch(() => {})
    ]);
    if (myAddresses.length === 0) await migrateLegacyAddresses();
  }
  state.settings = sfRes.settings || {};
  myOrders = ordersRes.orders || [];
  reviewableItems = ordersRes.reviewable || [];
  reviewedIds = ordersRes.reviewed_product_ids || [];
  allProducts = prodsRes.products || [];
  myDesigns = designsRes.designs || [];
  writeAccountCache();
}

async function init() {
  initImageLoaders();
  wireEvents();
  initPasswordToggles();
  // Open a tab from the link, for example account.html#orders.
  const hashTab = location.hash.replace(/^#/, '');
  if (['overview', 'orders', 'designs', 'wishlist', 'addresses', 'profile'].includes(hashTab)) activeTab = hashTab;
  if (!getAuthToken()) {
    detachAccountData();
    showAuth();
    return;
  }
  // Show the saved dashboard at once, then refresh it in the background.
  const cached = readAccountCache();
  if (cached && getCachedUser()) {
    applyAccountCache(cached);
    showDashboard();
    try {
      await loadUserData();
      if (activeTab !== 'overview') renderTab(activeTab);
      showDashboard();
    } catch {
      // Keep the saved dashboard on a slow or failed connection.
      if (!getAuthToken()) {
        currentUser = null;
        showAuth();
      }
    }
    return;
  }
  try {
    await loadUserData();
    showDashboard();
  } catch {
    setAuthToken('');
    showAuth();
  }
}

init();
