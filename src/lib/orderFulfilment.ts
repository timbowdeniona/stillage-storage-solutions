import type { OrderItemRecord } from '../../db/schema';

export type FulfilmentStatus =
  | 'awaiting_payment'
  | 'queued_workshop'
  | 'in_fabrication'
  | 'ready_for_dispatch'
  | 'dispatched'
  | 'delivered'
  | 'on_hold'
  | 'cancelled';

export interface OrderShippingAddress {
  recipientName?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  county?: string | null;
  postalCode: string;
  country?: string | null;
}

export interface OrderFulfilmentEvent {
  id: string;
  timestamp: string;
  actorEmail: string;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  note?: string | null;
}

export type NotificationChannel = 'slack' | 'email';

export type NotificationEventType =
  | 'order_paid'
  | 'proforma_raised'
  | 'proforma_paid'
  | 'order_dispatched';

export interface OrderNotificationRecord {
  id: string;
  channel: NotificationChannel;
  eventType: NotificationEventType;
  recipient: string;
  status: 'sent' | 'skipped_unconfigured' | 'failed';
  subject?: string | null;
  providerId?: string | null;
  error?: string | null;
  createdAt: string;
}

export interface FulfilmentStageMeta {
  value: FulfilmentStatus;
  label: string;
  shortLabel: string;
  stepIndex: number;
  badgeTone: 'amber' | 'blue' | 'navy' | 'teal' | 'steel' | 'red';
  description: string;
}

export const FULFILMENT_STAGES: Record<FulfilmentStatus, FulfilmentStageMeta> = {
  awaiting_payment: {
    value: 'awaiting_payment',
    label: 'Awaiting Payment',
    shortLabel: 'Awaiting Payment',
    stepIndex: 0,
    badgeTone: 'amber',
    description: '30-day B2B proforma raised or card checkout pending settlement.',
  },
  queued_workshop: {
    value: 'queued_workshop',
    label: 'Queued for Workshop',
    shortLabel: 'Workshop Queue',
    stepIndex: 1,
    badgeTone: 'blue',
    description: 'Order confirmed and queued for Wrexham steel fabrication.',
  },
  in_fabrication: {
    value: 'in_fabrication',
    label: 'In Fabrication',
    shortLabel: 'In Fabrication',
    stepIndex: 2,
    badgeTone: 'navy',
    description: 'Currently being cut, welded, finished, and QA checked.',
  },
  ready_for_dispatch: {
    value: 'ready_for_dispatch',
    label: 'Ready for Dispatch',
    shortLabel: 'Ready Dispatch',
    stepIndex: 3,
    badgeTone: 'teal',
    description: 'Palletised and awaiting HGV pallet network collection.',
  },
  dispatched: {
    value: 'dispatched',
    label: 'Dispatched (HGV)',
    shortLabel: 'Dispatched',
    stepIndex: 4,
    badgeTone: 'teal',
    description: 'Collected by HGV haulier and in transit to site.',
  },
  delivered: {
    value: 'delivered',
    label: 'Delivered (POD)',
    shortLabel: 'Delivered',
    stepIndex: 5,
    badgeTone: 'teal',
    description: 'Signed proof of delivery confirmed at customer site.',
  },
  on_hold: {
    value: 'on_hold',
    label: 'On Hold',
    shortLabel: 'On Hold',
    stepIndex: 1,
    badgeTone: 'amber',
    description: 'Paused pending customer site details, PO, or access check.',
  },
  cancelled: {
    value: 'cancelled',
    label: 'Cancelled',
    shortLabel: 'Cancelled',
    stepIndex: 0,
    badgeTone: 'red',
    description: 'Order cancelled and removed from fabrication queue.',
  },
};

export const VALID_FULFILMENT_STATUSES = new Set<FulfilmentStatus>(
  Object.keys(FULFILMENT_STAGES) as FulfilmentStatus[]
);

