// Turns a native <select class="control-select"> into a styled dropdown.
// The native select stays in the page as the real value holder, so existing
// code can keep reading select.value and listening for the "change" event.

const CHEVRON_SVG = '<svg class="select-chevron" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK_SVG = '<svg class="select-check" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>';

let menuSeq = 0;
const openWraps = new Set();

function closeWrap(wrap, focusTrigger = false) {
  const api = wrap && wrap._selectApi;
  if (api) api.close(focusTrigger);
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    openWraps.forEach((wrap) => {
      if (!wrap.contains(event.target)) closeWrap(wrap);
    });
  });
}

function enhanceSelect(select) {
  if (!select || select.dataset.enhancedSelect === 'true') return;
  select.dataset.enhancedSelect = 'true';

  const wrap = document.createElement('div');
  wrap.className = 'select-wrap';
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);
  select.classList.add('select-native');

  const labelText = select.getAttribute('aria-label')
    || (select.labels && select.labels[0] ? select.labels[0].textContent.trim() : 'Options');
  const menuId = `selectMenu${++menuSeq}`;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', menuId);
  trigger.setAttribute('aria-label', labelText);
  trigger.innerHTML = `<span class="select-value"></span>${CHEVRON_SVG}`;
  const valueEl = trigger.querySelector('.select-value');

  const menu = document.createElement('ul');
  menu.className = 'select-menu hidden';
  menu.id = menuId;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', labelText);

  const items = [];
  Array.from(select.options).forEach((option, optionIndex) => {
    if (option.hidden) return;
    const li = document.createElement('li');
    li.className = 'select-option';
    li.id = `${menuId}Option${optionIndex}`;
    li.setAttribute('role', 'option');
    li.dataset.value = option.value;
    li.innerHTML = `<span class="select-option-label"></span>${CHECK_SVG}`;
    li.querySelector('.select-option-label').textContent = option.textContent.trim();
    if (option.disabled) {
      li.classList.add('is-disabled');
      li.setAttribute('aria-disabled', 'true');
    }
    const item = { li, option };
    li.addEventListener('click', () => {
      if (option.disabled) return;
      choose(option.value);
    });
    li.addEventListener('mouseenter', () => {
      if (!option.disabled) setHighlight(items.indexOf(item));
    });
    items.push(item);
    menu.appendChild(li);
  });

  wrap.appendChild(trigger);
  wrap.appendChild(menu);

  let highlighted = -1;

  const isOpen = () => !menu.classList.contains('hidden');
  const selectedItem = () => items.find((item) => item.option.value === select.value) || items[0];

  const sync = () => {
    const current = selectedItem();
    valueEl.textContent = current ? current.option.textContent.trim() : '';
    items.forEach((item) => {
      item.li.setAttribute('aria-selected', String(item.option.value === select.value));
    });
    trigger.disabled = select.disabled;
  };

  const setHighlight = (index) => {
    highlighted = index;
    items.forEach((item, i) => item.li.classList.toggle('is-highlighted', i === index));
    if (index >= 0 && items[index]) trigger.setAttribute('aria-activedescendant', items[index].li.id);
    else trigger.removeAttribute('aria-activedescendant');
  };

  const open = () => {
    if (trigger.disabled || isOpen()) return;
    openWraps.forEach((other) => { if (other !== wrap) closeWrap(other); });
    menu.classList.remove('hidden');
    wrap.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    openWraps.add(wrap);
    setHighlight(Math.max(0, items.indexOf(selectedItem())));
  };

  const close = (focusTrigger = false) => {
    if (!isOpen()) return;
    menu.classList.add('hidden');
    wrap.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    openWraps.delete(wrap);
    setHighlight(-1);
    if (focusTrigger) trigger.focus();
  };

  const choose = (value) => {
    const changed = select.value !== value;
    select.value = value; // uses the patched setter below to sync the trigger
    if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
    close(true);
  };

  // Keep the styled dropdown in step when other code sets select.value.
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(select, 'value', {
    configurable: true,
    get() { return nativeValue.get.call(select); },
    set(next) { nativeValue.set.call(select, next); sync(); }
  });
  select.addEventListener('change', sync);

  trigger.addEventListener('click', () => {
    if (isOpen()) close(true);
    else open();
  });

  trigger.addEventListener('keydown', (event) => {
    const { key } = event;
    if (key === 'Tab') { close(); return; }
    if (key === 'Escape') {
      if (isOpen()) { event.preventDefault(); close(true); }
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen()) { open(); return; }
      if (!items.length) return;
      const step = key === 'ArrowDown' ? 1 : -1;
      let next = highlighted + step;
      if (next < 0) next = items.length - 1;
      if (next >= items.length) next = 0;
      setHighlight(next);
      return;
    }
    if (key === 'Home' || key === 'End') {
      if (!isOpen()) return;
      event.preventDefault();
      setHighlight(key === 'Home' ? 0 : items.length - 1);
      return;
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (!isOpen()) { open(); return; }
      const item = items[highlighted];
      if (item && !item.option.disabled) choose(item.option.value);
    }
  });

  wrap._selectApi = { open, close, sync };
  sync();
}

export function enhanceSelects(root = document) {
  root.querySelectorAll('select.control-select:not([data-enhanced-select])').forEach(enhanceSelect);
}
