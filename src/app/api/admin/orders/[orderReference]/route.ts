import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  normalizeFulfilmentStatus,
  type OrderNotificationRecord,
  type OrderShippingAddress,
} from '@/lib/orderFulfilment';
import {
  resolveRequestOrigin,
  serializeAdminOrder,
} from '@/lib/orderLifecycleSync';
import {
  buildAdminOrderEmail,
  buildCustomerOrderEmail,
  buildSlackOrderPayload,
  dispatchOrderNotifications,
  getNotificationChannelStatus,
} from '@/lib/orderNotifications';
import {
  appendOrderNotifications,
  getOrderByReference,
  updateOrderFulfilment,
} from '@/lib/repository';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ orderReference: string }>;
}

interface PatchOrderFulfilmentBody {
  fulfilmentStatus?: string;
  markPaid?: boolean;
  acknowledge?: boolean;
  carrierName?: string | null;
  consignmentNumber?: string | null;
  trackingUrl?: string | null;
  estimatedDeliveryDate?: string | null;
  internalNotes?: string | null;
  deliveryNotes?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  shippingAddressJson?: OrderShippingAddress | null;
  note?: string | null;
  notifySlackOnDispatch?: boolean;
  notifyCustomerOnDispatch?: boolean;
}

export async function GET(request: Request, context: RouteContext) {
  const session = await auth();

  if (!session?.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 });
  }

  const { orderReference } = await context.params;
  const decodedRef = decodeURIComponent(orderReference).trim();
  const order = await getOrderByReference(decodedRef);

  if (!order) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  const origin = resolveRequestOrigin(request);
  const eventType =
    order.fulfilmentStatus === 'dispatched' || order.fulfilmentStatus === 'delivered'
      ? 'order_dispatched'
      : order.paymentMode === 'b2b_proforma' && order.status === 'invoiced'
        ? 'proforma_raised'
        : 'order_paid';

  return NextResponse.json(
    {
      order: serializeAdminOrder(order),
      channels: getNotificationChannelStatus(),
      preview: {
        slackPayload: buildSlackOrderPayload(order, eventType, origin),
        adminEmail: buildAdminOrderEmail(order, eventType, origin),
        customerEmail: buildCustomerOrderEmail(order, eventType, origin),
      },
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function PATCH(request: Request, context: RouteContext) {
  const session = await auth();

  if (!session?.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 });
  }

  const { orderReference } = await context.params;
  const decodedRef = decodeURIComponent(orderReference).trim();

  let body: PatchOrderFulfilmentBody;
  try {
    body = (await request.json()) as PatchOrderFulfilmentBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
  }

  const existing = await getOrderByReference(decodedRef);
  if (!existing) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  let nextStage = undefined;
  if (body.fulfilmentStatus !== undefined) {
    const parsedStage = normalizeFulfilmentStatus(body.fulfilmentStatus);
    if (!parsedStage) {
      return NextResponse.json(
        { error: `Invalid fulfilmentStatus: ${body.fulfilmentStatus}` },
        { status: 400 }
      );
    }
    nextStage = parsedStage;
  }

  let updated = await updateOrderFulfilment(decodedRef, {
    actorEmail: session.user.email || 'admin',
    fulfilmentStatus: nextStage,
    markPaid: Boolean(body.markPaid),
    acknowledge: Boolean(body.acknowledge),
    carrierName: body.carrierName,
    consignmentNumber: body.consignmentNumber,
    trackingUrl: body.trackingUrl,
    estimatedDeliveryDate: body.estimatedDeliveryDate,
    internalNotes: body.internalNotes,
    deliveryNotes: body.deliveryNotes,
    contactName: body.contactName,
    contactPhone: body.contactPhone,
    shippingAddressJson: body.shippingAddressJson,
    note: body.note,
  });

  if (!updated) {
    return NextResponse.json({ error: 'Failed to update order' }, { status: 500 });
  }

  const origin = resolveRequestOrigin(request);
  const notificationResults: OrderNotificationRecord[] = [];

  if (body.markPaid) {
    const paidNotif = await dispatchOrderNotifications({
      order: updated,
      eventType: 'proforma_paid',
      siteOrigin: origin,
      includeCustomerEmail: true,
    });
    if (paidNotif.recordsToAppend.length > 0) {
      const now = new Date();
      updated =
        (await appendOrderNotifications(decodedRef, paidNotif.recordsToAppend, {
          ...(paidNotif.adminNotified ? { adminNotifiedAt: now } : {}),
        })) ?? updated;
      notificationResults.push(...paidNotif.recordsToAppend);
    }
  }

  const enteredDispatched =
    nextStage === 'dispatched' && existing.fulfilmentStatus !== 'dispatched';
  const wantsDispatchSlack =
    body.notifySlackOnDispatch ?? (enteredDispatched ? true : false);
  const wantsDispatchEmail =
    body.notifyCustomerOnDispatch ?? (enteredDispatched ? true : false);

  if (wantsDispatchSlack || wantsDispatchEmail) {
    const channels: Array<'slack' | 'email'> = [];
    if (wantsDispatchSlack) channels.push('slack');
    if (wantsDispatchEmail) channels.push('email');

    const dispatchNotif = await dispatchOrderNotifications({
      order: updated,
      eventType: 'order_dispatched',
      siteOrigin: origin,
      channels,
      includeCustomerEmail: wantsDispatchEmail,
    });
    if (dispatchNotif.recordsToAppend.length > 0) {
      const now = new Date();
      updated =
        (await appendOrderNotifications(decodedRef, dispatchNotif.recordsToAppend, {
          ...(dispatchNotif.dispatchNotified ? { dispatchNotifiedAt: now } : {}),
        })) ?? updated;
      notificationResults.push(...dispatchNotif.recordsToAppend);
    }
  }

  return NextResponse.json(
    {
      order: serializeAdminOrder(updated),
      notificationResults,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