export function normalizeFulfilmentStatus(value: unknown): FulfilmentStatus | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase() as FulfilmentStatus;
  return VALID_FULFILMENT_STATUSES.has(normalized) ? normalized : null;
}

export function deriveDefaultFulfilmentStatus(
  _paymentMode: string,
  paymentStatus: string
): FulfilmentStatus {
  const normalized = (paymentStatus || '').trim().toLowerCase();
  if (normalized === 'delivered' || normalized === 'completed') return 'delivered';
  if (normalized === 'dispatched') return 'dispatched';
  if (normalized === 'paid') return 'queued_workshop';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'cancelled';
  return 'awaiting_payment';
}

export function deriveLegacyOrderStatus(
  currentPaymentStatus: string,
  nextFulfilmentStatus: FulfilmentStatus
): string {
  const normalizedCurrent = (currentPaymentStatus || '').trim().toLowerCase();
  if (nextFulfilmentStatus === 'dispatched') return 'dispatched';
  if (nextFulfilmentStatus === 'delivered') return 'delivered';
  if (nextFulfilmentStatus === 'cancelled') return 'cancelled';
  if (
    normalizedCurrent === 'paid' ||
    normalizedCurrent === 'dispatched' ||
    normalizedCurrent === 'delivered' ||
    normalizedCurrent === 'completed'
  ) {
    return 'paid';
  }
  if (normalizedCurrent === 'invoiced') {
    return 'invoiced';
  }
  return normalizedCurrent || 'pending';
}

export function isOrderNeedsAction(order: {
  status?: string | null;
  fulfilmentStatus?: string | null;
  adminAcknowledgedAt?: Date | string | null;
}): boolean {
  if (order.adminAcknowledgedAt) return false;
  const status = (order.status || '').trim().toLowerCase();
  const fulfilment = (order.fulfilmentStatus || '').trim().toLowerCase();
  if (status === 'pending' || status === 'cancelled' || fulfilment === 'cancelled') {
    return false;
  }
  return true;
}

export function estimatePalletCount(totalUnits: number): number {
  const units = Number.isFinite(totalUnits) ? Math.max(1, Math.round(totalUnits)) : 1;
  return Math.max(1, Math.ceil(units / 4));
}

export function extractStripeSessionDeliveryDetails(
  session: Record<string, any>
): {
  customerEmail?: string;
  contactName?: string;
  contactPhone?: string;
  purchaseOrderNumber?: string;
  shippingAddress?: OrderShippingAddress;
} {
  const metadata = (session?.metadata && typeof session.metadata === 'object'
    ? session.metadata
    : {}) as Record<string, string | undefined>;

  const rawCustomerEmail =
    typeof session?.customer_details?.email === 'string' && session.customer_details.email.trim()
      ? session.customer_details.email
      : typeof session?.customer_email === 'string' && session.customer_email.trim()
        ? session.customer_email
        : undefined;
  const customerEmail = rawCustomerEmail ? rawCustomerEmail.trim().toLowerCase() : undefined;

  const shippingBlock =
    session?.shipping_details ||
    session?.collected_information?.shipping_details ||
    null;

  const rawAddress = shippingBlock?.address || session?.customer_details?.address || null;

  const contactName =
    (typeof shippingBlock?.name === 'string' && shippingBlock.name.trim()) ||
    (typeof session?.customer_details?.name === 'string' && session.customer_details.name.trim()) ||
    undefined;

  const contactPhone =
    (typeof session?.customer_details?.phone === 'string' &&
      session.customer_details.phone.trim()) ||
    (typeof metadata.contactPhone === 'string' && metadata.contactPhone.trim()) ||
    undefined;

  let customPo: string | undefined;
  if (Array.isArray(session?.custom_fields)) {
    const poField = session.custom_fields.find(
      (field: any) => field?.key === 'purchase_order_ref'
    );
    const val = poField?.text?.value;
    if (typeof val === 'string' && val.trim()) {
      customPo = val.trim();
    }
  }

  const purchaseOrderNumber =
    customPo ||
    (typeof metadata.purchaseOrderNumber === 'string' && metadata.purchaseOrderNumber.trim()
      ? metadata.purchaseOrderNumber.trim()
      : undefined);

  const postalCode =
    (typeof rawAddress?.postal_code === 'string' && rawAddress.postal_code.trim()) ||
    (typeof metadata.postcode === 'string' && metadata.postcode.trim()) ||
    '';

  let shippingAddress: OrderShippingAddress | undefined;
  if (rawAddress || postalCode) {
    shippingAddress = {
      recipientName: contactName ?? null,
      line1: typeof rawAddress?.line1 === 'string' && rawAddress.line1.trim() ? rawAddress.line1.trim() : null,
      line2: typeof rawAddress?.line2 === 'string' && rawAddress.line2.trim() ? rawAddress.line2.trim() : null,
      city: typeof rawAddress?.city === 'string' && rawAddress.city.trim() ? rawAddress.city.trim() : null,
      county: typeof rawAddress?.state === 'string' && rawAddress.state.trim() ? rawAddress.state.trim() : null,
      postalCode: postalCode.toUpperCase(),
      country:
        typeof rawAddress?.country === 'string' && rawAddress.country.trim()
          ? rawAddress.country.trim().toUpperCase()
          : 'GB',
    };
  }

  return {
    ...(customerEmail ? { customerEmail } : {}),
    ...(contactName ? { contactName } : {}),
    ...(contactPhone ? { contactPhone } : {}),
    ...(purchaseOrderNumber ? { purchaseOrderNumber } : {}),
    ...(shippingAddress ? { shippingAddress } : {}),
  };
}

