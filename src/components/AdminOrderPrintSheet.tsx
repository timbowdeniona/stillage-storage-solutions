'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, FileText, Printer, Truck, Wrench } from 'lucide-react';
import type { SerializedAdminOrder } from '@/components/AdminOrdersDashboard';
import { formatOrderAddressLines } from '@/lib/orderFulfilment';

interface AdminOrderPrintSheetProps {
  order: SerializedAdminOrder;
  initialDoc: 'jobsheet' | 'delivery';
}

const UK_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: 'Europe/London',
});

function formatUkDate(iso: string | null | undefined): string {
  if (!iso) return 'TBC';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return UK_DATE_FORMATTER.format(d);
}

export function AdminOrderPrintSheet({
  order,
  initialDoc,
}: AdminOrderPrintSheetProps) {
  const [docType, setDocType] = useState<'jobsheet' | 'delivery'>(initialDoc);
  const addressLines = formatOrderAddressLines(
    order.shippingAddressJson,
    order.postcode
  );

  return (
    <div className="bg-steel-100 min-h-screen py-6 px-4 print:bg-white print:p-0">
      {/* Screen-Only Controls */}
      <div className="max-w-4xl mx-auto mb-5 bg-surface-white border border-steel-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/admin/orders?ref=${encodeURIComponent(order.orderReference)}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-steel-200 hover:border-stillage-blue text-xs font-display font-bold uppercase text-brand-navy"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to Fulfilment Hub</span>
          </Link>

          <div
            role="group"
            aria-label="Select printable document"
            className="inline-flex rounded border border-steel-200 p-0.5 bg-steel-50"
          >
            <button
              type="button"
              aria-pressed={docType === 'jobsheet'}
              onClick={() => setDocType('jobsheet')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-display font-bold uppercase ${
                docType === 'jobsheet'
                  ? 'bg-brand-navy text-surface-white'
                  : 'text-brand-navy hover:bg-steel-200'
              }`}
            >
              <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Workshop Job Sheet</span>
            </button>
            <button
              type="button"
              aria-pressed={docType === 'delivery'}
              onClick={() => setDocType('delivery')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-display font-bold uppercase ${
                docType === 'delivery'
                  ? 'bg-brand-navy text-surface-white'
                  : 'text-brand-navy hover:bg-steel-200'
              }`}
            >
              <Truck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>HGV Delivery Note</span>
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded bg-stillage-blue hover:bg-stillage-blueDark text-surface-white font-display font-bold text-xs uppercase tracking-wider"
        >
          <Printer className="w-4 h-4" aria-hidden="true" />
          <span>Print A4 Sheet</span>
        </button>
      </div>

      {/* Printable A4 Sheet */}
      <article className="max-w-4xl mx-auto bg-white border-2 border-brand-navy p-8 space-y-6 text-steel-900 print:border-0 print:p-0 print:max-w-none">
        {/* Document Header */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-brand-navy pb-4">
          <div>
            <div className="font-mono text-xs font-bold uppercase tracking-widest text-stillage-blue">
              Stillage Storage Solutions UK Ltd · Wrexham Fabrication Works
            </div>
            <h1 className="font-display font-bold text-3xl uppercase text-brand-navy mt-1">
              {docType === 'jobsheet'
                ? 'Workshop Fabrication Job Sheet'
                : 'HGV Pallet Delivery Note & POD'}
            </h1>
            <p className="font-mono text-xs text-steel-600 mt-1">
              Wrexham Industrial Estate, LL13 9UG · Tel: 01978 800 500 · VAT Reg: GB 419 8820 14
            </p>
          </div>

          <div className="text-right font-mono text-xs space-y-1 border border-brand-navy px-4 py-2.5 bg-steel-50">
            <div className="text-[10px] uppercase text-steel-600">Order Reference</div>
            <div className="text-base font-bold text-brand-navy">{order.orderReference}</div>
            <div>Order Date: {formatUkDate(order.createdAt)}</div>
            {order.purchaseOrderNumber && (
              <div>
                Customer PO: <strong>{order.purchaseOrderNumber}</strong>
              </div>
            )}
          </div>
        </header>

        {/* Customer / Freight / Offloading Metadata Grid */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4 font-mono text-xs">
          <div className="border border-steel-200 p-3.5 space-y-1">
            <div className="text-[10px] font-bold uppercase text-steel-600">
              {docType === 'jobsheet' ? 'Trade Account' : 'Deliver To'}
            </div>
            <div className="font-bold text-sm text-brand-navy">
              {order.companyName || order.customerEmail}
            </div>
            {addressLines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
            {order.deliveryZone && (
              <div className="text-steel-600 pt-1">{order.deliveryZone}</div>
            )}
          </div>

          <div className="border border-steel-200 p-3.5 space-y-1">
            <div className="text-[10px] font-bold uppercase text-steel-600">
              Site / Goods-In Contact
            </div>
            <div className="font-bold text-brand-navy">
              {order.contactName || 'Goods-In Reception'}
            </div>
            <div>Phone: {order.contactPhone || 'On File / Call Desk'}</div>
            <div className="truncate">Email: {order.customerEmail}</div>
            {order.deliveryNotes && (
              <div className="pt-1 text-[11px] text-steel-800">
                <strong>Access Note:</strong> {order.deliveryNotes}
              </div>
            )}
          </div>

          <div
            className={`border-2 p-3.5 space-y-1 ${
              order.requiresTailLift
                ? 'border-accent-amber bg-amber-50'
                : 'border-brand-navy bg-steel-50'
            }`}
          >
            <div className="text-[10px] font-bold uppercase text-steel-600">
              HGV Freight &amp; Offloading
            </div>
            <div className="font-bold text-sm text-brand-navy">
              {order.requiresTailLift
                ? 'TAIL-LIFT + PUMP TRUCK'
                : 'FORKLIFT ON-SITE'}
            </div>
            <div>
              Pallets: <strong>{order.palletCount}</strong> · Total Units:{' '}
              <strong>{order.totalUnits}</strong>
            </div>
            <div>Carrier: {order.carrierName || 'TBC'}</div>
            <div>Consignment: {order.consignmentNumber || 'TBC'}</div>
            {order.estimatedDeliveryDate && (
              <div>Est. Delivery: {formatUkDate(order.estimatedDeliveryDate)}</div>
            )}
          </div>
        </section>

        {/* Build / Packing Table */}
        <section className="space-y-2">
          <h2 className="font-display font-bold text-base uppercase text-brand-navy flex items-center gap-2">
            <FileText className="w-4 h-4 text-stillage-blue" aria-hidden="true" />
            <span>
              {docType === 'jobsheet'
                ? 'Configured Steel Fabrication Schedule'
                : 'Palletised Goods Schedule'}
            </span>
          </h2>

          <table className="w-full border-collapse border border-brand-navy text-xs font-mono">
            <thead>
              <tr className="bg-brand-navy text-surface-white uppercase text-[11px]">
                <th className="p-2.5 text-left border border-brand-navy">SKU</th>
                <th className="p-2.5 text-left border border-brand-navy">Stillage Model</th>
                <th className="p-2.5 text-left border border-brand-navy">Finish Spec</th>
                <th className="p-2.5 text-left border border-brand-navy">Base / Mobility</th>
                <th className="p-2.5 text-right border border-brand-navy">Qty</th>
                <th className="p-2.5 text-center border border-brand-navy">Checked</th>
              </tr>
            </thead>
            <tbody>
              {(order.itemsJson || []).map((item, idx) => (
                <tr key={`${item.sku}-${idx}`} className="border-b border-steel-200">
                  <td className="p-3 font-bold text-brand-navy border border-steel-200">
                    {item.sku}
                  </td>
                  <td className="p-3 font-sans font-bold text-brand-navy border border-steel-200">
                    {item.title}
                  </td>
                  <td className="p-3 border border-steel-200">{item.finishName}</td>
                  <td className="p-3 border border-steel-200">{item.mobilityName}</td>
                  <td className="p-3 text-right font-bold text-base text-brand-navy border border-steel-200">
                    {item.quantity}
                  </td>
                  <td className="p-3 text-center border border-steel-200">[ &nbsp; ]</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {docType === 'jobsheet' ? (
          <section className="space-y-4">
            {order.internalNotes && (
              <div className="border border-brand-navy bg-steel-50 p-3.5 font-mono text-xs">
                <strong className="uppercase text-brand-navy">Workshop / QA Notes: </strong>
                <span>{order.internalNotes}</span>
              </div>
            )}

            <div className="space-y-2">
              <h3 className="font-display font-bold text-sm uppercase text-brand-navy">
                Shop-Floor Sign-Off Checklist (BS EN ISO Compliant)
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 font-mono text-xs">
                {[
                  '1. Steel Cut & Jig Tack',
                  '2. Full Structural Weld',
                  '3. Finish / Galv / RAL Coat',
                  '4. Castors / Feet / Pockets',
                  '5. SWL Data Plate & Final QA',
                  '6. Palletised & Strapped',
                ].map((step) => (
                  <div
                    key={step}
                    className="border border-steel-300 p-3 space-y-4"
                  >
                    <div className="font-bold text-brand-navy">{step}</div>
                    <div className="border-t border-dashed border-steel-300 pt-1 text-[10px] text-steel-600">
                      Initials / Date:
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        ) : (
          <section className="border-2 border-brand-navy p-5 space-y-5 font-mono text-xs">
            <div className="font-display font-bold text-base uppercase text-brand-navy">
              Proof of Delivery (POD) — Customer Goods-In Signature
            </div>
            <p className="text-[11px] text-steel-700">
              Received in good order and condition ({order.totalUnits} configured stillage unit
              {order.totalUnits === 1 ? '' : 's'} across {order.palletCount} HGV pallet
              {order.palletCount === 1 ? '' : 's'}). Any transit damage must be noted on the
              carrier manifest prior to signing.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-4">
              <div className="border-t border-brand-navy pt-1.5">Signature</div>
              <div className="border-t border-brand-navy pt-1.5">Print Full Name</div>
              <div className="border-t border-brand-navy pt-1.5">Date &amp; Time Received</div>
            </div>
          </section>
        )}
      </article>
    </div>
  );
}
