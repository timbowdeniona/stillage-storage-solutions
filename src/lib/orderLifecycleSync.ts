import {
  deduplicateFulfilmentEvents,
  deduplicateNotificationRecords,
  extractStripeSessionDeliveryDetails,
  normalizeFulfilmentStatus,
} from './orderFulfilment';
import { dispatchOrderNotifications } from './orderNotifications';
import {
  appendOrderNotifications,
  updateOrderStatusByStripeInvoice,
  updateOrderStatusByStripeSession,
} from './repository';
import type { OrderRecord } from '../../db/schema';
import type { SerializedAdminOrder } from '@/components/AdminOrdersDashboard';

function toIsoString(
  value: Date | string | null | undefined,
  fallbackNow = false
): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? fallbackNow
        ? new Date().toISOString()
        : null
      : value.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return fallbackNow ? new Date().toISOString() : null;
}

export function serializeAdminOrder(order: OrderRecord): SerializedAdminOrder {
  return {
    id: order.id,
    orderReference: order.orderReference,
    userId: order.userId ?? null,
    customerEmail: order.customerEmail,
    companyName: order.companyName ?? null,
    purchaseOrderNumber: order.purchaseOrderNumber ?? null,
    paymentMode: order.paymentMode,
    status: order.status,
    stripeSessionId: order.stripeSessionId ?? null,
    stripeInvoiceId: order.stripeInvoiceId ?? null,
    invoiceNumber: order.invoiceNumber ?? null,
    hostedInvoiceUrl: order.hostedInvoiceUrl ?? null,
    invoicePdfUrl: order.invoicePdfUrl ?? null,
    itemsJson: Array.isArray(order.itemsJson) ? order.itemsJson : [],
    totalUnits: order.totalUnits,
    subtotalExVatPence: order.subtotalExVatPence,
    deliveryExVatPence: order.deliveryExVatPence,
    vatPence: order.vatPence,
    totalIncVatPence: order.totalIncVatPence,
    postcode: order.postcode,
    deliveryZone: order.deliveryZone ?? null,
    requiresTailLift: Boolean(order.requiresTailLift),
    contactName: order.contactName ?? null,
    contactPhone: order.contactPhone ?? null,
    shippingAddressJson: order.shippingAddressJson ?? null,
    deliveryNotes: order.deliveryNotes ?? null,
    palletCount: order.palletCount ?? 1,
    fulfilmentStatus: order.fulfilmentStatus ?? 'awaiting_payment',
    carrierName: order.carrierName ?? null,
    consignmentNumber: order.consignmentNumber ?? null,
    trackingUrl: order.trackingUrl ?? null,
    estimatedDeliveryDate: order.estimatedDeliveryDate ?? null,
    dispatchedAt: toIsoString(order.dispatchedAt, false),
    deliveredAt: toIsoString(order.deliveredAt, false),
    internalNotes: order.internalNotes ?? null,
    adminAcknowledgedAt: toIsoString(order.adminAcknowledgedAt, false),
    adminNotifiedAt: toIsoString(order.adminNotifiedAt, false),
    customerConfirmedAt: toIsoString(order.customerConfirmedAt, false),
    dispatchNotifiedAt: toIsoString(order.dispatchNotifiedAt, false),
    fulfilmentEventsJson: deduplicateFulfilmentEvents(order.fulfilmentEventsJson),
    notificationsJson: deduplicateNotificationRecords(order.notificationsJson),
    createdAt: toIsoString(order.createdAt, true) as string,
    updatedAt: toIsoString(order.updatedAt, true) as string,
  };
}

export function resolveRequestOrigin(request?: Request): string {
  if (request) {
    try {
      const reqUrl = new URL(request.url);
      const forwardedHost = request.headers.get('x-forwarded-host');
      const forwardedProto = request.headers.get('x-forwarded-proto') || 'https';
      if (forwardedHost) {
        return `${forwardedProto}://${forwardedHost}`;
      }
      if (reqUrl.origin) {
        return reqUrl.origin;
      }
    } catch {
      // fall through
    }
  }
  return (process.env.NEXT_PUBLIC_SITE_URL || 'https://stillagestoragesolutions.co.uk').replace(
    /\/+$/,
    ''
  );
}

export async function syncPaidCheckoutSession(
  session: Record<string, any>,
  siteOrigin?: string
): Promise<OrderRecord | null> {
  const sessionId = typeof session?.id === 'string' ? session.id.trim() : '';
  if (!sessionId) return null;

  const details = extractStripeSessionDeliveryDetails(session);
  const updated = await updateOrderStatusByStripeSession(sessionId, 'paid', {
    customerEmail: details.customerEmail,
    contactName: details.contactName,
    contactPhone: details.contactPhone,
    purchaseOrderNumber: details.purchaseOrderNumber,
    shippingAddressJson: details.shippingAddress,
    fulfilmentStatus: 'queued_workshop',
    appendEvent: {
      actorEmail: details.customerEmail || 'stripe-checkout',
      action: 'Stripe card payment confirmed — queued for Wrexham workshop',
      toStatus: 'queued_workshop',
      note: details.purchaseOrderNumber
        ? `PO: ${details.purchaseOrderNumber}`
        : undefined,
    },
  });

  if (!updated) {
    return null;
  }

  try {
    const result = await dispatchOrderNotifications({
      order: updated,
      eventType: 'order_paid',
      siteOrigin,
      includeCustomerEmail: true,
    });
    if (result.recordsToAppend.length > 0) {
      const now = new Date();
      return (
        (await appendOrderNotifications(updated.orderReference, result.recordsToAppend, {
          ...(result.adminNotified ? { adminNotifiedAt: now } : {}),
          ...(result.customerNotified ? { customerConfirmedAt: now } : {}),
        })) ?? updated
      );
    }
  } catch (err) {
    console.error('[orderLifecycleSync] Failed to dispatch paid card notifications:', err);
  }

  return updated;
}

export async function syncPaidStripeInvoice(
  invoice: Record<string, any>,
  siteOrigin?: string
): Promise<OrderRecord | null> {
  const invoiceId = typeof invoice?.id === 'string' ? invoice.id.trim() : '';
  if (!invoiceId) return null;

  const updated = await updateOrderStatusByStripeInvoice(invoiceId, 'paid', {
    fulfilmentStatus: 'queued_workshop',
    appendEvent: {
      actorEmail: 'stripe-invoice',
      action: '30-Day B2B Proforma Invoice paid via Stripe — queued for workshop',
      toStatus: 'queued_workshop',
      note: typeof invoice.number === 'string' ? `Invoice #${invoice.number}` : undefined,
    },
  });

  if (!updated) {
    return null;
  }

  const normalizedStage = normalizeFulfilmentStatus(updated.fulfilmentStatus);
  const shouldNotify =
    normalizedStage === 'queued_workshop' ||
    normalizedStage === 'in_fabrication' ||
    normalizedStage === 'ready_for_dispatch' ||
    normalizedStage === 'dispatched';

  if (shouldNotify) {
    try {
      const result = await dispatchOrderNotifications({
        order: updated,
        eventType: 'proforma_paid',
        siteOrigin,
        includeCustomerEmail: true,
      });
      if (result.recordsToAppend.length > 0) {
        const now = new Date();
        return (
          (await appendOrderNotifications(updated.orderReference, result.recordsToAppend, {
            ...(result.adminNotified ? { adminNotifiedAt: now } : {}),
          })) ?? updated
        );
      }
    } catch (err) {
      console.error('[orderLifecycleSync] Failed to dispatch proforma paid notifications:', err);
    }
  }

  return updated;
}