export function formatOrderAddressLines(
  address: OrderShippingAddress | null | undefined,
  fallbackPostcode?: string | null
): string[] {
  const lines: string[] = [];
  if (address?.line1?.trim()) lines.push(address.line1.trim());
  if (address?.line2?.trim()) lines.push(address.line2.trim());
  if (address?.city?.trim()) lines.push(address.city.trim());
  if (address?.county?.trim()) lines.push(address.county.trim());
  const postcode = (address?.postalCode || fallbackPostcode || '').trim().toUpperCase();
  if (postcode) lines.push(postcode);
  return lines;
}

const SINGLETON_SYSTEM_ACTIONS = new Set([
  'Stripe card payment confirmed — queued for Wrexham workshop',
  '30-Day B2B Proforma Invoice paid via Stripe — queued for workshop',
  '30-Day B2B Proforma Invoice generated via Stripe',
  '30-Day B2B Proforma Invoice generated',
  'Stripe Embedded Checkout Session initialized',
  'Order acknowledged by Admin',
]);

export function deduplicateFulfilmentEvents(
  events: OrderFulfilmentEvent[] | null | undefined
): OrderFulfilmentEvent[] {
  if (!Array.isArray(events) || events.length === 0) return [];
  const seenSingleton = new Set<string>();
  const result: OrderFulfilmentEvent[] = [];

  for (const evt of events) {
    if (!evt || typeof evt.action !== 'string') continue;
    const actionKey = evt.action.trim();
    if (SINGLETON_SYSTEM_ACTIONS.has(actionKey)) {
      if (seenSingleton.has(actionKey)) continue;
      seenSingleton.add(actionKey);
    }
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.action === evt.action &&
      prev.actorEmail === evt.actorEmail &&
      (prev.toStatus ?? null) === (evt.toStatus ?? null) &&
      (prev.note ?? null) === (evt.note ?? null)
    ) {
      continue;
    }
    result.push(evt);
  }
  return result;
}

