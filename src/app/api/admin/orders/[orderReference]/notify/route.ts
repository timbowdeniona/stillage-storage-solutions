import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import type {
  NotificationChannel,
  NotificationEventType,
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
} from '@/lib/orderNotifications';
import { appendOrderNotifications, getOrderByReference } from '@/lib/repository';

export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ orderReference: string }>;
}

const VALID_EVENTS = new Set<NotificationEventType>([
  'order_paid',
  'proforma_raised',
  'proforma_paid',
  'order_dispatched',
]);

interface NotifyBody {
  eventType?: NotificationEventType;
  channels?: NotificationChannel[];
  includeCustomerEmail?: boolean;
  mode?: 'preview' | 'send';
}

export async function POST(request: Request, context: RouteContext) {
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

  let body: NotifyBody = {};
  try {
    body = (await request.json()) as NotifyBody;
  } catch {
    body = {};
  }

  const defaultEvent: NotificationEventType =
    order.fulfilmentStatus === 'dispatched' || order.fulfilmentStatus === 'delivered'
      ? 'order_dispatched'
      : order.paymentMode === 'b2b_proforma' && order.status === 'invoiced'
        ? 'proforma_raised'
        : 'order_paid';

  const eventType =
    body.eventType && VALID_EVENTS.has(body.eventType) ? body.eventType : defaultEvent;
  const origin = resolveRequestOrigin(request);

  if (body.mode === 'preview') {
    return NextResponse.json(
      {
        eventType,
        preview: {
          slackPayload: buildSlackOrderPayload(order, eventType, origin),
          adminEmail: buildAdminOrderEmail(order, eventType, origin),
          customerEmail: buildCustomerOrderEmail(order, eventType, origin),
        },
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const channels: NotificationChannel[] =
    Array.isArray(body.channels) && body.channels.length > 0
      ? body.channels.filter((c): c is NotificationChannel => c === 'slack' || c === 'email')
      : ['slack', 'email'];

  const result = await dispatchOrderNotifications({
    order,
    eventType,
    siteOrigin: origin,
    channels,
    includeCustomerEmail: Boolean(body.includeCustomerEmail),
    forceResend: true,
  });

  const now = new Date();
  const updatedOrder =
    (await appendOrderNotifications(decodedRef, result.recordsToAppend, {
      ...(result.adminNotified ? { adminNotifiedAt: now } : {}),
      ...(result.customerNotified ? { customerConfirmedAt: now } : {}),
      ...(result.dispatchNotified ? { dispatchNotifiedAt: now } : {}),
    })) ?? order;

  return NextResponse.json(
    {
      order: serializeAdminOrder(updatedOrder),
      results: result.recordsToAppend,
      preview: result.preview,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
