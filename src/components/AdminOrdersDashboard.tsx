'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Mail,
  MessageSquare,
  Package,
  Phone,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Truck,
  Wrench,
  X,
} from 'lucide-react';
import type {
  FulfilmentStatus,
  NotificationChannel,
  NotificationEventType,
  OrderFulfilmentEvent,
  OrderNotificationRecord,
  OrderShippingAddress,
} from '@/lib/orderFulfilment';
import {
  formatOrderAddressLines,
  FULFILMENT_STAGES,
  isOrderNeedsAction,
  normalizeFulfilmentStatus,
} from '@/lib/orderFulfilment';
import type { NotificationChannelStatus } from '@/lib/orderNotifications';
import type { AdminOrderQueueSummary } from '@/lib/repository';
import type { OrderItemRecord } from '../../db/schema';

export interface SerializedAdminOrder {
  id: number;
  orderReference: string;
  userId: number | null;
  customerEmail: string;
  companyName: string | null;
  purchaseOrderNumber: string | null;
  paymentMode: string;
  status: string;
  stripeSessionId: string | null;
  stripeInvoiceId: string | null;
  invoiceNumber: string | null;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  itemsJson: OrderItemRecord[];
  totalUnits: number;
  subtotalExVatPence: number;
  deliveryExVatPence: number;
  vatPence: number;
  totalIncVatPence: number;
  postcode: string;
  deliveryZone: string | null;
  requiresTailLift: boolean;
  contactName: string | null;
  contactPhone: string | null;
  shippingAddressJson: OrderShippingAddress | null;
  deliveryNotes: string | null;
  palletCount: number;
  fulfilmentStatus: string;
  carrierName: string | null;
  consignmentNumber: string | null;
  trackingUrl: string | null;
  estimatedDeliveryDate: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  internalNotes: string | null;
  adminAcknowledgedAt: string | null;
  adminNotifiedAt: string | null;
  customerConfirmedAt: string | null;
  dispatchNotifiedAt: string | null;
  fulfilmentEventsJson: OrderFulfilmentEvent[];
  notificationsJson: OrderNotificationRecord[];
  createdAt: string;
  updatedAt: string;
}

interface AdminOrdersDashboardProps {
  initialOrders: SerializedAdminOrder[];
  initialCounts: AdminOrderQueueSummary;
  initialChannels: NotificationChannelStatus;
  initialSelectedRef?: string | null;
  adminEmail: string;
  adminName: string;
}

type StageFilter =
  | 'all'
  | 'needs_action'
  | 'awaiting_payment'
  | 'workshop'
  | 'ready_for_dispatch'
  | 'dispatched'
  | 'delivered'
  | 'on_hold';

const CARRIER_PRESETS = [
  'Palletways UK',
  'Palletline',
  'TPN - The Pallet Network',
  'Dedicated Flatbed HGV',
  'Customer Collection (Wrexham)',
] as const;

const GBP_FORMATTER = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const UK_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

function formatGbp(pence: number): string {
  return GBP_FORMATTER.format((Number.isFinite(pence) ? pence : 0) / 100);
}

function formatUkDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return UK_TIMESTAMP_FORMATTER.format(parsed);
}

function getStageBadgeClasses(tone: string): string {
  switch (tone) {
    case 'amber':
      return 'bg-amber-50 text-amber-900 border-amber-300';
    case 'blue':
      return 'bg-stillage-blue/10 text-stillage-blue border-stillage-blue/30';
    case 'navy':
      return 'bg-brand-navy/10 text-brand-navy border-brand-navy/25';
    case 'teal':
      return 'bg-accent-teal/10 text-accent-teal border-accent-teal/30';
    case 'red':
      return 'bg-red-50 text-red-800 border-red-300';
    default:
      return 'bg-steel-100 text-steel-700 border-steel-200';
  }
}

function getPaymentBadge(order: SerializedAdminOrder): { label: string; className: string } {
  const s = order.status.toLowerCase();
  if (s === 'paid' || s === 'dispatched' || s === 'delivered' || s === 'completed') {
    return {
      label: order.paymentMode === 'b2b_proforma' ? 'Proforma Paid' : 'Card Paid',
      className: 'bg-accent-teal/10 text-accent-teal border-accent-teal/30',
    };
  }
  if (s === 'invoiced') {
    return {
      label: '30-Day Proforma',
      className: 'bg-amber-50 text-amber-900 border-amber-300',
    };
  }
  return {
    label: s ? s.toUpperCase() : 'PENDING',
    className: 'bg-steel-100 text-steel-700 border-steel-200',
  };
}

