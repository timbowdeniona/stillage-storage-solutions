import React from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { auth } from '@/auth';
import { AdminOrderPrintSheet } from '@/components/AdminOrderPrintSheet';
import { serializeAdminOrder } from '@/lib/orderLifecycleSync';
import { getOrderByReference } from '@/lib/repository';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Print Job Sheet / Delivery Note',
  robots: {
    index: false,
    follow: false,
  },
};

interface PrintOrderPageProps {
  params: Promise<{ orderReference: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PrintOrderPage({
  params,
  searchParams,
}: PrintOrderPageProps) {
  const [{ orderReference }, resolvedSearchParams, session] = await Promise.all([
    params,
    searchParams,
    auth(),
  ]);

  const decodedRef = decodeURIComponent(orderReference).trim();

  if (!session?.user) {
    redirect(
      `/login?callbackUrl=${encodeURIComponent(
        `/admin/orders/${encodeURIComponent(decodedRef)}/print`
      )}`
    );
  }

  if (session.user.role !== 'admin') {
    redirect('/account?notice=admin_required');
  }

  const order = await getOrderByReference(decodedRef);
  if (!order) {
    notFound();
  }

  const docParam = resolvedSearchParams?.doc;
  const docValue =
    typeof docParam === 'string'
      ? docParam
      : Array.isArray(docParam)
        ? docParam[0]
        : 'jobsheet';
  const initialDoc = docValue === 'delivery' ? 'delivery' : 'jobsheet';

  return (
    <AdminOrderPrintSheet
      order={serializeAdminOrder(order)}
      initialDoc={initialDoc}
    />
  );
}
