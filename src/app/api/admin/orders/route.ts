import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  deriveDefaultFulfilmentStatus,
  isOrderNeedsAction,
  normalizeFulfilmentStatus,
  serializeFulfilmentManifestCsv,
} from '@/lib/orderFulfilment';
import { serializeAdminOrder } from '@/lib/orderLifecycleSync';
import { getNotificationChannelStatus } from '@/lib/orderNotifications';
import { computeAdminOrderQueueSummary, listAllOrders } from '@/lib/repository';
import type { OrderRecord } from '../../../../../db/schema';

export const dynamic = 'force-dynamic';

function matchesOrderFilters(
  order: OrderRecord,
  params: {
    stage: string;
    mode: string;
    tailLift: string;
    q: string;
  }
): boolean {
  const stageFilter = params.stage.trim().toLowerCase();
  const effectiveStage =
    normalizeFulfilmentStatus(order.fulfilmentStatus) ??
    deriveDefaultFulfilmentStatus(order.paymentMode, order.status);

  if (stageFilter && stageFilter !== 'all') {
    if (stageFilter === 'needs_action') {
      if (!isOrderNeedsAction(order)) return false;
    } else if (stageFilter === 'workshop') {
      if (effectiveStage !== 'queued_workshop' && effectiveStage !== 'in_fabrication') {
        return false;
      }
    } else if (effectiveStage !== stageFilter) {
      return false;
    }
  }

  const modeFilter = params.mode.trim().toLowerCase();
  if (modeFilter && modeFilter !== 'all') {
    if (order.paymentMode.trim().toLowerCase() !== modeFilter) {
      return false;
    }
  }

  if (params.tailLift.trim().toLowerCase() === 'true' && !order.requiresTailLift) {
    return false;
  }

  const query = params.q.trim().toLowerCase();
  if (query) {
    const items = Array.isArray(order.itemsJson) ? order.itemsJson : [];
    const haystacks = [
      order.orderReference,
      order.companyName ?? '',
      order.customerEmail,
      order.postcode,
      order.purchaseOrderNumber ?? '',
      order.consignmentNumber ?? '',
      order.carrierName ?? '',
      order.contactName ?? '',
      order.invoiceNumber ?? '',
      ...items.flatMap((i) => [i.sku, i.title, i.finishName, i.mobilityName]),
    ];
    if (!haystacks.some((val) => val.toLowerCase().includes(query))) {
      return false;
    }
  }

  return true;
}

export async function GET(request: Request) {
  const session = await auth();

  if (!session?.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const stage = searchParams.get('stage') || 'all';
  const mode = searchParams.get('mode') || 'all';
  const tailLift = searchParams.get('tailLift') || 'all';
  const q = searchParams.get('q') || '';
  const format = searchParams.get('format')?.trim().toLowerCase() === 'csv' ? 'csv' : 'json';

  const allOrders = await listAllOrders();
  const counts = computeAdminOrderQueueSummary(allOrders);
  const filteredOrders = allOrders.filter((order) =>
    matchesOrderFilters(order, { stage, mode, tailLift, q })
  );

  if (format === 'csv') {
    const csv = serializeFulfilmentManifestCsv(filteredOrders);
    const today = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="stillage-fulfilment-manifest-${today}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  return NextResponse.json(
    {
      orders: filteredOrders.map(serializeAdminOrder),
      counts,
      channels: getNotificationChannelStatus(),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
