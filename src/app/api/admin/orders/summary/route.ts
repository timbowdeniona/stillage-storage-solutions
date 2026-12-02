import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getNotificationChannelStatus } from '@/lib/orderNotifications';
import { getAdminOrderQueueSummary } from '@/lib/repository';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await auth();

  if (!session?.user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 });
  }

  const counts = await getAdminOrderQueueSummary();
  const channels = getNotificationChannelStatus();

  return NextResponse.json(
    { counts, channels },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
