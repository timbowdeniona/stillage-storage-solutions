import type { OrderItemRecord, OrderRecord } from '../../db/schema';
import type {
  NotificationChannel,
  NotificationEventType,
  OrderNotificationRecord,
  OrderShippingAddress,
} from './orderFulfilment';

export interface NotificationChannelStatus {
  slack: {
    configured: boolean;
    mode?: 'bot_token' | 'webhook' | 'unconfigured';
    channel?: string;
  };
  email: {
    configured: boolean;
    adminRecipients: string[];
    fromEmail: string;
  };
}

export interface RenderedOrderEmail {
  subject: string;
  html: string;
  text: string;
}

export interface DispatchOrderNotificationsInput {
  order: Pick<
    OrderRecord,
    | 'orderReference'
    | 'customerEmail'
    | 'companyName'
    | 'purchaseOrderNumber'
    | 'paymentMode'
    | 'status'
    | 'hostedInvoiceUrl'
    | 'invoicePdfUrl'
    | 'invoiceNumber'
    | 'itemsJson'
    | 'totalUnits'
    | 'subtotalExVatPence'
    | 'deliveryExVatPence'
    | 'vatPence'
    | 'totalIncVatPence'
    | 'postcode'
    | 'deliveryZone'
    | 'requiresTailLift'
    | 'contactName'
    | 'contactPhone'
    | 'shippingAddressJson'
    | 'deliveryNotes'
    | 'palletCount'
    | 'fulfilmentStatus'
    | 'carrierName'
    | 'consignmentNumber'
    | 'trackingUrl'
    | 'estimatedDeliveryDate'
    | 'notificationsJson'
    | 'createdAt'
  >;
  eventType: NotificationEventType;
  siteOrigin?: string;
  channels?: NotificationChannel[];
  includeCustomerEmail?: boolean;
  forceResend?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface DispatchOrderNotificationsResult {
  recordsToAppend: OrderNotificationRecord[];
  adminNotified: boolean;
  customerNotified: boolean;
  dispatchNotified: boolean;
  preview: {
    slackPayload: Record<string, unknown>;
    adminEmail: RenderedOrderEmail;
    customerEmail: RenderedOrderEmail;
  };
}

const DEFAULT_FROM_EMAIL = 'Stillage Storage Solutions <orders@stillagestoragesolutions.co.uk>';
const DEFAULT_ADMIN_EMAILS = ['timdbowden@gmail.com', 'admin@plantandrobinson.com'];

function readEnv(
  key: string,
  env?: Record<string, string | undefined>
): string {
  const source = env ?? (typeof process !== 'undefined' ? process.env : {});
  return (source?.[key] || '').trim();
}

function isConfiguredSecret(val: string, placeholderPrefixes: string[]): boolean {
  if (!val) return false;
  return !placeholderPrefixes.some((prefix) => val.includes(prefix));
}

function resolveSiteOrigin(
  siteOrigin?: string,
  env?: Record<string, string | undefined>
): string {
  const raw =
    siteOrigin?.trim() ||
    readEnv('NEXT_PUBLIC_SITE_URL', env) ||
    'https://stillagestoragesolutions.co.uk';
  return raw.replace(/\/+$/, '');
}

export function getAdminNotificationRecipients(
  env?: Record<string, string | undefined>
): string[] {
  const raw =
    readEnv('ADMIN_NOTIFICATION_EMAILS', env) ||
    readEnv('ADMIN_EMAILS', env);
  if (!raw) return [...DEFAULT_ADMIN_EMAILS];
  const parsed = Array.from(
    new Set(
      raw
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email.includes('@'))
    )
  );
  return parsed.length > 0 ? parsed : [...DEFAULT_ADMIN_EMAILS];
}

export function getNotificationChannelStatus(
  env?: Record<string, string | undefined>
): NotificationChannelStatus {
  const slackUrl = readEnv('SLACK_ORDER_WEBHOOK_URL', env);
  const botToken = readEnv('SLACK_BOT_TOKEN', env);
  const botChannel = readEnv('SLACK_ORDER_CHANNEL', env);
  const resendKey = readEnv('RESEND_API_KEY', env);
  const fromEmail = readEnv('ORDER_NOTIFICATION_FROM_EMAIL', env) || DEFAULT_FROM_EMAIL;

  const botConfigured =
    botToken.startsWith('xoxb-') &&
    isConfiguredSecret(botToken, ['xoxb-your-', 'YOUR_SLACK']) &&
    Boolean(botChannel);
  const webhookConfigured =
    slackUrl.startsWith('https://hooks.slack.com/') &&
    isConfiguredSecret(slackUrl, ['T00000000', 'XXXXXXXX']);

  const slackMode: 'bot_token' | 'webhook' | 'unconfigured' = botConfigured
    ? 'bot_token'
    : webhookConfigured
      ? 'webhook'
      : 'unconfigured';

  return {
    slack: {
      configured: botConfigured || webhookConfigured,
      mode: slackMode,
      ...(botChannel ? { channel: botChannel } : {}),
    },
    email: {
      configured: isConfiguredSecret(resendKey, ['re_your_', 'your_resend']),
      adminRecipients: getAdminNotificationRecipients(env),
      fromEmail,
    },
  };
}