export function deduplicateNotificationRecords(
  records: OrderNotificationRecord[] | null | undefined
): OrderNotificationRecord[] {
  if (!Array.isArray(records) || records.length === 0) return [];
  const latestByKey = new Map<string, OrderNotificationRecord>();
  for (const rec of records) {
    if (!rec) continue;
    const key = `${rec.channel}::${rec.eventType}::${(rec.recipient || '').trim().toLowerCase()}`;
    latestByKey.set(key, rec);
  }
  return Array.from(latestByKey.values());
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function escapeCsvCell(rawValue: unknown): string {
  let text = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  if (CSV_FORMULA_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toIsoDateOnly(value: Date | string | null | undefined): string {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export function serializeFulfilmentManifestCsv(
  orders: Array<{
    orderReference?: string | null;
    createdAt?: Date | string | null;
    paymentMode?: string | null;
    status?: string | null;
    fulfilmentStatus?: string | null;
    companyName?: string | null;
    contactName?: string | null;
    contactPhone?: string | null;
    customerEmail?: string | null;
    shippingAddressJson?: OrderShippingAddress | null;
    postcode?: string | null;
    deliveryZone?: string | null;
    requiresTailLift?: boolean | null;
    palletCount?: number | null;
    totalUnits?: number | null;
    itemsJson?: OrderItemRecord[] | null;
    carrierName?: string | null;
    consignmentNumber?: string | null;
    estimatedDeliveryDate?: string | null;
    purchaseOrderNumber?: string | null;
    subtotalExVatPence?: number | null;
    deliveryExVatPence?: number | null;
    totalIncVatPence?: number | null;
  }>
): string {
  const headers = [
    'Order Reference',
    'Order Date',
    'Payment Mode',
    'Payment Status',
    'Fulfilment Stage',
    'Company',
    'Site Contact',
    'Site Phone',
    'Customer Email',
    'Address Line 1',
    'Address Line 2',
    'City',
    'Postcode',
    'Delivery Zone',
    'Tail-Lift Required',
    'Pallets',
    'Total Units',
    'Items Specification',
    'HGV Carrier',
    'Consignment Number',
    'Est Delivery Date',
    'PO Number',
    'Total Ex VAT (GBP)',
    'Total Inc VAT (GBP)',
  ];

  const rows: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const order of orders) {
    const items = Array.isArray(order.itemsJson) ? order.itemsJson : [];
    const itemsSpec = items
      .map(
        (item) =>
          `${item.quantity}x ${item.sku} (${item.finishName}, ${item.mobilityName})`
      )
      .join(' | ');

    const subtotalPence = Number(order.subtotalExVatPence ?? 0);
    const deliveryPence = Number(order.deliveryExVatPence ?? 0);
    const exVatPence = subtotalPence + deliveryPence;
    const incVatPence = Number(order.totalIncVatPence ?? exVatPence);

    const cells = [
      order.orderReference ?? '',
      toIsoDateOnly(order.createdAt),
      order.paymentMode ?? '',
      order.status ?? '',
      order.fulfilmentStatus ?? '',
      order.companyName ?? '',
      order.contactName ?? order.shippingAddressJson?.recipientName ?? '',
      order.contactPhone ?? '',
      order.customerEmail ?? '',
      order.shippingAddressJson?.line1 ?? '',
      order.shippingAddressJson?.line2 ?? '',
      order.shippingAddressJson?.city ?? '',
      order.shippingAddressJson?.postalCode || order.postcode || '',
      order.deliveryZone ?? '',
      order.requiresTailLift ? 'YES - TAIL-LIFT + PUMP TRUCK' : 'NO - FORKLIFT ON-SITE',
      order.palletCount ?? estimatePalletCount(Number(order.totalUnits ?? 1)),
      order.totalUnits ?? 0,
      itemsSpec,
      order.carrierName ?? '',
      order.consignmentNumber ?? '',
      order.estimatedDeliveryDate ?? '',
      order.purchaseOrderNumber ?? '',
      (exVatPence / 100).toFixed(2),
      (incVatPence / 100).toFixed(2),
    ];

    rows.push(cells.map(escapeCsvCell).join(','));
  }

  return rows.join('\r\n');
}
