export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatInr(paise) {
  const safe = Number.isInteger(paise) ? paise : 0;
  return `₹${(safe / 100).toFixed(2)}`;
}

function formatExpiry(isoOrDate) {
  if (!isoOrDate) return null;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function renderItemsHtml(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const rows = items
    .map((item) => {
      const name = escapeHtml(item.name || 'Item');
      const variant = item.variantLabel ? ` <span style="color:#555;">(${escapeHtml(item.variantLabel)})</span>` : '';
      const qty = Number.isInteger(item.quantity) ? item.quantity : 1;
      const lineTotal = formatInr(item.lineTotalPaise ?? 0);
      return `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #eee;font-size:14px;color:#222;">${name}${variant} &times; ${qty}</td>
        <td style="padding:8px 0;border-bottom:1px solid #eee;font-size:14px;color:#222;text-align:right;white-space:nowrap;">${escapeHtml(lineTotal)}</td>
      </tr>`;
    })
    .join('');

  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0;border-collapse:collapse;">
    <thead>
      <tr>
        <th align="left" style="padding:6px 0;border-bottom:2px solid #222;font-size:12px;text-transform:uppercase;color:#555;">Item</th>
        <th align="right" style="padding:6px 0;border-bottom:2px solid #222;font-size:12px;text-transform:uppercase;color:#555;">Amount</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderItemsText(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return items
    .map((item) => {
      const variant = item.variantLabel ? ` (${item.variantLabel})` : '';
      const qty = Number.isInteger(item.quantity) ? item.quantity : 1;
      return `- ${item.name || 'Item'}${variant} x ${qty}: ${formatInr(item.lineTotalPaise ?? 0)}`;
    })
    .join('\n');
}

function buildCopy(eventType, data, store) {
  const orderNo = data.orderNumber || 'Order';
  const customerName = data.customerName || 'Customer';
  const total = formatInr(data.totalPaise ?? data.amountPaise ?? 0);
  const amount = formatInr(data.amountPaise ?? data.totalPaise ?? 0);
  const expiryText = formatExpiry(data.reservationExpiresAt);
  const isOrphan = Boolean(data.refundTarget === 'ORPHAN');

  switch (eventType) {
    case 'ORDER_CONFIRMED_ONLINE':
      return {
        subject: `Order received — ${orderNo} (${store.name})`,
        heading: 'Order Reserved — Complete Payment',
        intro: `Hi ${customerName}, your order ${orderNo} has been placed and items are reserved for you${expiryText ? ` until ${expiryText}` : ''}. Please complete your online payment to confirm your order.`,
        statusLabel: 'Awaiting Online Payment',
        showItems: true,
        showTotals: true,
      };
    case 'ORDER_CONFIRMED_PAY_AT_STORE':
      return {
        subject: `Pay-at-Store order confirmed — ${orderNo} (${store.name})`,
        heading: 'Order Confirmed for In-Store Pickup',
        intro: `Hi ${customerName}, your Pay-at-Store order ${orderNo} is confirmed and reserved${expiryText ? ` until ${expiryText}` : ''}. Please pay (${total}) at the store counter when collecting your order.`,
        statusLabel: 'Confirmed — Pay at Store',
        showItems: true,
        showTotals: true,
      };
    case 'PAYMENT_SUCCEEDED':
      return {
        subject: `Payment received — ${orderNo} (${store.name})`,
        heading: 'Payment Confirmed',
        intro: `Hi ${customerName}, we received your payment of ${amount} for order ${orderNo}. Our store team will prepare your items for pickup and notify you when ready.`,
        statusLabel: 'Paid & Confirmed',
        showItems: true,
        showTotals: true,
      };
    case 'PAYMENT_FAILED':
      return {
        subject: `Payment failed — ${orderNo} (${store.name})`,
        heading: 'Payment Unsuccessful',
        intro: `Hi ${customerName}, your payment attempt for order ${orderNo} did not go through.${data.reason ? ` Reason: ${data.reason}.` : ''} Your order remains unpaid until resolved or expired.`,
        statusLabel: 'Payment Failed',
        showItems: false,
        showTotals: true,
      };
    case 'ORDER_CANCELLED':
      return {
        subject: `Order cancelled — ${orderNo} (${store.name})`,
        heading: 'Order Cancelled',
        intro: `Hi ${customerName}, order ${orderNo} has been cancelled.${data.reason ? ` Reason: ${data.reason}.` : ''}${data.paymentStatus === 'REFUND_PENDING' ? ' A refund is pending review and processing by our team.' : ''}`,
        statusLabel: 'Cancelled',
        showItems: false,
        showTotals: true,
      };
    case 'ORDER_READY_FOR_PICKUP':
      return {
        subject: `Ready for pickup — ${orderNo} (${store.name})`,
        heading: 'Your Order Is Ready for Pickup',
        intro: `Hi ${customerName}, order ${orderNo} is packed and waiting at our pickup counter. Please bring your order number when collecting.${data.paymentMethod === 'PAY_AT_STORE' ? ` Amount due at pickup: ${total}.` : ''}`,
        statusLabel: 'Ready for Pickup',
        showItems: true,
        showTotals: true,
      };
    case 'ORDER_COLLECTED':
      return {
        subject: `Order collected — ${orderNo} (${store.name})`,
        heading: 'Thank You for Picking Up Your Order',
        intro: `Hi ${customerName}, order ${orderNo} has been collected from our store.${data.collectedMethod ? ` Payment received via ${data.collectedMethod}.` : ''} We appreciate your visit!`,
        statusLabel: 'Collected',
        showItems: true,
        showTotals: true,
      };
    case 'REFUND_INITIATED':
      return {
        subject: `Refund initiated — ${orderNo} (${store.name})`,
        heading: isOrphan ? 'Duplicate Payment Refund Initiated' : 'Refund Initiated',
        intro: isOrphan
          ? `Hi ${customerName}, we initiated a refund of ${amount} for a separate duplicate online payment associated with order ${orderNo}. Your main order status is unchanged.`
          : `Hi ${customerName}, we initiated a refund of ${amount} for order ${orderNo}. We will email you once the refund finishes processing.`,
        statusLabel: 'Refund Pending',
        showItems: false,
        showTotals: false,
        refundAmount: amount,
      };
    case 'REFUND_COMPLETED':
      return {
        subject: `Refund completed — ${orderNo} (${store.name})`,
        heading: isOrphan ? 'Duplicate Payment Refund Completed' : 'Refund Completed',
        intro: isOrphan
          ? `Hi ${customerName}, a refund of ${amount} for the separate duplicate online payment associated with order ${orderNo} has been processed by our payment gateway. Please allow a few business days for it to reflect in your account.`
          : `Hi ${customerName}, your refund of ${amount} for order ${orderNo} has been processed. Please allow a few business days for it to reflect in your account.`,
        statusLabel: 'Refunded',
        showItems: false,
        showTotals: false,
        refundAmount: amount,
      };
    case 'REFUND_FAILED':
      return {
        subject: `Refund update — ${orderNo} (${store.name})`,
        heading: isOrphan ? 'Duplicate Payment Refund Requires Attention' : 'Refund Could Not Be Completed',
        intro: isOrphan
          ? `Hi ${customerName}, we were unable to complete the refund of ${amount} for a separate duplicate online payment associated with order ${orderNo}. Our store team has been alerted and will follow up with you.`
          : `Hi ${customerName}, we were unable to complete your refund of ${amount} for order ${orderNo}. Our store team has been alerted and will follow up directly.`,
        statusLabel: 'Refund Failed — Contact Store',
        showItems: false,
        showTotals: false,
        refundAmount: amount,
      };
    default:
      throw new Error(`Unsupported email notification eventType: ${eventType}`);
  }
}

/**
 * Renders responsive, accessible HTML and plain-text email bodies from sanitized,
 * server-derived notification data. Escapes all dynamic text to prevent HTML injection.
 * Never includes guest access tokens, internal DB IDs, or payment secrets.
 */
export function renderEmailTemplate(eventType, rawData = {}, storeConfig = {}) {
  const store = {
    name: storeConfig.name || 'Cosmetics Store',
    pickupAddress: storeConfig.pickupAddress || 'In-store pickup counter',
    contactEmail: storeConfig.contactEmail || '',
    contactPhone: storeConfig.contactPhone || '',
  };

  const copy = buildCopy(eventType, rawData, store);
  const orderNumber = String(rawData.orderNumber || '');
  const totalsHtml = copy.showTotals
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:12px 0;font-size:14px;color:#222;">
        <tr><td style="padding:3px 0;">Subtotal</td><td align="right" style="padding:3px 0;">${escapeHtml(formatInr(rawData.subtotalPaise ?? rawData.totalPaise ?? 0))}</td></tr>
        ${Number.isInteger(rawData.taxPaise) && rawData.taxPaise > 0 ? `<tr><td style="padding:3px 0;">Tax</td><td align="right" style="padding:3px 0;">${escapeHtml(formatInr(rawData.taxPaise))}</td></tr>` : ''}
        <tr><td style="padding:6px 0;font-weight:700;border-top:1px solid #ddd;">Total</td><td align="right" style="padding:6px 0;font-weight:700;border-top:1px solid #ddd;">${escapeHtml(formatInr(rawData.totalPaise ?? rawData.amountPaise ?? 0))}</td></tr>
      </table>`
    : copy.refundAmount
      ? `<p style="margin:12px 0;font-size:15px;color:#222;"><strong>Refund amount:</strong> ${escapeHtml(copy.refundAmount)}</p>`
      : '';

  const contactParts = [];
  if (store.contactEmail) contactParts.push(store.contactEmail);
  if (store.contactPhone) contactParts.push(store.contactPhone);
  const contactLine = contactParts.join(' | ');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(copy.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f5f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f6f5f3;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e6e2dc;">
          <tr>
            <td style="background-color:#241c1d;color:#ffffff;padding:20px 24px;">
              <div style="font-size:18px;font-weight:700;letter-spacing:0.3px;">${escapeHtml(store.name)}</div>
              <div style="font-size:12px;color:#d6cfd0;margin-top:4px;">In-Store Pickup Only &mdash; We Do Not Ship Orders</div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <h1 style="margin:0 0 12px;font-size:20px;color:#1f1a1b;">${escapeHtml(copy.heading)}</h1>
              <p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#333;">${escapeHtml(copy.intro)}</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#faf8f6;border:1px solid #eee8e2;border-radius:6px;margin:16px 0;">
                <tr>
                  <td style="padding:12px 16px;font-size:13px;color:#555;">
                    <div><strong>Order Number:</strong> ${escapeHtml(orderNumber)}</div>
                    <div style="margin-top:4px;"><strong>Status:</strong> ${escapeHtml(copy.statusLabel)}</div>
                  </td>
                </tr>
              </table>
              ${copy.showItems ? renderItemsHtml(rawData.items) : ''}
              ${totalsHtml}
              <div style="margin-top:20px;padding-top:16px;border-top:1px solid #eee;font-size:13px;line-height:1.5;color:#555;">
                <strong>Store Pickup Only (No Shipping)</strong><br />
                Pickup location: ${escapeHtml(store.pickupAddress)}
                ${contactLine ? `<br />Contact: ${escapeHtml(contactLine)}` : ''}
              </div>
            </td>
          </tr>
          <tr>
            <td style="background-color:#faf8f6;padding:14px 24px;font-size:12px;color:#777;">
              This is a transactional email from ${escapeHtml(store.name)}. Please do not share order links or codes publicly.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textSections = [
    `${store.name} — In-Store Pickup Only (We do not ship orders)`,
    '',
    copy.heading,
    copy.intro,
    '',
    `Order Number: ${orderNumber}`,
    `Status: ${copy.statusLabel}`,
  ];
  if (copy.showItems) {
    const itemsTxt = renderItemsText(rawData.items);
    if (itemsTxt) {
      textSections.push('', 'Items:', itemsTxt);
    }
  }
  if (copy.showTotals) {
    textSections.push('', `Subtotal: ${formatInr(rawData.subtotalPaise ?? rawData.totalPaise ?? 0)}`);
    if (Number.isInteger(rawData.taxPaise) && rawData.taxPaise > 0) {
      textSections.push(`Tax: ${formatInr(rawData.taxPaise)}`);
    }
    textSections.push(`Total: ${formatInr(rawData.totalPaise ?? rawData.amountPaise ?? 0)}`);
  } else if (copy.refundAmount) {
    textSections.push('', `Refund amount: ${copy.refundAmount}`);
  }
  textSections.push(
    '',
    'Store Pickup Only (No Shipping)',
    `Pickup location: ${store.pickupAddress}`,
    ...(contactLine ? [`Contact: ${contactLine}`] : [])
  );

  return {
    subject: copy.subject,
    html,
    text: textSections.join('\n'),
  };
}