function formatGbp(pence: number): string {
  const safe = Number.isFinite(pence) ? pence : 0;
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe / 100);
}

export function escapeHtml(input: unknown): string {
  const str = input === null || input === undefined ? '' : String(input);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatAddressSingleLine(
  addr: OrderShippingAddress | null | undefined,
  postcode: string
): string {
  const parts = [
    addr?.line1?.trim(),
    addr?.line2?.trim(),
    addr?.city?.trim(),
    addr?.county?.trim(),
    (addr?.postalCode || postcode || '').trim().toUpperCase(),
  ].filter(Boolean);
  return parts.join(', ');
}

function getEventHeadline(eventType: NotificationEventType, orderRef: string): string {
  switch (eventType) {
    case 'order_paid':
      return `New Paid Card Order — ${orderRef}`;
    case 'proforma_raised':
      return `New 30-Day B2B Proforma — ${orderRef}`;
    case 'proforma_paid':
      return `30-Day B2B Proforma Paid — ${orderRef}`;
    case 'order_dispatched':
      return `HGV Pallet Dispatched — ${orderRef}`;
  }
}

export function buildSlackOrderPayload(
  order: DispatchOrderNotificationsInput['order'],
  eventType: NotificationEventType,
  siteOrigin?: string
): Record<string, unknown> {
  const origin = resolveSiteOrigin(siteOrigin);
  const orderUrl = `${origin}/admin/orders?ref=${encodeURIComponent(order.orderReference)}`;
  const jobSheetUrl = `${origin}/admin/orders/${encodeURIComponent(order.orderReference)}/print?doc=jobsheet`;
  const exVatPence = (order.subtotalExVatPence || 0) + (order.deliveryExVatPence || 0);
  const pallets = order.palletCount || Math.max(1, Math.ceil((order.totalUnits || 1) / 4));
  const items = Array.isArray(order.itemsJson) ? order.itemsJson : [];
  const headline = getEventHeadline(eventType, order.orderReference);

  const offloadingAlert = order.requiresTailLift
    ? `:warning: *TAIL-LIFT + PUMP TRUCK OFFLOADING REQUIRED* (${pallets} HGV Pallet${pallets > 1 ? 's' : ''})`
    : `:truck: *Forklift On-Site Confirmed* (${pallets} HGV Pallet${pallets > 1 ? 's' : ''})`;

  const itemLines =
    items.length > 0
      ? items
          .map(
            (item: OrderItemRecord) =>
              `• *${item.quantity}x ${item.sku}* — ${item.title}\n   Finish: *${item.finishName}* | Base: *${item.mobilityName}* | Line: ${formatGbp(item.lineSubtotalExVatPence)} Ex. VAT`
          )
          .join('\n')
      : `• ${order.totalUnits} configured stillage unit(s)`;

  const addressLine = formatAddressSingleLine(order.shippingAddressJson, order.postcode);
  const contactText = [
    order.contactName || order.shippingAddressJson?.recipientName || 'Site Contact TBC',
    order.contactPhone || 'Phone TBC',
  ].join(' · ');

  const fields: Array<{ type: 'mrkdwn'; text: string }> = [
    {
      type: 'mrkdwn',
      text: `*Customer / Company*\n${order.companyName || order.customerEmail}\n${order.customerEmail}`,
    },
    {
      type: 'mrkdwn',
      text: `*Order Total*\n*${formatGbp(exVatPence)} Ex. VAT* (${formatGbp(order.totalIncVatPence)} Inc. VAT)`,
    },
    {
      type: 'mrkdwn',
      text: `*Delivery Destination*\n${addressLine}${order.deliveryZone ? `\n_${order.deliveryZone}_` : ''}`,
    },
    {
      type: 'mrkdwn',
      text: `*Site Contact & PO*\n${contactText}${order.purchaseOrderNumber ? `\nPO: \`${order.purchaseOrderNumber}\`` : ''}`,
    },
  ];

  const blocks: Array<Record<string, unknown>> = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: headline,
        emoji: true,
      },
    },
    {
      type: 'section',
      fields,
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: offloadingAlert,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Workshop Build Specification (${order.totalUnits} Unit${order.totalUnits === 1 ? '' : 's'})*\n${itemLines}`,
      },
    },
  ];

  if (order.deliveryNotes?.trim()) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `*Site / Access Note:* ${order.deliveryNotes.trim()}`,
        },
      ],
    });
  }

  if (eventType === 'order_dispatched' && (order.carrierName || order.consignmentNumber)) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*HGV Dispatch Details*\nCarrier: *${order.carrierName || 'TBC'}* · Consignment: \`${order.consignmentNumber || 'TBC'}\`${order.estimatedDeliveryDate ? ` · Est. Delivery: *${order.estimatedDeliveryDate}*` : ''}`,
      },
    });
  }

  const actionElements: Array<Record<string, unknown>> = [
    {
      type: 'button',
      style: 'primary',
      text: {
        type: 'plain_text',
        text: 'Open in Fulfilment Hub',
        emoji: false,
      },
      url: orderUrl,
    },
    {
      type: 'button',
      text: {
        type: 'plain_text',
        text: 'Print Workshop Job Sheet',
        emoji: false,
      },
      url: jobSheetUrl,
    },
  ];

  if (order.hostedInvoiceUrl) {
    actionElements.push({
      type: 'button',
      text: {
        type: 'plain_text',
        text: 'View Stripe Invoice',
        emoji: false,
      },
      url: order.hostedInvoiceUrl,
    });
  }

  blocks.push({
    type: 'actions',
    elements: actionElements,
  });

  return {
    text: `${headline} — ${order.companyName || order.customerEmail} — ${formatGbp(exVatPence)} Ex. VAT (${order.postcode})`,
    blocks,
  };
}

