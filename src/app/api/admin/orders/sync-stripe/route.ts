import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { deriveDefaultFulfilmentStatus, estimatePalletCount } from '@/lib/orderFulfilment';
import { createOrder, listAllOrders } from '@/lib/repository';
import { fetchStripeAnalyticsData } from '@/lib/stripeAnalytics';
import type { OrderItemRecord } from '../../../../../../db/schema';

export const dynamic = 'force-dynamic';

export async function POST() {
  const session = await auth();

  if (!session?.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 });
  }

  const [stripeData, existingOrders] = await Promise.all([
    fetchStripeAnalyticsData('90d'),
    listAllOrders(),
  ]);

  if (stripeData.status === 'unconfigured' || stripeData.status === 'error') {
    return NextResponse.json(
      {
        importedCount: 0,
        skippedCount: 0,
        stripeStatus: stripeData.status,
        message:
          stripeData.errorMessage ||
          'Stripe secret key is not configured — showing local/seeded orders.',
      },
      { status: 200 }
    );
  }

  const existingByRef = new Set(existingOrders.map((o) => o.orderReference));
  const existingBySession = new Set(
    existingOrders.map((o) => o.stripeSessionId).filter((v): v is string => Boolean(v))
  );
  const existingByInvoice = new Set(
    existingOrders.map((o) => o.stripeInvoiceId).filter((v): v is string => Boolean(v))
  );

  let importedCount = 0;
  let skippedCount = 0;
  const sevenDaysMs = 7 * 86_400_000;
  const nowMs = Date.now();

  for (const sOrder of stripeData.orders) {
    const alreadyExists =
      existingByRef.has(sOrder.orderReference) ||
      (sOrder.stripeSessionId && existingBySession.has(sOrder.stripeSessionId)) ||
      (sOrder.stripeInvoiceId && existingByInvoice.has(sOrder.stripeInvoiceId));

    if (alreadyExists) {
      skippedCount += 1;
      continue;
    }

    const itemsJson: OrderItemRecord[] = sOrder.itemsJson.map((item) => {
      const qty = Math.max(1, item.quantity || 1);
      const unitPence = Math.round((item.lineSubtotalExVatPence || 0) / qty);
      return {
        sku: item.sku,
        title: item.title,
        slug: item.sku.toLowerCase(),
        quantity: qty,
        basePriceExVatPence: unitPence,
        finishOption: 'standard-blue',
        finishName: item.finishName || 'RAL 5010 Blue',
        mobilityOption: 'standard-feet',
        mobilityName: item.mobilityName || 'Standard Stacking Feet',
        discountedUnitExVatPence: unitPence,
        lineSubtotalExVatPence: item.lineSubtotalExVatPence || 0,
      };
    });

    const createdAt = new Date(sOrder.createdAt);
    const isOlderThan7Days =
      !Number.isNaN(createdAt.getTime()) && nowMs - createdAt.getTime() > sevenDaysMs;

    await createOrder({
      orderReference: sOrder.orderReference,
      customerEmail: sOrder.customerEmail,
      companyName: sOrder.companyName,
      purchaseOrderNumber: sOrder.purchaseOrderNumber,
      paymentMode: sOrder.paymentMode,
      status: sOrder.status,
      fulfilmentStatus: deriveDefaultFulfilmentStatus(sOrder.paymentMode, sOrder.status),
      stripeSessionId: sOrder.stripeSessionId ?? null,
      stripeInvoiceId: sOrder.stripeInvoiceId ?? null,
      hostedInvoiceUrl: sOrder.hostedInvoiceUrl ?? null,
      invoicePdfUrl: sOrder.invoicePdfUrl ?? null,
      itemsJson,
      totalUnits: sOrder.totalUnits,
      subtotalExVatPence: sOrder.subtotalExVatPence,
      deliveryExVatPence: sOrder.deliveryExVatPence,
      vatPence: sOrder.vatPence,
      totalIncVatPence: sOrder.totalIncVatPence,
      postcode: sOrder.postcode || 'UK',
      palletCount: estimatePalletCount(sOrder.totalUnits),
      adminAcknowledgedAt: isOlderThan7Days ? new Date() : null,
      createdAt: Number.isNaN(createdAt.getTime()) ? undefined : createdAt,
      fulfilmentEventsJson: [
        {
          id: `evt-sync-${Date.now()}-${importedCount}`,
          timestamp: new Date().toISOString(),
          actorEmail: session.user.email || 'admin-sync',
          action: 'Imported from Stripe API sync',
          toStatus: deriveDefaultFulfilmentStatus(sOrder.paymentMode, sOrder.status),
        },
      ],
    });

    importedCount += 1;
  }

  return NextResponse.json(
    {
      importedCount,
      skippedCount,
      stripeStatus: stripeData.status,
      message:
        importedCount > 0
          ? `Synced ${importedCount} Stripe order${importedCount === 1 ? '' : 's'} into the fulfilment queue.`
          : 'All recent Stripe orders are already in your fulfilment queue.',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
