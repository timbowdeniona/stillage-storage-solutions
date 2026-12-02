import React from 'react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { AdminOrdersDashboard } from '@/components/AdminOrdersDashboard';
import { serializeAdminOrder } from '@/lib/orderLifecycleSync';
import { getNotificationChannelStatus } from '@/lib/orderNotifications';
import {
  computeAdminOrderQueueSummary,
  listAllOrders,
} from '@/lib/repository';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Orders & Workshop Fulfilment Hub',
  description:
    'Admin order queue, Slack & email notifications, Wrexham workshop fabrication tracking, and HGV pallet dispatch management.',
  robots: {
    index: false,
    follow: false,
  },
};

interface AdminOrdersPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AdminOrdersPage({ searchParams }: AdminOrdersPageProps) {
  const [resolvedSearchParams, session] = await Promise.all([searchParams, auth()]);

  if (!session?.user) {
    redirect('/login?callbackUrl=/admin/orders');
  }

  if (session.user.role !== 'admin') {
    redirect('/account?notice=admin_required');
  }

  const allOrders = await listAllOrders();
  const counts = computeAdminOrderQueueSummary(allOrders);
  const channels = getNotificationChannelStatus();
  const refParam = resolvedSearchParams?.ref;
  const initialSelectedRef =
    typeof refParam === 'string'
      ? refParam
      : Array.isArray(refParam)
        ? refParam[0]
        : null;

  return (
    <AdminOrdersDashboard
      initialOrders={allOrders.map(serializeAdminOrder)}
      initialCounts={counts}
      initialChannels={channels}
      initialSelectedRef={initialSelectedRef}
      adminEmail={session.user.email || ''}
      adminName={session.user.name || 'Administrator'}
    />
  );
}