function buildItemsHtmlRows(items: OrderItemRecord[]): string {
  return items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #DCE1E7;font-family:monospace;font-size:12px;font-weight:700;color:#0F2342;">${escapeHtml(item.sku)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #DCE1E7;font-size:13px;color:#1C2026;">
          <strong>${escapeHtml(item.title)}</strong><br />
          <span style="color:#4A525D;font-size:12px;">Finish: ${escapeHtml(item.finishName)} &middot; Base: ${escapeHtml(item.mobilityName)}</span>
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #DCE1E7;text-align:right;font-family:monospace;font-size:13px;">${escapeHtml(item.quantity)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #DCE1E7;text-align:right;font-family:monospace;font-size:13px;font-weight:700;color:#0F2342;">${escapeHtml(formatGbp(item.lineSubtotalExVatPence))}</td>
      </tr>`
    )
    .join('');
}

export function buildAdminOrderEmail(
  order: DispatchOrderNotificationsInput['order'],
  eventType: NotificationEventType,
  siteOrigin?: string
): RenderedOrderEmail {
  const origin = resolveSiteOrigin(siteOrigin);
  const orderUrl = `${origin}/admin/orders?ref=${encodeURIComponent(order.orderReference)}`;
  const printUrl = `${origin}/admin/orders/${encodeURIComponent(order.orderReference)}/print?doc=jobsheet`;
  const exVatPence = (order.subtotalExVatPence || 0) + (order.deliveryExVatPence || 0);
  const pallets = order.palletCount || Math.max(1, Math.ceil((order.totalUnits || 1) / 4));
  const items = Array.isArray(order.itemsJson) ? order.itemsJson : [];
  const addressLine = formatAddressSingleLine(order.shippingAddressJson, order.postcode);
  const subject = `[SSS Admin] ${getEventHeadline(eventType, order.orderReference)} (${formatGbp(exVatPence)} Ex. VAT)`;

  const offloadNotice = order.requiresTailLift
    ? `TAIL-LIFT + PUMP TRUCK REQUIRED (${pallets} Pallet${pallets > 1 ? 's' : ''})`
    : `Forklift On-Site Confirmed (${pallets} Pallet${pallets > 1 ? 's' : ''})`;

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background-color:#F1F4F7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1C2026;">
  <div style="max-width:680px;margin:0 auto;background:#FFFFFF;border:1px solid #DCE1E7;border-radius:6px;overflow:hidden;">
    <div style="background:#0F2342;color:#FFFFFF;padding:20px 24px;border-bottom:4px solid #145DA0;">
      <div style="font-family:monospace;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#93C5FD;">Stillage Storage Solutions &middot; Admin Fulfilment Alert</div>
      <h1 style="margin:6px 0 0;font-size:22px;line-height:1.25;">${escapeHtml(getEventHeadline(eventType, order.orderReference))}</h1>
    </div>

    <div style="padding:20px 24px;">
      <div style="padding:12px 14px;border-radius:4px;margin-bottom:18px;font-family:monospace;font-size:12px;font-weight:700;background:${order.requiresTailLift ? '#FEF3C7' : '#ECFDF5'};border:1px solid ${order.requiresTailLift ? '#D97706' : '#00897B'};color:${order.requiresTailLift ? '#92400E' : '#065F46'};">
        ${escapeHtml(offloadNotice)}
      </div>

      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:18px;">
        <tr>
          <td style="padding:6px 0;color:#4A525D;width:160px;">Buyer / Company</td>
          <td style="padding:6px 0;font-weight:700;color:#0F2342;">${escapeHtml(order.companyName || order.customerEmail)} (${escapeHtml(order.customerEmail)})</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#4A525D;">Delivery Address</td>
          <td style="padding:6px 0;font-weight:600;">${escapeHtml(addressLine)}${order.deliveryZone ? ` &middot; ${escapeHtml(order.deliveryZone)}` : ''}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#4A525D;">Site Contact</td>
          <td style="padding:6px 0;">${escapeHtml(order.contactName || 'TBC')} &middot; ${escapeHtml(order.contactPhone || 'Phone TBC')}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#4A525D;">Payment &amp; PO</td>
          <td style="padding:6px 0;font-family:monospace;">${escapeHtml(order.paymentMode === 'b2b_proforma' ? '30-Day B2B Proforma' : 'Stripe Card')} (${escapeHtml(order.status.toUpperCase())})${order.purchaseOrderNumber ? ` &middot; PO: ${escapeHtml(order.purchaseOrderNumber)}` : ''}</td>
        </tr>
        ${
          order.deliveryNotes
            ? `<tr><td style="padding:6px 0;color:#4A525D;">Site Access Notes</td><td style="padding:6px 0;">${escapeHtml(order.deliveryNotes)}</td></tr>`
            : ''
        }
      </table>

      <table style="width:100%;border-collapse:collapse;border:1px solid #DCE1E7;margin-bottom:18px;">
        <thead>
          <tr style="background:#F1F4F7;font-family:monospace;font-size:11px;text-transform:uppercase;color:#4A525D;">
            <th style="padding:8px 12px;text-align:left;">SKU</th>
            <th style="padding:8px 12px;text-align:left;">Specification</th>
            <th style="padding:8px 12px;text-align:right;">Qty</th>
            <th style="padding:8px 12px;text-align:right;">Ex. VAT</th>
          </tr>
        </thead>
        <tbody>
          ${buildItemsHtmlRows(items)}
        </tbody>
      </table>

      <div style="text-align:right;font-family:monospace;font-size:13px;margin-bottom:22px;">
        <div>Goods: <strong>${escapeHtml(formatGbp(order.subtotalExVatPence))}</strong> &middot; HGV Freight: <strong>${escapeHtml(formatGbp(order.deliveryExVatPence))}</strong></div>
        <div style="margin-top:4px;font-size:15px;color:#0F2342;"><strong>Total Ex. VAT: ${escapeHtml(formatGbp(exVatPence))}</strong> (Inc. VAT: ${escapeHtml(formatGbp(order.totalIncVatPence))})</div>
      </div>

      <div style="display:flex;gap:12px;flex-wrap:wrap;">
        <a href="${escapeHtml(orderUrl)}" style="display:inline-block;background:#145DA0;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:11px 18px;border-radius:4px;">Open in Fulfilment Hub</a>
        <a href="${escapeHtml(printUrl)}" style="display:inline-block;background:#0F2342;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:11px 18px;border-radius:4px;">Print Workshop Job Sheet</a>
      </div>
    </div>
  </div>
</body>
</html>`;

  const text = [
    getEventHeadline(eventType, order.orderReference),
    `Company: ${order.companyName || order.customerEmail} (${order.customerEmail})`,
    `Value: ${formatGbp(exVatPence)} Ex. VAT (${formatGbp(order.totalIncVatPence)} Inc. VAT)`,
    `Offloading: ${offloadNotice}`,
    `Delivery: ${addressLine}`,
    `Contact: ${order.contactName || 'TBC'} / ${order.contactPhone || 'Phone TBC'}`,
    order.purchaseOrderNumber ? `PO: ${order.purchaseOrderNumber}` : null,
    '',
    'Items:',
    ...items.map(
      (i) =>
        `- ${i.quantity}x ${i.sku} ${i.title} (${i.finishName}, ${i.mobilityName}) = ${formatGbp(i.lineSubtotalExVatPence)} Ex. VAT`
    ),
    '',
    `Manage order: ${orderUrl}`,
    `Print job sheet: ${printUrl}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  return { subject, html, text };
}

export function buildCustomerOrderEmail(
  order: DispatchOrderNotificationsInput['order'],
  eventType: NotificationEventType,
  siteOrigin?: string
): RenderedOrderEmail {
  const origin = resolveSiteOrigin(siteOrigin);
  const accountUrl = `${origin}/account`;
  const exVatPence = (order.subtotalExVatPence || 0) + (order.deliveryExVatPence || 0);
  const pallets = order.palletCount || Math.max(1, Math.ceil((order.totalUnits || 1) / 4));
  const items = Array.isArray(order.itemsJson) ? order.itemsJson : [];
  const addressLine = formatAddressSingleLine(order.shippingAddressJson, order.postcode);

  let subject = `Order Confirmation ${order.orderReference} — Stillage Storage Solutions`;
  let introHeading = `Order Confirmed: ${order.orderReference}`;
  let introCopy =
    'Thank you for your order. Our Wrexham steel fabrication team has logged your build specification.';

  if (eventType === 'proforma_raised') {
    subject = `30-Day B2B VAT Proforma ${order.invoiceNumber || order.orderReference} — Stillage Storage Solutions`;
    introHeading = `B2B Proforma Invoice Ready: ${order.invoiceNumber || order.orderReference}`;
    introCopy =
      'Your 30-day B2B Proforma Invoice has been generated. Once payment is received or cleared by our accounts desk, your stillages will enter Wrexham workshop fabrication.';
  } else if (eventType === 'proforma_paid') {
    subject = `Payment Received for ${order.orderReference} — Queued for Fabrication`;
    introHeading = `Payment Confirmed: ${order.orderReference}`;
    introCopy =
      'Thank you — payment for your B2B Proforma Invoice has been confirmed and your order is now queued for fabrication in our Wrexham workshop.';
  } else if (eventType === 'order_dispatched') {
    subject = `HGV Pallet Dispatch Advice: ${order.orderReference} — Stillage Storage Solutions`;
    introHeading = `Your Stillages Have Been Dispatched: ${order.orderReference}`;
    introCopy =
      'Your order has left our Wrexham fabrication facility via UK HGV pallet freight.';
  }

  const dispatchBlock =
    eventType === 'order_dispatched'
      ? `<div style="background:#ECFDF5;border:1px solid #00897B;border-radius:4px;padding:14px 16px;margin-bottom:18px;">
          <div style="font-family:monospace;font-size:11px;text-transform:uppercase;font-weight:700;color:#065F46;">HGV Pallet Consignment Details</div>
          <div style="margin-top:6px;font-size:13px;color:#0F2342;">
            Haulier: <strong>${escapeHtml(order.carrierName || 'UK Pallet Network')}</strong><br />
            Consignment Ref: <strong style="font-family:monospace;">${escapeHtml(order.consignmentNumber || 'Confirmed at Depot')}</strong><br />
            ${order.estimatedDeliveryDate ? `Estimated Delivery: <strong>${escapeHtml(order.estimatedDeliveryDate)}</strong><br />` : ''}
            Offloading Booked: <strong>${order.requiresTailLift ? 'Tail-Lift Offloading + Pump Truck' : 'Forklift On-Site Required'}</strong> (${pallets} Pallet${pallets > 1 ? 's' : ''})
          </div>
          ${
            order.trackingUrl
              ? `<div style="margin-top:10px;"><a href="${escapeHtml(order.trackingUrl)}" style="display:inline-block;background:#00897B;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:12px;padding:8px 14px;border-radius:4px;">Track Consignment</a></div>`
              : ''
          }
        </div>`
      : '';

  const invoiceButtons =
    order.hostedInvoiceUrl || order.invoicePdfUrl
      ? `<div style="margin-bottom:18px;">
          ${order.hostedInvoiceUrl ? `<a href="${escapeHtml(order.hostedInvoiceUrl)}" style="display:inline-block;background:#145DA0;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:10px 16px;border-radius:4px;margin-right:10px;">View &amp; Pay VAT Invoice</a>` : ''}
          ${order.invoicePdfUrl ? `<a href="${escapeHtml(order.invoicePdfUrl)}" style="display:inline-block;background:#0F2342;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:10px 16px;border-radius:4px;">Download Invoice PDF</a>` : ''}
        </div>`
      : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background-color:#F1F4F7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1C2026;">
  <div style="max-width:660px;margin:0 auto;background:#FFFFFF;border:1px solid #DCE1E7;border-radius:6px;overflow:hidden;">
    <div style="background:#0F2342;color:#FFFFFF;padding:20px 24px;border-bottom:4px solid #145DA0;">
      <div style="font-family:monospace;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#93C5FD;">Stillage Storage Solutions &middot; Wrexham, UK</div>
      <h1 style="margin:6px 0 0;font-size:21px;line-height:1.3;">${escapeHtml(introHeading)}</h1>
    </div>
    <div style="padding:22px 24px;">
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#1C2026;">${escapeHtml(introCopy)}</p>
      ${dispatchBlock}
      ${invoiceButtons}
      <div style="background:#FAF5EE;border:1px solid #DCE1E7;padding:12px 14px;font-size:12px;margin-bottom:18px;">
        <strong>Delivery To:</strong> ${escapeHtml(addressLine)}<br />
        <strong>Offloading:</strong> ${order.requiresTailLift ? 'Tail-Lift + Pump Truck' : 'Forklift On-Site'} (${pallets} HGV Pallet${pallets > 1 ? 's' : ''})
        ${order.purchaseOrderNumber ? `<br /><strong>PO Reference:</strong> ${escapeHtml(order.purchaseOrderNumber)}` : ''}
      </div>
      <table style="width:100%;border-collapse:collapse;border:1px solid #DCE1E7;margin-bottom:16px;">
        <thead>
          <tr style="background:#F1F4F7;font-family:monospace;font-size:11px;text-transform:uppercase;color:#4A525D;">
            <th style="padding:8px 12px;text-align:left;">SKU</th>
            <th style="padding:8px 12px;text-align:left;">Item</th>
            <th style="padding:8px 12px;text-align:right;">Qty</th>
            <th style="padding:8px 12px;text-align:right;">Ex. VAT</th>
          </tr>
        </thead>
        <tbody>
          ${buildItemsHtmlRows(items)}
        </tbody>
      </table>
      <div style="text-align:right;font-family:monospace;font-size:13px;margin-bottom:20px;">
        <div>Total Ex. VAT: <strong>${escapeHtml(formatGbp(exVatPence))}</strong> &middot; VAT (20%): <strong>${escapeHtml(formatGbp(order.vatPence))}</strong></div>
        <div style="margin-top:4px;font-size:15px;color:#0F2342;"><strong>Total Inc. VAT: ${escapeHtml(formatGbp(order.totalIncVatPence))}</strong></div>
      </div>
      <a href="${escapeHtml(accountUrl)}" style="display:inline-block;background:#145DA0;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;padding:10px 18px;border-radius:4px;">Track Order in Customer Portal</a>
      <p style="margin:20px 0 0;font-size:11px;color:#4A525D;">Need to update site access or offloading? Call our Wrexham Trade Desk on 01978 800 500.<br />VAT Reg: GB 419 8820 14</p>
    </div>
  </div>
</body>
</html>`;

  const text = [
    introHeading,
    introCopy,
    eventType === 'order_dispatched'
      ? `Carrier: ${order.carrierName || 'UK Pallet Network'} | Consignment: ${order.consignmentNumber || 'TBC'}${order.estimatedDeliveryDate ? ` | Est. Delivery: ${order.estimatedDeliveryDate}` : ''}`
      : null,
    `Delivery: ${addressLine}`,
    `Total Ex. VAT: ${formatGbp(exVatPence)} | Total Inc. VAT: ${formatGbp(order.totalIncVatPence)}`,
    order.hostedInvoiceUrl ? `Stripe Invoice: ${order.hostedInvoiceUrl}` : null,
    order.trackingUrl ? `Track Shipment: ${order.trackingUrl}` : null,
    `Customer Portal: ${accountUrl}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  return { subject, html, text };
}

function hasNotificationAlreadyRecorded(
  existing: OrderNotificationRecord[] | null | undefined,
  channel: NotificationChannel,
  eventType: NotificationEventType,
  recipient?: string
): boolean {
  if (!Array.isArray(existing)) return false;
  return existing.some(
    (entry) =>
      entry.channel === channel &&
      entry.eventType === eventType &&
      (!recipient || entry.recipient === recipient) &&
      (entry.status === 'sent' ||
        entry.status === 'skipped_unconfigured' ||
        entry.status === 'failed')
  );
}

function makeNotificationId(channel: NotificationChannel, idx: number): string {
  return `notif-${channel}-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function dispatchOrderNotifications(
  input: DispatchOrderNotificationsInput
): Promise<DispatchOrderNotificationsResult> {
  const {
    order,
    eventType,
    siteOrigin,
    channels = ['slack', 'email'],
    includeCustomerEmail = false,
    forceResend = false,
    env,
    fetchImpl = fetch,
  } = input;

  const status = getNotificationChannelStatus(env);
  const slackPayload = buildSlackOrderPayload(order, eventType, siteOrigin);
  const adminEmail = buildAdminOrderEmail(order, eventType, siteOrigin);
  const customerEmail = buildCustomerOrderEmail(order, eventType, siteOrigin);
  const existing = Array.isArray(order.notificationsJson) ? order.notificationsJson : [];
  const nowIso = new Date().toISOString();

  const recordsToAppend: OrderNotificationRecord[] = [];
  const tasks: Array<Promise<void>> = [];
  let adminNotified = false;
  let customerNotified = false;
  let dispatchNotified = false;

  // 1. Slack Channel Dispatch (supports SLACK_BOT_TOKEN + SLACK_ORDER_CHANNEL or SLACK_ORDER_WEBHOOK_URL)
  if (channels.includes('slack')) {
    const botToken = readEnv('SLACK_BOT_TOKEN', env);
    const botChannel = readEnv('SLACK_ORDER_CHANNEL', env);
    const slackRecipient =
      status.slack.mode === 'bot_token' && botChannel ? botChannel : '#orders';

    const slackAlreadySent =
      !forceResend &&
      hasNotificationAlreadyRecorded(existing, 'slack', eventType, slackRecipient);

    if (!slackAlreadySent) {
      if (!status.slack.configured) {
        recordsToAppend.push({
          id: makeNotificationId('slack', 1),
          channel: 'slack',
          eventType,
          recipient: slackRecipient,
          status: 'skipped_unconfigured',
          subject: getEventHeadline(eventType, order.orderReference),
          providerId: null,
          error:
            'Neither SLACK_BOT_TOKEN+SLACK_ORDER_CHANNEL nor SLACK_ORDER_WEBHOOK_URL is configured',
          createdAt: nowIso,
        });
      } else if (status.slack.mode === 'bot_token') {
        tasks.push(
          (async () => {
            try {
              const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${botToken}`,
                  'Content-Type': 'application/json; charset=utf-8',
                },
                body: JSON.stringify({
                  channel: botChannel,
                  text: slackPayload.text,
                  blocks: slackPayload.blocks,
                  unfurl_links: false,
                }),
              });
              const rawText = await res.text().catch(() => '');
              let apiJson: { ok?: boolean; ts?: string; error?: string } = {};
              try {
                apiJson = rawText ? (JSON.parse(rawText) as typeof apiJson) : {};
              } catch {
                // ignore non-JSON
              }

              if (!res.ok || apiJson.ok !== true) {
                recordsToAppend.push({
                  id: makeNotificationId('slack', 2),
                  channel: 'slack',
                  eventType,
                  recipient: slackRecipient,
                  status: 'failed',
                  subject: getEventHeadline(eventType, order.orderReference),
                  providerId: null,
                  error: apiJson.error
                    ? `Slack API error: ${apiJson.error}`
                    : `Slack HTTP ${res.status}`,
                  createdAt: new Date().toISOString(),
                });
                return;
              }

              adminNotified = true;
              if (eventType === 'order_dispatched') dispatchNotified = true;
              recordsToAppend.push({
                id: makeNotificationId('slack', 2),
                channel: 'slack',
                eventType,
                recipient: slackRecipient,
                status: 'sent',
                subject: getEventHeadline(eventType, order.orderReference),
                providerId: apiJson.ts || 'slack-chat-postMessage',
                error: null,
                createdAt: new Date().toISOString(),
              });
            } catch (err) {
              recordsToAppend.push({
                id: makeNotificationId('slack', 2),
                channel: 'slack',
                eventType,
                recipient: slackRecipient,
                status: 'failed',
                subject: getEventHeadline(eventType, order.orderReference),
                providerId: null,
                error: err instanceof Error ? err.message : 'Slack request failed',
                createdAt: new Date().toISOString(),
              });
            }
          })()
        );
      } else {
        const webhookUrl = readEnv('SLACK_ORDER_WEBHOOK_URL', env);
        tasks.push(
          (async () => {
            try {
              const res = await fetchImpl(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(slackPayload),
              });
              if (!res.ok) {
                const errText = await res.text().catch(() => '');
                recordsToAppend.push({
                  id: makeNotificationId('slack', 2),
                  channel: 'slack',
                  eventType,
                  recipient: slackRecipient,
                  status: 'failed',
                  subject: getEventHeadline(eventType, order.orderReference),
                  providerId: null,
                  error: `Slack HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
                  createdAt: new Date().toISOString(),
                });
                return;
              }
              adminNotified = true;
              if (eventType === 'order_dispatched') dispatchNotified = true;
              recordsToAppend.push({
                id: makeNotificationId('slack', 2),
                channel: 'slack',
                eventType,
                recipient: slackRecipient,
                status: 'sent',
                subject: getEventHeadline(eventType, order.orderReference),
                providerId: 'slack-webhook',
                error: null,
                createdAt: new Date().toISOString(),
              });
            } catch (err) {
              recordsToAppend.push({
                id: makeNotificationId('slack', 2),
                channel: 'slack',
                eventType,
                recipient: slackRecipient,
                status: 'failed',
                subject: getEventHeadline(eventType, order.orderReference),
                providerId: null,
                error: err instanceof Error ? err.message : 'Slack request failed',
                createdAt: new Date().toISOString(),
              });
            }
          })()
        );
      }
    }
  }

  // 2. Resend Email Dispatch (Admin + Optional Customer)
  if (channels.includes('email')) {
    const resendKey = readEnv('RESEND_API_KEY', env);
    const adminRecipientLabel = status.email.adminRecipients.join(', ');
    const sendAdminEmail =
      eventType !== 'order_dispatched' &&
      (forceResend ||
        !hasNotificationAlreadyRecorded(existing, 'email', eventType, adminRecipientLabel));

    const sendCustomerEmail =
      includeCustomerEmail &&
      Boolean(order.customerEmail && order.customerEmail.includes('@')) &&
      (forceResend ||
        !hasNotificationAlreadyRecorded(
          existing,
          'email',
          eventType,
          order.customerEmail.trim().toLowerCase()
        ));

    const enqueueEmail = (
      recipientList: string[],
      recipientLabel: string,
      rendered: RenderedOrderEmail,
      kind: 'admin' | 'customer',
      idx: number
    ) => {
      if (!status.email.configured) {
        recordsToAppend.push({
          id: makeNotificationId('email', idx),
          channel: 'email',
          eventType,
          recipient: recipientLabel,
          status: 'skipped_unconfigured',
          subject: rendered.subject,
          providerId: null,
          error: 'RESEND_API_KEY is not configured',
          createdAt: nowIso,
        });
        return;
      }

      tasks.push(
        (async () => {
          const postEmail = async (fromAddress: string) => {
            const res = await fetchImpl('https://api.resend.com/emails', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${resendKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                from: fromAddress,
                to: recipientList,
                subject: rendered.subject,
                html: rendered.html,
                text: rendered.text,
              }),
            });
            const bodyText = await res.text().catch(() => '');
            let parsedId: string | null = null;
            let parsedErr: string | null = null;
            try {
              const json = bodyText ? (JSON.parse(bodyText) as { id?: string; message?: string }) : {};
              parsedId = typeof json.id === 'string' ? json.id : null;
              parsedErr = typeof json.message === 'string' ? json.message : null;
            } catch {
              // ignore non-JSON
            }
            return { ok: res.ok, status: res.status, parsedId, parsedErr };
          };

          try {
            let attempt = await postEmail(status.email.fromEmail);

            if (
              !attempt.ok &&
              attempt.parsedErr &&
              /domain is not verified/i.test(attempt.parsedErr) &&
              !status.email.fromEmail.toLowerCase().includes('@resend.dev')
            ) {
              attempt = await postEmail('Stillage Storage Solutions <onboarding@resend.dev>');
            }

            if (!attempt.ok) {
              recordsToAppend.push({
                id: makeNotificationId('email', idx),
                channel: 'email',
                eventType,
                recipient: recipientLabel,
                status: 'failed',
                subject: rendered.subject,
                providerId: null,
                error: attempt.parsedErr || `Resend HTTP ${attempt.status}`,
                createdAt: new Date().toISOString(),
              });
              return;
            }

            if (kind === 'admin') {
              adminNotified = true;
            } else {
              if (eventType === 'order_dispatched') {
                dispatchNotified = true;
              } else {
                customerNotified = true;
              }
            }

            recordsToAppend.push({
              id: makeNotificationId('email', idx),
              channel: 'email',
              eventType,
              recipient: recipientLabel,
              status: 'sent',
              subject: rendered.subject,
              providerId: attempt.parsedId,
              error: null,
              createdAt: new Date().toISOString(),
            });
          } catch (err) {
            recordsToAppend.push({
              id: makeNotificationId('email', idx),
              channel: 'email',
              eventType,
              recipient: recipientLabel,
              status: 'failed',
              subject: rendered.subject,
              providerId: null,
              error: err instanceof Error ? err.message : 'Email dispatch failed',
              createdAt: new Date().toISOString(),
            });
          }
        })()
      );
    };

    if (sendAdminEmail && status.email.adminRecipients.length > 0) {
      enqueueEmail(
        status.email.adminRecipients,
        adminRecipientLabel,
        adminEmail,
        'admin',
        10
      );
    }

    if (sendCustomerEmail) {
      const normalizedCustomer = order.customerEmail.trim().toLowerCase();
      enqueueEmail(
        [normalizedCustomer],
        normalizedCustomer,
        customerEmail,
        'customer',
        11
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return {
    recordsToAppend,
    adminNotified,
    customerNotified,
    dispatchNotified,
    preview: {
      slackPayload,
      adminEmail,
      customerEmail,
    },
  };
}