export function AdminOrdersDashboard({
  initialOrders,
  initialCounts,
  initialChannels,
  initialSelectedRef,
  adminEmail,
  adminName,
}: AdminOrdersDashboardProps) {
  const [orders, setOrders] = useState<SerializedAdminOrder[]>(initialOrders);
  const [counts, setCounts] = useState<AdminOrderQueueSummary>(initialCounts);
  const [channels, setChannels] = useState<NotificationChannelStatus>(initialChannels);

  const [stageFilter, setStageFilter] = useState<StageFilter>('all');
  const [modeFilter, setModeFilter] = useState<'all' | 'card' | 'b2b_proforma'>('all');
  const [tailLiftOnly, setTailLiftOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [selectedRef, setSelectedRef] = useState<string>(() => {
    if (
      initialSelectedRef &&
      initialOrders.some((o) => o.orderReference === initialSelectedRef)
    ) {
      return initialSelectedRef;
    }
    return initialOrders[0]?.orderReference ?? '';
  });

  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isSyncingStripe, setIsSyncingStripe] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isSendingNotify, setIsSendingNotify] = useState<boolean>(false);
  const [bannerMessage, setBannerMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Inspector editable fields
  const selectedOrder = useMemo(
    () => orders.find((o) => o.orderReference === selectedRef) ?? null,
    [orders, selectedRef]
  );

  const [formStage, setFormStage] = useState<FulfilmentStatus>('queued_workshop');
  const [carrierInput, setCarrierInput] = useState<string>('');
  const [consignmentInput, setConsignmentInput] = useState<string>('');
  const [trackingUrlInput, setTrackingUrlInput] = useState<string>('');
  const [estDeliveryInput, setEstDeliveryInput] = useState<string>('');
  const [internalNotesInput, setInternalNotesInput] = useState<string>('');
  const [deliveryNotesInput, setDeliveryNotesInput] = useState<string>('');
  const [notifySlackOnDispatch, setNotifySlackOnDispatch] = useState<boolean>(true);
  const [notifyCustomerOnDispatch, setNotifyCustomerOnDispatch] = useState<boolean>(true);

  // Native <dialog> preview modal state
  const previewDialogRef = useRef<HTMLDialogElement | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewTab, setPreviewTab] = useState<'adminEmail' | 'customerEmail' | 'slack'>(
    'adminEmail'
  );
  const [previewEventType, setPreviewEventType] =
    useState<NotificationEventType>('order_paid');
  const [previewData, setPreviewData] = useState<{
    slackPayload: Record<string, unknown>;
    adminEmail: { subject: string; html: string; text: string };
    customerEmail: { subject: string; html: string; text: string };
  } | null>(null);

  const baseId = useId();
  const tableCaptionId = `${baseId}-orders-table-caption`;
  const previewDialogTitleId = `${baseId}-preview-dialog-title`;

  useEffect(() => {
    if (!selectedOrder) return;
    const stage =
      normalizeFulfilmentStatus(selectedOrder.fulfilmentStatus) ?? 'awaiting_payment';
    setFormStage(stage);
    setCarrierInput(selectedOrder.carrierName ?? '');
    setConsignmentInput(selectedOrder.consignmentNumber ?? '');
    setTrackingUrlInput(selectedOrder.trackingUrl ?? '');
    setEstDeliveryInput(selectedOrder.estimatedDeliveryDate ?? '');
    setInternalNotesInput(selectedOrder.internalNotes ?? '');
    setDeliveryNotesInput(selectedOrder.deliveryNotes ?? '');
  }, [selectedOrder?.orderReference]);

  // Light-dismiss pointer fallback for <dialog closedby="any">
  useEffect(() => {
    const dialog = previewDialogRef.current;
    if (!dialog) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((order) => {
      const stage =
        normalizeFulfilmentStatus(order.fulfilmentStatus) ?? 'awaiting_payment';

      if (stageFilter === 'needs_action' && !isOrderNeedsAction(order)) return false;
      if (
        stageFilter === 'workshop' &&
        stage !== 'queued_workshop' &&
        stage !== 'in_fabrication'
      ) {
        return false;
      }
      if (
        stageFilter !== 'all' &&
        stageFilter !== 'needs_action' &&
        stageFilter !== 'workshop' &&
        stage !== stageFilter
      ) {
        return false;
      }

      if (modeFilter !== 'all' && order.paymentMode !== modeFilter) return false;
      if (tailLiftOnly && !order.requiresTailLift) return false;

      if (q) {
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
          ...items.flatMap((i) => [i.sku, i.title, i.finishName, i.mobilityName]),
        ];
        if (!haystacks.some((v) => v.toLowerCase().includes(q))) return false;
      }

      return true;
    });
  }, [orders, stageFilter, modeFilter, tailLiftOnly, searchQuery]);

  const reloadQueue = async () => {
    setIsRefreshing(true);
    try {
      const res = await fetch('/api/admin/orders', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Unable to refresh order queue');
      }
      setOrders(data.orders || []);
      if (data.counts) setCounts(data.counts);
      if (data.channels) setChannels(data.channels);
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to refresh order queue',
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleStripeSync = async () => {
    setIsSyncingStripe(true);
    setBannerMessage(null);
    try {
      const res = await fetch('/api/admin/orders/sync-stripe', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Stripe order sync failed');
      }
      await reloadQueue();
      setBannerMessage({
        type: 'success',
        text: data.message || 'Stripe sync completed.',
      });
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Stripe sync failed',
      });
    } finally {
      setIsSyncingStripe(false);
    }
  };

  const applyOrderPatch = async (
    orderReference: string,
    payload: Record<string, unknown>,
    successMsg: string
  ) => {
    setIsSaving(true);
    setBannerMessage(null);
    try {
      const res = await fetch(
        `/api/admin/orders/${encodeURIComponent(orderReference)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Failed to update order');
      }
      const updatedOrder = data.order as SerializedAdminOrder;
      setOrders((prev) =>
        prev.map((o) =>
          o.orderReference === updatedOrder.orderReference ? updatedOrder : o
        )
      );
      setFormStage(
        normalizeFulfilmentStatus(updatedOrder.fulfilmentStatus) ?? 'queued_workshop'
      );
      await reloadQueue();
      setBannerMessage({ type: 'success', text: successMsg });
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save order changes',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveInspector = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder) return;
    await applyOrderPatch(
      selectedOrder.orderReference,
      {
        fulfilmentStatus: formStage,
        carrierName: carrierInput.trim() || null,
        consignmentNumber: consignmentInput.trim() || null,
        trackingUrl: trackingUrlInput.trim() || null,
        estimatedDeliveryDate: estDeliveryInput.trim() || null,
        internalNotes: internalNotesInput.trim() || null,
        deliveryNotes: deliveryNotesInput.trim() || null,
        notifySlackOnDispatch,
        notifyCustomerOnDispatch,
      },
      `Order ${selectedOrder.orderReference} updated (${FULFILMENT_STAGES[formStage].label}).`
    );
  };

  const handleOpenPreview = async (eventType: NotificationEventType) => {
    if (!selectedOrder) return;
    setPreviewEventType(eventType);
    setPreviewLoading(true);
    previewDialogRef.current?.showModal();
    try {
      const res = await fetch(
        `/api/admin/orders/${encodeURIComponent(selectedOrder.orderReference)}/notify`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventType, mode: 'preview' }),
        }
      );
      const data = await res.json();
      if (res.ok && data.preview) {
        setPreviewData(data.preview);
      }
    } catch {
      // keep dialog open with fallback notice
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleManualNotify = async (
    channelList: NotificationChannel[],
    includeCustomerEmail: boolean
  ) => {
    if (!selectedOrder) return;
    setIsSendingNotify(true);
    setBannerMessage(null);
    const eventType: NotificationEventType =
      formStage === 'dispatched' || formStage === 'delivered'
        ? 'order_dispatched'
        : selectedOrder.paymentMode === 'b2b_proforma' &&
            selectedOrder.status === 'invoiced'
          ? 'proforma_raised'
          : 'order_paid';

    try {
      const res = await fetch(
        `/api/admin/orders/${encodeURIComponent(selectedOrder.orderReference)}/notify`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventType,
            channels: channelList,
            includeCustomerEmail,
            mode: 'send',
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to send notification');
      }
      if (data.order) {
        setOrders((prev) =>
          prev.map((o) =>
            o.orderReference === data.order.orderReference ? data.order : o
          )
        );
      }
      const results = Array.isArray(data.results)
        ? (data.results as OrderNotificationRecord[])
        : [];
      const summaryText = results
        .map((r) => `${r.channel.toUpperCase()} (${r.recipient}): ${r.status}`)
        .join(' · ');
      setBannerMessage({
        type: results.some((r) => r.status === 'failed') ? 'error' : 'info',
        text: summaryText || 'Notification request processed.',
      });
    } catch (err) {
      setBannerMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Notification dispatch error',
      });
    } finally {
      setIsSendingNotify(false);
    }
  };

  const csvExportHref = `/api/admin/orders?stage=${encodeURIComponent(
    stageFilter
  )}&mode=${encodeURIComponent(modeFilter)}&tailLift=${
    tailLiftOnly ? 'true' : 'all'
  }&q=${encodeURIComponent(searchQuery.trim())}&format=csv`;

  const selectedStageMeta = selectedOrder
    ? FULFILMENT_STAGES[
        normalizeFulfilmentStatus(selectedOrder.fulfilmentStatus) ?? 'awaiting_payment'
      ]
    : null;

  return (
    <div className="bg-steel-50 min-h-screen text-steel-900 pb-16">
      {/* Header Banner */}
      <header className="bg-brand-navy text-surface-white border-b-4 border-stillage-blue">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-2 text-xs font-mono text-steel-200"
            >
              <Link href="/" className="hover:text-surface-white transition-colors">
                Home
              </Link>
              <ChevronRight className="w-3.5 h-3.5 text-steel-400" aria-hidden="true" />
              <Link
                href="/admin/analytics"
                className="hover:text-surface-white transition-colors"
              >
                Admin
              </Link>
              <ChevronRight className="w-3.5 h-3.5 text-steel-400" aria-hidden="true" />
              <span className="text-surface-white font-bold">Orders &amp; Fulfilment Hub</span>
            </nav>

            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-brand-navyLight border border-white/15 text-xs font-mono">
              <ShieldCheck className="w-3.5 h-3.5 text-accent-teal shrink-0" aria-hidden="true" />
              <span className="text-surface-white font-semibold">{adminName}</span>
              {adminEmail ? (
                <span className="text-stillage-sky hidden sm:inline">({adminEmail})</span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="max-w-3xl">
              <h1 className="font-display font-bold text-3xl sm:text-4xl uppercase tracking-tight text-surface-white">
                Orders &amp; Workshop Fulfilment Hub
              </h1>
              <p className="text-steel-200 text-sm sm:text-base mt-1">
                Manage Wrexham fabrication stages, print shop-floor job sheets, book UK HGV
                pallets, and dispatch Slack &amp; email notifications.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-stillage-blue text-surface-white font-display font-bold text-xs uppercase tracking-wider">
                <ClipboardList className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Orders &amp; Fulfilment</span>
              </span>
              <Link
                href="/admin/analytics"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-brand-navyLight hover:bg-white/10 border border-white/20 text-steel-100 font-display font-bold text-xs uppercase tracking-wider transition-colors"
              >
                <BarChart3 className="w-3.5 h-3.5 text-accent-teal" aria-hidden="true" />
                <span>Executive Analytics</span>
              </Link>
              <Link
                href="/analytics-report"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-brand-navyLight hover:bg-white/10 border border-white/20 text-steel-100 font-display font-bold text-xs uppercase tracking-wider transition-colors"
              >
                <span>SEO &amp; GEO</span>
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </header>

      {/* Channel Health & Actions Bar */}
      <div className="bg-surface-white border-b border-steel-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="text-steel-600 font-bold uppercase">Notification Channels:</span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-bold ${
                channels.slack.configured
                  ? 'bg-accent-teal/10 text-accent-teal border-accent-teal/30'
                  : 'bg-steel-100 text-steel-700 border-steel-200'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {channels.slack.configured
                  ? `Slack${channels.slack.channel ? ` (${channels.slack.channel})` : ' #orders'}: Connected`
                  : 'Slack: Preview Mode (SLACK_BOT_TOKEN or SLACK_ORDER_WEBHOOK_URL unset)'}
              </span>
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-bold ${
                channels.email.configured
                  ? 'bg-accent-teal/10 text-accent-teal border-accent-teal/30'
                  : 'bg-steel-100 text-steel-700 border-steel-200'
              }`}
            >
              <Mail className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {channels.email.configured
                  ? `Email (Resend): Live (${channels.email.adminRecipients.length} admins)`
                  : 'Email: Preview Mode (RESEND_API_KEY unset)'}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={reloadQueue}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-white border border-steel-200 hover:border-stillage-blue text-brand-navy text-xs font-display font-bold uppercase tracking-wider transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-stillage-blue ${isRefreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleStripeSync}
              disabled={isSyncingStripe}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-white border border-steel-200 hover:border-stillage-blue text-brand-navy text-xs font-display font-bold uppercase tracking-wider transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-accent-teal ${isSyncingStripe ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{isSyncingStripe ? 'Syncing Stripe...' : 'Sync Stripe Orders'}</span>
            </button>

            <a
              href={csvExportHref}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-brand-navy hover:bg-brand-navyLight text-surface-white text-xs font-display font-bold uppercase tracking-wider transition-colors shadow-xs"
            >
              <Download className="w-3.5 h-3.5 text-stillage-sky" aria-hidden="true" />
              <span>Export Dispatch CSV</span>
            </a>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {bannerMessage && (
          <div
            role={bannerMessage.type === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className={`rounded-lg border p-3.5 flex items-center justify-between gap-3 text-xs font-mono ${
              bannerMessage.type === 'error'
                ? 'bg-red-50 border-red-300 text-red-900'
                : bannerMessage.type === 'success'
                  ? 'bg-emerald-50 border-accent-teal/40 text-emerald-950'
                  : 'bg-stillage-blue/10 border-stillage-blue/30 text-brand-navy'
            }`}
          >
            <span>{bannerMessage.text}</span>
            <button
              type="button"
              onClick={() => setBannerMessage(null)}
              aria-label="Dismiss status message"
              className="p-1 hover:opacity-75"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* 5 Operational KPI Cards */}
        <section
          aria-label="Fulfilment queue metrics"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5"
        >
          <button
            type="button"
            onClick={() => setStageFilter('needs_action')}
            className={`text-left rounded-lg border p-4 transition-all ${
              counts.needsActionCount > 0
                ? 'bg-amber-50/80 border-amber-300 hover:border-accent-amber'
                : 'bg-surface-white border-steel-200 hover:border-stillage-blue'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-mono font-bold uppercase text-steel-600">
              <span>Needs Action</span>
              <AlertTriangle
                className={`w-4 h-4 ${
                  counts.needsActionCount > 0 ? 'text-accent-amber' : 'text-steel-400'
                }`}
                aria-hidden="true"
              />
            </div>
            <div className="font-display font-bold text-3xl text-brand-navy mt-2">
              {counts.needsActionCount}
            </div>
            <div className="text-[11px] font-mono text-steel-600 mt-0.5">
              Unacknowledged orders
            </div>
          </button>

          <button
            type="button"
            onClick={() => setStageFilter('workshop')}
            className="text-left rounded-lg border border-steel-200 bg-surface-white hover:border-stillage-blue p-4 transition-all"
          >
            <div className="flex items-center justify-between text-[11px] font-mono font-bold uppercase text-steel-600">
              <span>Workshop Queue</span>
              <Wrench className="w-4 h-4 text-stillage-blue" aria-hidden="true" />
            </div>
            <div className="font-display font-bold text-3xl text-brand-navy mt-2">
              {counts.workshopCount}
            </div>
            <div className="text-[11px] font-mono text-steel-600 mt-0.5">
              Queued + in fabrication
            </div>
          </button>

          <button
            type="button"
            onClick={() => setStageFilter('ready_for_dispatch')}
            className="text-left rounded-lg border border-steel-200 bg-surface-white hover:border-stillage-blue p-4 transition-all"
          >
            <div className="flex items-center justify-between text-[11px] font-mono font-bold uppercase text-steel-600">
              <span>Ready Dispatch</span>
              <Package className="w-4 h-4 text-accent-teal" aria-hidden="true" />
            </div>
            <div className="font-display font-bold text-3xl text-brand-navy mt-2">
              {counts.readyForDispatchCount}
            </div>
            <div className="text-[11px] font-mono text-steel-600 mt-0.5">
              Palletised awaiting HGV
            </div>
          </button>

          <button
            type="button"
            onClick={() => setStageFilter('dispatched')}
            className="text-left rounded-lg border border-steel-200 bg-surface-white hover:border-stillage-blue p-4 transition-all"
          >
            <div className="flex items-center justify-between text-[11px] font-mono font-bold uppercase text-steel-600">
              <span>Dispatched</span>
              <Truck className="w-4 h-4 text-stillage-blue" aria-hidden="true" />
            </div>
            <div className="font-display font-bold text-3xl text-brand-navy mt-2">
              {counts.dispatchedCount}
            </div>
            <div className="text-[11px] font-mono text-steel-600 mt-0.5">
              In transit via pallet net
            </div>
          </button>

          <button
            type="button"
            onClick={() => setStageFilter('awaiting_payment')}
            className="text-left rounded-lg border border-steel-200 bg-surface-white hover:border-stillage-blue p-4 transition-all col-span-2 sm:col-span-1"
          >
            <div className="flex items-center justify-between text-[11px] font-mono font-bold uppercase text-steel-600">
              <span>Open Proformas</span>
              <Clock className="w-4 h-4 text-accent-amber" aria-hidden="true" />
            </div>
            <div className="font-display font-bold text-3xl text-brand-navy mt-2">
              {counts.awaitingPaymentCount}
            </div>
            <div className="text-[11px] font-mono text-steel-600 mt-0.5">
              Awaiting BACS / Stripe pay
            </div>
          </button>
        </section>

        {/* Search & Filter Toolbar */}
        <section className="bg-surface-white border border-steel-200 rounded-lg p-4 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by fulfilment stage">
            {(
              [
                { id: 'all', label: `All (${counts.totalCount})` },
                { id: 'needs_action', label: `Needs Action (${counts.needsActionCount})` },
                { id: 'workshop', label: `Workshop (${counts.workshopCount})` },
                { id: 'ready_for_dispatch', label: `Ready Dispatch (${counts.readyForDispatchCount})` },
                { id: 'dispatched', label: `Dispatched (${counts.dispatchedCount})` },
                { id: 'delivered', label: `Delivered (${counts.deliveredCount})` },
                { id: 'awaiting_payment', label: `Awaiting Payment (${counts.awaitingPaymentCount})` },
                { id: 'on_hold', label: `On Hold (${counts.onHoldCount})` },
              ] as Array<{ id: StageFilter; label: string }>
            ).map((tab) => {
              const active = stageFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStageFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-md font-display font-bold text-xs uppercase tracking-wider transition-colors ${
                    active
                      ? 'bg-stillage-blue text-surface-white'
                      : 'bg-steel-50 text-brand-navy border border-steel-200 hover:border-stillage-blue'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <search>
            <form
              onSubmit={(e) => e.preventDefault()}
              className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
            >
              <div className="sm:col-span-6">
                <label
                  htmlFor={`${baseId}-search`}
                  className="block font-mono text-[11px] font-bold uppercase text-steel-600 mb-1"
                >
                  Search Order Ref, Company, Postcode, PO#, Consignment, or SKU
                </label>
                <div className="relative">
                  <Search
                    className="w-4 h-4 text-steel-400 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    id={`${baseId}-search`}
                    type="search"
                    name="q"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="e.g. SSS-HOP, Midlands, LL13, PW-8849..."
                    className="w-full pl-9 pr-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                  />
                </div>
              </div>

              <div className="sm:col-span-3">
                <label
                  htmlFor={`${baseId}-mode`}
                  className="block font-mono text-[11px] font-bold uppercase text-steel-600 mb-1"
                >
                  Payment Mode
                </label>
                <select
                  id={`${baseId}-mode`}
                  name="mode"
                  value={modeFilter}
                  onChange={(e) =>
                    setModeFilter(e.target.value as 'all' | 'card' | 'b2b_proforma')
                  }
                  className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono bg-surface-white focus:outline-none focus:border-stillage-blue"
                >
                  <option value="all">All Payment Modes</option>
                  <option value="card">Stripe Card Checkout</option>
                  <option value="b2b_proforma">30-Day B2B Proforma</option>
                </select>
              </div>

              <div className="sm:col-span-3 flex items-center pb-2">
                <input
                  id={`${baseId}-taillift`}
                  type="checkbox"
                  checked={tailLiftOnly}
                  onChange={(e) => setTailLiftOnly(e.target.checked)}
                  className="w-4 h-4 accent-stillage-blue rounded"
                />
                <label
                  htmlFor={`${baseId}-taillift`}
                  className="ml-2 font-mono text-xs font-bold text-brand-navy cursor-pointer"
                >
                  Tail-Lift Required Only
                </label>
              </div>
            </form>
          </search>
        </section>

        {/* Master-Detail Workspace */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Orders Queue Table */}
          <section className="xl:col-span-7 bg-surface-white border border-steel-200 rounded-lg shadow-sm overflow-hidden">
            <div className="px-4 py-3 bg-steel-50 border-b border-steel-200 flex items-center justify-between gap-2">
              <h2 className="font-display font-bold text-base uppercase text-brand-navy">
                Order Queue ({filteredOrders.length})
              </h2>
              <span className="font-mono text-[11px] text-steel-600">
                Select an order to manage fabrication &amp; HGV dispatch
              </span>
            </div>

            <div
              tabIndex={0}
              role="region"
              aria-labelledby={tableCaptionId}
              className="table-wrapper border-0"
            >
              <table
                className="responsive-data-table text-xs"
                style={
                  {
                    '--label-1': '"Order Ref"',
                    '--label-2': '"Buyer & Delivery"',
                    '--label-3': '"Stage & Payment"',
                    '--label-4': '"Total Ex. VAT"',
                  } as React.CSSProperties
                }
              >
                <caption id={tableCaptionId} className="sr-only">
                  Admin order fulfilment queue for Stillage Storage Solutions
                </caption>
                <thead>
                  <tr className="font-mono text-[11px] uppercase">
                    <th scope="col" className="py-3 px-3.5 text-left">
                      Order Ref
                    </th>
                    <th scope="col" className="py-3 px-3.5 text-left">
                      Customer &amp; Site
                    </th>
                    <th scope="col" className="py-3 px-3.5 text-left">
                      Stage &amp; Payment
                    </th>
                    <th scope="col" className="py-3 px-3.5 text-right">
                      Ex. VAT
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-steel-200">
                  {filteredOrders.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 px-4 text-center text-steel-600 font-mono">
                        No orders match the current filter criteria.
                      </td>
                    </tr>
                  ) : (
                    filteredOrders.map((order) => {
                      const isSelected = order.orderReference === selectedRef;
                      const needsAction = isOrderNeedsAction(order);
                      const stage =
                        normalizeFulfilmentStatus(order.fulfilmentStatus) ??
                        'awaiting_payment';
                      const stageMeta = FULFILMENT_STAGES[stage];
                      const paymentBadge = getPaymentBadge(order);
                      const exVatPence =
                        order.subtotalExVatPence + order.deliveryExVatPence;

                      return (
                        <tr
                          key={order.id}
                          onClick={() => setSelectedRef(order.orderReference)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-stillage-blue/5'
                              : 'hover:bg-steel-50'
                          }`}
                        >
                          <th scope="row" className="py-3.5 px-3.5 align-top">
                            <button
                              type="button"
                              onClick={() => setSelectedRef(order.orderReference)}
                              className="text-left focus:outline-none"
                            >
                              <div className="flex items-center gap-1.5 font-mono font-bold text-brand-navy">
                                <span>{order.orderReference}</span>
                                {needsAction && (
                                  <span className="px-1.5 py-0.5 rounded bg-accent-amber text-white text-[9px] uppercase">
                                    NEW
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[11px] font-normal text-steel-600 mt-0.5">
                                {order.totalUnits} unit{order.totalUnits === 1 ? '' : 's'} ·{' '}
                                {order.palletCount} pallet{order.palletCount === 1 ? '' : 's'}
                              </div>
                              {order.purchaseOrderNumber && (
                                <div className="font-mono text-[10px] font-normal text-stillage-blue mt-0.5">
                                  PO: {order.purchaseOrderNumber}
                                </div>
                              )}
                            </button>
                          </th>

                          <td className="py-3.5 px-3.5 align-top">
                            <div className="font-semibold text-brand-navy">
                              {order.companyName || order.customerEmail}
                            </div>
                            <div className="font-mono text-[11px] text-steel-600 mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span>{order.postcode}</span>
                              {order.requiresTailLift ? (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                                  TAIL-LIFT
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-steel-100 text-steel-700 text-[10px]">
                                  Forklift
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="py-3.5 px-3.5 align-top space-y-1">
                            <div>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold ${getStageBadgeClasses(
                                  stageMeta.badgeTone
                                )}`}
                              >
                                {stageMeta.shortLabel}
                              </span>
                            </div>
                            <div>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded border font-mono text-[10px] font-semibold ${paymentBadge.className}`}
                              >
                                {paymentBadge.label}
                              </span>
                            </div>
                          </td>

                          <td className="py-3.5 px-3.5 align-top text-right font-mono font-bold text-brand-navy whitespace-nowrap">
                            <div>{formatGbp(exVatPence)}</div>
                            <div className="text-[10px] font-normal text-steel-600 mt-0.5">
                              {formatUkDateTime(order.createdAt).split(',')[0]}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Right: Order Fulfilment Inspector */}
          <section className="xl:col-span-5 space-y-4">
            {!selectedOrder || !selectedStageMeta ? (
              <div className="bg-surface-white border border-steel-200 rounded-lg p-8 text-center text-sm text-steel-600 font-mono">
                Select an order from the queue to inspect build specifications, print job sheets,
                or enter HGV consignment details.
              </div>
            ) : (
              <div className="bg-surface-white border-2 border-brand-navy rounded-lg shadow-md overflow-hidden">
                {/* Inspector Header */}
                <div className="bg-brand-navy text-surface-white p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-[11px] text-stillage-sky uppercase">
                        Selected Trade Order
                      </div>
                      <h2 className="font-mono font-bold text-lg text-surface-white">
                        {selectedOrder.orderReference}
                      </h2>
                      <div className="text-xs text-steel-200 mt-0.5">
                        {selectedOrder.companyName || selectedOrder.customerEmail}
                      </div>
                    </div>

                    <div className="text-right font-mono">
                      <div className="text-xs text-steel-200">Total Ex. VAT</div>
                      <div className="text-xl font-bold text-surface-white">
                        {formatGbp(
                          selectedOrder.subtotalExVatPence +
                            selectedOrder.deliveryExVatPence
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Quick Print & Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/15">
                    {isOrderNeedsAction(selectedOrder) && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() =>
                          applyOrderPatch(
                            selectedOrder.orderReference,
                            { acknowledge: true },
                            `Acknowledged ${selectedOrder.orderReference}.`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-accent-amber hover:bg-amber-600 text-white font-display font-bold text-xs uppercase tracking-wider transition-colors"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Acknowledge</span>
                      </button>
                    )}

                    <Link
                      href={`/admin/orders/${encodeURIComponent(
                        selectedOrder.orderReference
                      )}/print?doc=jobsheet`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-stillage-blue hover:bg-stillage-blueLight text-white font-display font-bold text-xs uppercase tracking-wider transition-colors"
                    >
                      <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Job Sheet</span>
                    </Link>

                    <Link
                      href={`/admin/orders/${encodeURIComponent(
                        selectedOrder.orderReference
                      )}/print?doc=delivery`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-brand-navyLight hover:bg-white/15 border border-white/20 text-surface-white font-display font-bold text-xs uppercase tracking-wider transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5 text-stillage-sky" aria-hidden="true" />
                      <span>Delivery Note</span>
                    </Link>

                    {selectedOrder.paymentMode === 'b2b_proforma' &&
                      selectedOrder.status === 'invoiced' && (
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() =>
                            applyOrderPatch(
                              selectedOrder.orderReference,
                              { markPaid: true },
                              `Proforma ${selectedOrder.orderReference} marked Paid (BACS) and queued for workshop.`
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-accent-teal hover:bg-teal-700 text-white font-display font-bold text-xs uppercase tracking-wider transition-colors"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Mark Paid (BACS)</span>
                        </button>
                      )}
                  </div>
                </div>

                <div className="p-4 space-y-5">
                  {/* Offloading & Delivery Site Card */}
                  <div
                    className={`rounded-md border p-3.5 text-xs space-y-2 ${
                      selectedOrder.requiresTailLift
                        ? 'bg-amber-50 border-amber-300'
                        : 'bg-steel-50 border-steel-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-bold uppercase text-brand-navy flex items-center gap-1.5">
                        <Truck className="w-4 h-4 text-stillage-blue" aria-hidden="true" />
                        <span>
                          {selectedOrder.requiresTailLift
                            ? 'TAIL-LIFT + PUMP TRUCK REQUIRED'
                            : 'FORKLIFT ON-SITE CONFIRMED'}
                        </span>
                      </span>
                      <span className="font-mono font-bold text-brand-navy">
                        {selectedOrder.palletCount} HGV Pallet
                        {selectedOrder.palletCount === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px] text-steel-800 pt-1">
                      <div>
                        <span className="text-steel-600 block">Delivery Address:</span>
                        <strong className="text-brand-navy">
                          {formatOrderAddressLines(
                            selectedOrder.shippingAddressJson,
                            selectedOrder.postcode
                          ).join(', ') || selectedOrder.postcode}
                        </strong>
                        {selectedOrder.deliveryZone && (
                          <div className="text-steel-600">{selectedOrder.deliveryZone}</div>
                        )}
                      </div>
                      <div>
                        <span className="text-steel-600 block">Site Contact:</span>
                        <strong className="text-brand-navy">
                          {selectedOrder.contactName || 'Site Contact TBC'}
                        </strong>
                        <div className="flex items-center gap-1 text-steel-800">
                          <Phone className="w-3 h-3 text-stillage-blue" aria-hidden="true" />
                          <span>{selectedOrder.contactPhone || 'Phone TBC'}</span>
                        </div>
                        <div className="text-steel-600 truncate">
                          {selectedOrder.customerEmail}
                        </div>
                      </div>
                    </div>

                    {selectedOrder.deliveryNotes && (
                      <div className="text-[11px] font-mono bg-surface-white border border-steel-200 rounded px-2.5 py-1.5 text-steel-800">
                        <strong>Access Note:</strong> {selectedOrder.deliveryNotes}
                      </div>
                    )}

                    {(selectedOrder.hostedInvoiceUrl || selectedOrder.invoicePdfUrl) && (
                      <div className="flex flex-wrap gap-3 pt-1 text-[11px] font-mono">
                        {selectedOrder.hostedInvoiceUrl && (
                          <a
                            href={selectedOrder.hostedInvoiceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-stillage-blue font-bold hover:underline"
                          >
                            <span>Stripe Hosted Invoice</span>
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        )}
                        {selectedOrder.invoicePdfUrl && (
                          <a
                            href={selectedOrder.invoicePdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-brand-navy font-bold hover:underline"
                          >
                            <span>VAT Invoice PDF</span>
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Workshop Build Specification */}
                  <div className="space-y-2">
                    <h3 className="font-display font-bold text-sm uppercase tracking-wider text-brand-navy">
                      Workshop Build Specification ({selectedOrder.totalUnits} Units)
                    </h3>
                    <div className="border border-steel-200 rounded-md divide-y divide-steel-200">
                      {(selectedOrder.itemsJson || []).map((item, idx) => (
                        <div
                          key={`${item.sku}-${item.finishOption}-${item.mobilityOption}-${idx}`}
                          className="p-3 flex items-start justify-between gap-3 text-xs"
                        >
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold bg-brand-navy text-surface-white px-1.5 py-0.5 rounded text-[10px]">
                                {item.quantity}x {item.sku}
                              </span>
                              <span className="font-bold text-brand-navy">{item.title}</span>
                            </div>
                            <div className="font-mono text-[11px] text-steel-600">
                              Finish: <strong className="text-steel-900">{item.finishName}</strong> ·
                              Base: <strong className="text-steel-900">{item.mobilityName}</strong>
                            </div>
                          </div>
                          <div className="font-mono font-bold text-brand-navy shrink-0">
                            {formatGbp(item.lineSubtotalExVatPence)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Fulfilment Stage & HGV Dispatch Form */}
                  <form
                    onSubmit={handleSaveInspector}
                    method="POST"
                    aria-labelledby={`${baseId}-fulfil-heading`}
                    className="space-y-3 border-t border-steel-200 pt-4"
                  >
                    <h3
                      id={`${baseId}-fulfil-heading`}
                      className="font-display font-bold text-sm uppercase tracking-wider text-brand-navy"
                    >
                      Stage &amp; HGV Dispatch Controls
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor={`${baseId}-stage-select`}
                          className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                        >
                          Fulfilment Stage
                        </label>
                        <select
                          id={`${baseId}-stage-select`}
                          name="fulfilmentStatus"
                          value={formStage}
                          onChange={(e) =>
                            setFormStage(e.target.value as FulfilmentStatus)
                          }
                          className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono bg-surface-white focus:outline-none focus:border-stillage-blue"
                        >
                          {Object.values(FULFILMENT_STAGES).map((stage) => (
                            <option key={stage.value} value={stage.value}>
                              {stage.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor={`${baseId}-est-date`}
                          className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                        >
                          Est. Delivery Date
                        </label>
                        <input
                          id={`${baseId}-est-date`}
                          type="date"
                          name="estimatedDeliveryDate"
                          value={estDeliveryInput}
                          onChange={(e) => setEstDeliveryInput(e.target.value)}
                          className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor={`${baseId}-carrier`}
                        className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                      >
                        HGV Haulier / Pallet Carrier
                      </label>
                      <input
                        id={`${baseId}-carrier`}
                        type="text"
                        name="carrierName"
                        value={carrierInput}
                        onChange={(e) => setCarrierInput(e.target.value)}
                        placeholder="e.g. Palletways UK"
                        className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                      />
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {CARRIER_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setCarrierInput(preset)}
                            className="px-2 py-0.5 rounded bg-steel-100 hover:bg-steel-200 text-[10px] font-mono text-brand-navy"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor={`${baseId}-consignment`}
                          className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                        >
                          Consignment / Tracking Ref
                        </label>
                        <input
                          id={`${baseId}-consignment`}
                          type="text"
                          name="consignmentNumber"
                          autoCorrect="off"
                          spellCheck={false}
                          value={consignmentInput}
                          onChange={(e) => setConsignmentInput(e.target.value)}
                          placeholder="e.g. PW-88492014"
                          className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`${baseId}-tracking-url`}
                          className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                        >
                          Tracking Link (Optional)
                        </label>
                        <input
                          id={`${baseId}-tracking-url`}
                          type="url"
                          name="trackingUrl"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          value={trackingUrlInput}
                          onChange={(e) => setTrackingUrlInput(e.target.value)}
                          placeholder="https://..."
                          className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor={`${baseId}-internal-notes`}
                        className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                      >
                        Internal Workshop / QA Notes
                      </label>
                      <textarea
                        id={`${baseId}-internal-notes`}
                        name="internalNotes"
                        rows={2}
                        value={internalNotesInput}
                        onChange={(e) => setInternalNotesInput(e.target.value)}
                        placeholder="RAL batch, weld QA, pallet strapping notes..."
                        className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`${baseId}-delivery-notes`}
                        className="block font-mono text-[11px] font-bold text-steel-700 mb-1"
                      >
                        Site Access / Driver Notes
                      </label>
                      <input
                        id={`${baseId}-delivery-notes`}
                        type="text"
                        name="deliveryNotes"
                        value={deliveryNotesInput}
                        onChange={(e) => setDeliveryNotesInput(e.target.value)}
                        placeholder="Goods-in hours, gate code, call-ahead note..."
                        className="w-full px-3 py-2 border border-steel-200 rounded-md text-xs font-mono focus:outline-none focus:border-stillage-blue"
                      />
                    </div>

                    {formStage === 'dispatched' && (
                      <div className="bg-emerald-50 border border-accent-teal/30 rounded-md p-2.5 space-y-1.5 text-xs font-mono">
                        <div className="flex items-center">
                          <input
                            id={`${baseId}-notify-slack-dispatch`}
                            type="checkbox"
                            checked={notifySlackOnDispatch}
                            onChange={(e) => setNotifySlackOnDispatch(e.target.checked)}
                            className="w-4 h-4 accent-stillage-blue"
                          />
                          <label
                            htmlFor={`${baseId}-notify-slack-dispatch`}
                            className="ml-2 text-brand-navy font-semibold cursor-pointer"
                          >
                            Post HGV dispatch update to #orders Slack
                          </label>
                        </div>
                        <div className="flex items-center">
                          <input
                            id={`${baseId}-notify-email-dispatch`}
                            type="checkbox"
                            checked={notifyCustomerOnDispatch}
                            onChange={(e) =>
                              setNotifyCustomerOnDispatch(e.target.checked)
                            }
                            className="w-4 h-4 accent-stillage-blue"
                          />
                          <label
                            htmlFor={`${baseId}-notify-email-dispatch`}
                            className="ml-2 text-brand-navy font-semibold cursor-pointer"
                          >
                            Email HGV dispatch advice to {selectedOrder.customerEmail}
                          </label>
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={isSaving}
                      className="w-full bg-stillage-blue hover:bg-stillage-blueDark disabled:opacity-60 text-surface-white font-display font-bold uppercase tracking-wider text-sm py-2.5 px-4 rounded-md transition-colors shadow-xs"
                    >
                      {isSaving ? 'Saving Fulfilment Update...' : 'Save Fulfilment Update'}
                    </button>
                  </form>

                  {/* Notifications Log & Preview Controls */}
                  <div className="border-t border-steel-200 pt-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display font-bold text-sm uppercase tracking-wider text-brand-navy">
                        Slack &amp; Email Notifications
                      </h3>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenPreview(
                              formStage === 'dispatched' || formStage === 'delivered'
                                ? 'order_dispatched'
                                : selectedOrder.paymentMode === 'b2b_proforma' &&
                                    selectedOrder.status === 'invoiced'
                                  ? 'proforma_raised'
                                  : 'order_paid'
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-steel-200 bg-steel-50 hover:border-stillage-blue text-[11px] font-mono font-bold text-brand-navy"
                        >
                          <Eye className="w-3 h-3 text-stillage-blue" aria-hidden="true" />
                          <span>Preview Payloads</span>
                        </button>
                        <button
                          type="button"
                          disabled={isSendingNotify}
                          onClick={() => handleManualNotify(['slack'], false)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-steel-200 bg-surface-white hover:border-stillage-blue text-[11px] font-mono font-bold text-brand-navy disabled:opacity-50"
                        >
                          <Send className="w-3 h-3 text-stillage-blue" aria-hidden="true" />
                          <span>Send Slack</span>
                        </button>
                        <button
                          type="button"
                          disabled={isSendingNotify}
                          onClick={() => handleManualNotify(['email'], true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-steel-200 bg-surface-white hover:border-stillage-blue text-[11px] font-mono font-bold text-brand-navy disabled:opacity-50"
                        >
                          <Mail className="w-3 h-3 text-accent-teal" aria-hidden="true" />
                          <span>Send Email</span>
                        </button>
                      </div>
                    </div>

                    {(selectedOrder.notificationsJson || []).length === 0 ? (
                      <p className="text-xs font-mono text-steel-600">
                        No notification records logged for this order yet.
                      </p>
                    ) : (
                      <ul className="space-y-1.5 text-[11px] font-mono">
                        {[...(selectedOrder.notificationsJson || [])]
                          .reverse()
                          .slice(0, 6)
                          .map((notif) => (
                            <li
                              key={notif.id}
                              className="flex flex-wrap items-center justify-between gap-2 bg-steel-50 border border-steel-200 rounded px-2.5 py-1.5"
                            >
                              <div className="min-w-0">
                                <span className="font-bold uppercase text-brand-navy">
                                  {notif.channel}
                                </span>{' '}
                                <span className="text-steel-600">({notif.eventType})</span> ·{' '}
                                <span className="text-steel-800">{notif.recipient}</span>
                                {notif.error && (
                                  <div className="text-[10px] text-steel-600 truncate">
                                    {notif.error}
                                  </div>
                                )}
                              </div>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  notif.status === 'sent'
                                    ? 'bg-accent-teal/15 text-accent-teal'
                                    : notif.status === 'failed'
                                      ? 'bg-red-100 text-red-800'
                                      : 'bg-steel-200 text-steel-700'
                                }`}
                              >
                                {notif.status}
                              </span>
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>

                  {/* Audit Timeline */}
                  <div className="border-t border-steel-200 pt-4 space-y-2">
                    <h3 className="font-display font-bold text-sm uppercase tracking-wider text-brand-navy">
                      Fulfilment Audit Trail
                    </h3>
                    {(selectedOrder.fulfilmentEventsJson || []).length === 0 ? (
                      <p className="text-xs font-mono text-steel-600">No audit events recorded.</p>
                    ) : (
                      <ol className="space-y-2 text-[11px] font-mono">
                        {[...(selectedOrder.fulfilmentEventsJson || [])]
                          .reverse()
                          .map((evt) => (
                            <li
                              key={evt.id}
                              className="border-l-2 border-stillage-blue pl-3 py-0.5"
                            >
                              <div className="font-bold text-brand-navy">{evt.action}</div>
                              <div className="text-steel-600">
                                {formatUkDateTime(evt.timestamp)} · {evt.actorEmail}
                              </div>
                              {evt.note && (
                                <div className="text-steel-800 mt-0.5">{evt.note}</div>
                              )}
                            </li>
                          ))}
                      </ol>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Native <dialog> Notification Payload Preview Modal */}
      <dialog
        ref={previewDialogRef}
        aria-labelledby={previewDialogTitleId}
        className="w-full max-w-3xl rounded-lg border-2 border-brand-navy bg-surface-white p-0 shadow-2xl"
      >
        <div className="bg-brand-navy text-surface-white px-5 py-4 flex items-center justify-between gap-3">
          <div>
            <div className="font-mono text-[11px] text-stillage-sky uppercase">
              Notification Payload Preview ({previewEventType})
            </div>
            <h2 id={previewDialogTitleId} className="font-display font-bold text-xl uppercase">
              {selectedOrder?.orderReference || 'Order Preview'}
            </h2>
          </div>

          <form method="dialog">
            <button
              type="submit"
              aria-label="Close notification preview"
              className="p-1.5 rounded bg-brand-navyLight hover:bg-white/15 text-surface-white"
            >
              <X className="w-4 h-4" />
            </button>
          </form>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Preview channel">
            {(
              [
                { id: 'adminEmail', label: 'Admin Alert Email' },
                { id: 'customerEmail', label: 'Customer Email' },
                { id: 'slack', label: 'Slack Block Kit JSON' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={previewTab === tab.id}
                onClick={() => setPreviewTab(tab.id)}
                className={`px-3 py-1.5 rounded font-display font-bold text-xs uppercase tracking-wider ${
                  previewTab === tab.id
                    ? 'bg-stillage-blue text-surface-white'
                    : 'bg-steel-100 text-brand-navy hover:bg-steel-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {previewLoading || !previewData ? (
            <div className="py-12 text-center font-mono text-xs text-steel-600">
              Rendering preview...
            </div>
          ) : previewTab === 'slack' ? (
            <pre className="bg-brand-navy text-steel-100 p-4 rounded text-[11px] font-mono overflow-auto max-h-[60vh]">
              {JSON.stringify(previewData.slackPayload, null, 2)}
            </pre>
          ) : (
            <div className="space-y-3">
              <div className="font-mono text-xs bg-steel-50 border border-steel-200 rounded px-3 py-2">
                <strong>Subject:</strong>{' '}
                {previewTab === 'adminEmail'
                  ? previewData.adminEmail.subject
                  : previewData.customerEmail.subject}
              </div>
              <iframe
                title="Rendered email preview"
                sandbox=""
                srcDoc={
                  previewTab === 'adminEmail'
                    ? previewData.adminEmail.html
                    : previewData.customerEmail.html
                }
                className="w-full h-[55vh] border border-steel-200 rounded bg-white"
              />
            </div>
          )}

          <div className="flex justify-end pt-2 border-t border-steel-200">
            <form method="dialog">
              <button
                type="submit"
                className="px-4 py-2 rounded bg-brand-navy text-surface-white font-display font-bold text-xs uppercase tracking-wider"
              >
                Close
              </button>
            </form>
          </div>
        </div>
      </dialog>
    </div>
  );
}
