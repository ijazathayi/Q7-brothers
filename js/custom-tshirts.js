import { api, getAuthToken } from './api.js';

const gate = document.getElementById('customGate');

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hasStaffRole(user) {
  const roles = String(user?.role || '').split(',').map(r => r.trim().toLowerCase());
  return roles.includes('admin') || roles.includes('developer');
}

function renderLocked(message) {
  gate.innerHTML = `
    <span class="eyebrow">STAFF ONLY</span>
    <h1 class="section-title">Custom T-Shirts Editor</h1>
    <p class="custom-copy">${esc(message)}</p>
    <div class="about-actions">
      <a href="./account.html" class="btn-gold">Sign In</a>
      <a href="./index.html" class="btn-outline">Back to Store</a>
    </div>
  `;
}

function renderEditor(user) {
  gate.innerHTML = `
    <span class="eyebrow">STAFF ONLY</span>
    <h1 class="section-title">Custom T-Shirts Editor</h1>
    <p class="custom-copy">Signed in as ${esc(user.name || user.email)} (${esc(user.role || '')}). The editor will be added on this page.</p>
    <div class="about-actions">
      <a href="./index.html" class="btn-outline">Back to Store</a>
    </div>
  `;
}

async function init() {
  if (!getAuthToken()) {
    renderLocked('This page is only for admin and developer accounts. Sign in to open it.');
    return;
  }
  try {
    const { user } = await api.me();
    if (!hasStaffRole(user)) {
      renderLocked('This page is only for admin and developer accounts.');
      return;
    }
    renderEditor(user);
  } catch {
    renderLocked('This page is only for admin and developer accounts. Sign in to open it.');
  }
}

init();
