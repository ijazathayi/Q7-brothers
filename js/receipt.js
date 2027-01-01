import { formatMoney } from './store.js?v=14';

const PAYMENT_LABELS = {
  COD: 'Cash on Delivery',
  UPI: 'UPI / QR',
  CARD: 'Card Payment'
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function paymentLabel(method) {
  const key = String(method || 'COD').trim().toUpperCase();
  return PAYMENT_LABELS[key] || String(method || 'Cash on Delivery');
}

export function formatOrderDate(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });
}

// A printable receipt page. The customer can print it or save it as a PDF.
// Buttons get ids so the opener can attach click handlers (inline handlers are blocked by CSP).
export function buildReceiptDocument(order, standalone = false) {
  const items = Array.isArray(order.items) ? order.items : [];
  const itemRows = items.map((i) => `
    <tr>
      <td>
        <strong>${esc(i.product_name)}</strong>
        <span class="sub">Size ${esc(i.size)} &bull; ${esc(i.color)}</span>
      </td>
      <td class="num">${Number(i.qty) || 1}</td>
      <td class="num">${esc(formatMoney(i.unit_price))}</td>
      <td class="num">${esc(formatMoney(i.line_total))}</td>
    </tr>`).join('');

  const totals = [
    ['Subtotal', formatMoney(order.subtotal)],
    ...(Number(order.discount) > 0 ? [['Discount', `-${formatMoney(order.discount)}`]] : []),
    ['Shipping', Number(order.shipping) > 0 ? formatMoney(order.shipping) : 'Free'],
    ...(Number(order.tax) > 0 ? [['Tax', formatMoney(order.tax)]] : []),
    ['Total', formatMoney(order.total)]
  ];

  const isUpiPending = String(order.payment_method || '').toUpperCase() === 'UPI'
    && String(order.payment_status || 'pending') !== 'paid'
    && order.status !== 'cancelled';
  const statusText = isUpiPending ? 'Payment Pending' : (order.status || 'pending');

  const totalsHtml = totals.map(([label, value], idx) => {
    const last = idx === totals.length - 1;
    return `<tr class="${last ? 'grand' : ''}"><td>${esc(label)}</td><td class="num">${esc(value)}</td></tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Q7 Brothers Receipt - ${esc(order.order_number)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 12px; background: #f4f4f5; color: #111; font-family: Arial, Helvetica, sans-serif; }
  .sheet { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #e4e4e7; border-radius: 12px; overflow: hidden; }
  .head { background: #09090b; color: #fff; padding: 22px 26px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .brand { font-size: 22px; font-weight: 800; letter-spacing: 2px; color: #e8b838; text-transform: uppercase; }
  .doc-type { font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase; color: #a1a1aa; margin-top: 3px; }
  .status { font-size: 11px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; padding: 5px 10px; border-radius: 999px; background: rgba(232,184,56,.16); border: 1px solid rgba(232,184,56,.45); color: #ffd15c; }
  .body { padding: 24px 26px 26px; }
  .meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 24px; margin-bottom: 20px; }
  .meta span { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #777; margin-bottom: 2px; }
  .meta strong { font-size: 14px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 1px; color: #555; margin: 22px 0 8px; }
  table { width: 100%; border-collapse: collapse; }
  .items th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #777; padding: 0 0 6px; border-bottom: 1px solid #e4e4e7; }
  .items td { padding: 10px 0; border-bottom: 1px solid #f0f0f2; font-size: 13px; vertical-align: top; }
  .items th.num, .items td.num, .totals td.num { text-align: right; white-space: nowrap; }
  .items .sub { display: block; font-size: 11.5px; color: #777; margin-top: 2px; }
  .totals { margin-left: auto; max-width: 280px; }
  .totals td { padding: 5px 0; font-size: 13px; color: #555; }
  .totals tr.grand td { border-top: 1px solid #e4e4e7; padding-top: 9px; font-size: 16px; font-weight: 800; color: #111; }
  .address { font-size: 13px; line-height: 1.6; color: #333; }
  .note { margin-top: 22px; padding-top: 14px; border-top: 1px dashed #e4e4e7; font-size: 12px; color: #777; line-height: 1.6; }
  .actions { max-width: 680px; margin: 16px auto 0; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  .actions button { font-family: inherit; font-size: 14px; font-weight: 700; padding: 11px 22px; border-radius: 9px; cursor: pointer; border: none; background: #e8b838; color: #09090b; }
  .actions button.secondary { background: #fff; border: 1px solid #d4d4d8; color: #111; }
  @media (max-width: 520px) { .meta { grid-template-columns: 1fr; } .body { padding: 18px 16px 20px; } .head { padding: 18px 16px; } }
  @media print {
    body { background: #fff; padding: 0; }
    .sheet { border: none; border-radius: 0; max-width: none; }
    .actions { display: none; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="head">
      <div>
        <div class="brand">Q7 Brothers</div>
        <div class="doc-type">${isUpiPending ? 'Order Summary &bull; Not Paid Yet' : 'Receipt &bull; Proof of Purchase'}</div>
      </div>
      <span class="status">${esc(statusText)}</span>
    </div>
    <div class="body">
      <div class="meta">
        <div><span>Order Number</span><strong>${esc(order.order_number)}</strong></div>
        <div><span>Order Date</span><strong>${esc(formatOrderDate(order.created_at))}</strong></div>
        <div><span>Customer</span><strong>${esc(order.customer_name || '')}</strong></div>
        <div><span>Payment Method</span><strong>${esc(paymentLabel(order.payment_method))}</strong></div>
        <div><span>Email</span><strong>${esc(order.email || '')}</strong></div>
        <div><span>Phone</span><strong>${esc(order.phone || '')}</strong></div>
      </div>

      <h2>Items</h2>
      <table class="items">
        <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th></tr></thead>
        <tbody>${itemRows}</tbody>
      </table>

      <table class="totals">${totalsHtml}</table>

      <h2>Delivery Address</h2>
      <div class="address">
        <strong>${esc(order.customer_name || '')}</strong><br>
        ${esc(order.address || '')}<br>
        ${esc([order.city, order.state].filter(Boolean).join(', '))}${order.postal_code ? ` - ${esc(order.postal_code)}` : ''}
      </div>

      <div class="note">
        ${isUpiPending
          ? `Payment is pending for this order. This receipt is not proof of payment. Pay ${esc(formatMoney(order.total))} in your UPI app${order.upi_id ? ` to <strong>${esc(order.upi_id)}</strong>` : ''}, then wait for us to check the bank statement.`
          : `This receipt is your proof of purchase from Q7 Brothers. Keep the order number <strong>${esc(order.order_number)}</strong> for order tracking.`}
        ${order.notes ? `<br>Order notes: ${esc(order.notes)}` : ''}
      </div>
    </div>
  </div>
  <div class="actions">
    <button type="button" id="receiptPrintBtn">Print / Save as PDF</button>
    <button type="button" class="secondary" id="receiptCloseBtn">Close</button>
  </div>${standalone ? `
  <script>
    document.getElementById('receiptPrintBtn').addEventListener('click', function () { window.print(); });
    document.getElementById('receiptCloseBtn').addEventListener('click', function () { window.close(); });
  </script>` : ''}
</body>
</html>`;
}

// Opens the receipt in a new tab. If the browser blocks the tab, the file downloads instead.
export function openOrderReceipt(order) {
  if (!order) return false;
  const html = buildReceiptDocument(order);
  try {
    const win = window.open('', '_blank', 'width=780,height=920');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      const printBtn = win.document.getElementById('receiptPrintBtn');
      const closeBtn = win.document.getElementById('receiptCloseBtn');
      if (printBtn) printBtn.addEventListener('click', () => win.print());
      if (closeBtn) closeBtn.addEventListener('click', () => win.close());
      return true;
    }
  } catch { /* fall through to the download below */ }

  try {
    const blob = new Blob([buildReceiptDocument(order, true)], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Q7-Receipt-${String(order.order_number || 'order').replace(/[^A-Za-z0-9-]/g, '')}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch {
    return false;
  }
}
