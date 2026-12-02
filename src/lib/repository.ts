import { desc, eq, gte, or, sql, type SQL } from 'drizzle-orm';
import { getDb, type AppDatabase } from '../../db';
import {
  analyticsEvents,
  orders,
  users,
  type AnalyticsEventRecord,
  type FulfilmentStatus,
  type OrderFulfilmentEvent,
  type OrderItemRecord,
  type OrderNotificationRecord,
  type OrderRecord,
  type OrderShippingAddress,
  type UserRecord,
} from '../../db/schema';
import {
  deduplicateFulfilmentEvents,
  deduplicateNotificationRecords,
  deriveDefaultFulfilmentStatus,
  deriveLegacyOrderStatus,
  estimatePalletCount,
  isOrderNeedsAction,
  normalizeFulfilmentStatus,
} from './orderFulfilment';
import {
  buildSeedAnalyticsEvents,
  buildSeedOrders,
  buildSeedUsers,
} from './seedAccountsData';

export interface UpsertUserOnSignInInput {
  email: string;
  name?: string | null;
  image?: string | null;
  role: string;
  provider?: string | null;
}

export interface UpdateUserProfileInput {
  companyName?: string | null;
  phone?: string | null;
  defaultPostcode?: string | null;
  defaultTailLift?: boolean;
}

export interface CreateOrderInput {
  orderReference: string;
  userId?: number | null;
  customerEmail: string;
  companyName?: string | null;
  purchaseOrderNumber?: string | null;
  paymentMode: string;
  status?: string;
  stripeSessionId?: string | null;
  stripeInvoiceId?: string | null;
  invoiceNumber?: string | null;
  hostedInvoiceUrl?: string | null;
  invoicePdfUrl?: string | null;
  itemsJson: OrderItemRecord[];
  totalUnits: number;
  subtotalExVatPence: number;
  deliveryExVatPence?: number;
  vatPence?: number;
  totalIncVatPence: number;
  postcode: string;
  deliveryZone?: string | null;
  requiresTailLift?: boolean;
  contactName?: string | null;
  contactPhone?: string | null;
  shippingAddressJson?: OrderShippingAddress | null;
  deliveryNotes?: string | null;
  palletCount?: number;
  fulfilmentStatus?: FulfilmentStatus;
  carrierName?: string | null;
  consignmentNumber?: string | null;
  trackingUrl?: string | null;
  estimatedDeliveryDate?: string | null;
  internalNotes?: string | null;
  adminAcknowledgedAt?: Date | null;
  fulfilmentEventsJson?: OrderFulfilmentEvent[];
  notificationsJson?: OrderNotificationRecord[];
  createdAt?: Date;
}

export interface OrderStatusPatch {
  customerEmail?: string | null;
  companyName?: string | null;
  purchaseOrderNumber?: string | null;
  stripeInvoiceId?: string | null;
  invoiceNumber?: string | null;
  hostedInvoiceUrl?: string | null;
  invoicePdfUrl?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  shippingAddressJson?: OrderShippingAddress | null;
  deliveryNotes?: string | null;
  fulfilmentStatus?: FulfilmentStatus;
  appendEvent?: Omit<OrderFulfilmentEvent, 'id' | 'timestamp'> & {
    id?: string;
    timestamp?: string;
  };
}

export interface UpdateOrderFulfilmentInput {
  actorEmail: string;
  fulfilmentStatus?: FulfilmentStatus;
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
}

export interface AdminOrderQueueSummary {
  needsActionCount: number;
  awaitingPaymentCount: number;
  workshopCount: number;
  readyForDispatchCount: number;
  dispatchedCount: number;
  deliveredCount: number;
  onHoldCount: number;
  totalCount: number;
}

export interface CustomerCountsResult {
  totalCustomers: number;
  newCustomersInPeriod: number;
  activeCustomersInPeriod: number;
  totalAdmins: number;
}

export interface InsertAnalyticsEventInput {
  eventName: string;
  userId?: number | null;
  sessionId?: string | null;
  sku?: string | null;
  productTitle?: string | null;
  optionType?: string | null;
  optionValue?: string | null;
  quantity?: number | null;
  discountPercentage?: number | null;
  totalExVatPence?: number | null;
  paymentMethod?: string | null;
  contactMethod?: string | null;
  searchQuery?: string | null;
  path?: string | null;
  createdAt?: Date;
}

interface InMemoryStore {
  users: UserRecord[];
  orders: OrderRecord[];
  analyticsEvents: AnalyticsEventRecord[];
  nextUserId: number;
  nextOrderId: number;
  nextEventId: number;
}

const globalForRepo = globalThis as unknown as {
  __sssMemoryStore?: InMemoryStore;
  __sssDbFallbackWarned?: boolean;
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function getMemoryStore(): InMemoryStore {
  if (!globalForRepo.__sssMemoryStore) {
    const now = new Date();
    const seededUsers = buildSeedUsers(now);
    const seededOrders = buildSeedOrders(now);
    const seededEvents = buildSeedAnalyticsEvents(now);

    globalForRepo.__sssMemoryStore = {
      users: seededUsers,
      orders: seededOrders,
      analyticsEvents: seededEvents,
      nextUserId: seededUsers.reduce((max, u) => Math.max(max, u.id), 0) + 1,
      nextOrderId: seededOrders.reduce((max, o) => Math.max(max, o.id), 0) + 1,
      nextEventId: seededEvents.reduce((max, e) => Math.max(max, e.id), 0) + 1,
    };
  }
  return globalForRepo.__sssMemoryStore;
}

function warnDbFallbackOnce(operationName: string, err: unknown): void {
  if (globalForRepo.__sssDbFallbackWarned) return;
  globalForRepo.__sssDbFallbackWarned = true;
  const details = err instanceof Error ? err.message : String(err);
  console.warn(
    `[repository] Database unavailable or not migrated yet during "${operationName}"; falling back to seeded in-memory store. (${details})`
  );
}

async function withDbFallback<T>(
  operationName: string,
  dbOperation: (db: AppDatabase) => Promise<T>,
  memoryOperation: () => T | Promise<T>
): Promise<T> {
  const db = getDb();
  if (!db) {
    return await memoryOperation();
  }

  try {
    return await dbOperation(db);
  } catch (err) {
    warnDbFallbackOnce(operationName, err);
    return await memoryOperation();
  }
}

function sortOrdersNewestFirst(rows: OrderRecord[]): OrderRecord[] {
  return [...rows].sort((a, b) => {
    const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
    return timeDiff !== 0 ? timeDiff : b.id - a.id;
  });
}

function sortEventsNewestFirst(rows: AnalyticsEventRecord[]): AnalyticsEventRecord[] {
  return [...rows].sort((a, b) => {
    const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
    return timeDiff !== 0 ? timeDiff : b.id - a.id;
  });
}

function buildFulfilmentEvent(
  event: Omit<OrderFulfilmentEvent, 'id' | 'timestamp'> & {
    id?: string;
    timestamp?: string;
  },
  now: Date
): OrderFulfilmentEvent {
  return {
    id:
      event.id ||
      `evt-${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: event.timestamp || now.toISOString(),
    actorEmail: event.actorEmail,
    action: event.action,
    fromStatus: event.fromStatus ?? null,
    toStatus: event.toStatus ?? null,
    note: event.note ?? null,
  };
}

function buildOrderPatchFields(
  status: string,
  now: Date,
  patch?: OrderStatusPatch
): Partial<OrderRecord> {
  const updateFields: Partial<OrderRecord> = {
    status,
    updatedAt: now,
  };

  if (patch) {
    if (patch.customerEmail !== undefined && patch.customerEmail !== null) {
      const normalized = normalizeEmail(patch.customerEmail);
      if (normalized) {
        updateFields.customerEmail = normalized;
      }
    }
    if (patch.companyName !== undefined) updateFields.companyName = patch.companyName;
    if (patch.purchaseOrderNumber !== undefined) {
      updateFields.purchaseOrderNumber = patch.purchaseOrderNumber;
    }
    if (patch.stripeInvoiceId !== undefined) updateFields.stripeInvoiceId = patch.stripeInvoiceId;
    if (patch.invoiceNumber !== undefined) updateFields.invoiceNumber = patch.invoiceNumber;
    if (patch.hostedInvoiceUrl !== undefined) updateFields.hostedInvoiceUrl = patch.hostedInvoiceUrl;
    if (patch.invoicePdfUrl !== undefined) updateFields.invoicePdfUrl = patch.invoicePdfUrl;
    if (patch.contactName !== undefined) updateFields.contactName = patch.contactName;
    if (patch.contactPhone !== undefined) updateFields.contactPhone = patch.contactPhone;
    if (patch.shippingAddressJson !== undefined) {
      updateFields.shippingAddressJson = patch.shippingAddressJson;
    }
    if (patch.deliveryNotes !== undefined) updateFields.deliveryNotes = patch.deliveryNotes;
    if (patch.fulfilmentStatus !== undefined) {
      updateFields.fulfilmentStatus = patch.fulfilmentStatus;
    }
  }

  return updateFields;
}

function applyPatchToOrderRecord(
  existing: OrderRecord,
  status: string,
  now: Date,
  patch?: OrderStatusPatch
): Partial<OrderRecord> {
  const fields = buildOrderPatchFields(status, now, patch);

  // Preserve forward progress if order was already dispatched/delivered
  const existingStatus = existing.status.toLowerCase();
  if (
    status === 'paid' &&
    (existingStatus === 'dispatched' || existingStatus === 'delivered')
  ) {
    fields.status = existing.status;
  }

  if (patch?.fulfilmentStatus) {
    const existingFulfilment = normalizeFulfilmentStatus(existing.fulfilmentStatus);
    if (
      existingFulfilment &&
      existingFulfilment !== 'awaiting_payment' &&
      patch.fulfilmentStatus === 'queued_workshop'
    ) {
      fields.fulfilmentStatus = existingFulfilment;
    }
  }

  if (patch?.appendEvent) {
    const currentEvents = deduplicateFulfilmentEvents(
      Array.isArray(existing.fulfilmentEventsJson) ? existing.fulfilmentEventsJson : []
    );
    const alreadyRecorded = currentEvents.some(
      (evt) => evt.action.trim() === patch.appendEvent!.action.trim()
    );
    fields.fulfilmentEventsJson = alreadyRecorded
      ? currentEvents
      : [...currentEvents, buildFulfilmentEvent(patch.appendEvent, now)];
  }

  return fields;
}

export async function upsertUserOnSignIn(input: UpsertUserOnSignInInput): Promise<UserRecord> {
  const email = normalizeEmail(input.email);
  const role = input.role || 'customer';
  const now = new Date();

  return withDbFallback(
    'upsertUserOnSignIn',
    async (db) => {
      const [row] = await db
        .insert(users)
        .values({
          email,
          name: input.name ?? null,
          image: input.image ?? null,
          role,
          provider: input.provider ?? null,
          lastLoginAt: now,
        })
        .onConflictDoUpdate({
          target: users.email,
          set: {
            name:
              input.name !== undefined && input.name !== null
                ? input.name
                : sql`${users.name}`,
            image:
              input.image !== undefined && input.image !== null
                ? input.image
                : sql`${users.image}`,
            role,
            provider:
              input.provider !== undefined && input.provider !== null
                ? input.provider
                : sql`${users.provider}`,
            lastLoginAt: now,
          },
        })
        .returning();
      return row;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.users.find((u) => normalizeEmail(u.email) === email);
      if (existing) {
        if (input.name !== undefined && input.name !== null) existing.name = input.name;
        if (input.image !== undefined && input.image !== null) existing.image = input.image;
        if (input.provider !== undefined && input.provider !== null) {
          existing.provider = input.provider;
        }
        existing.role = role;
        existing.lastLoginAt = now;
        return { ...existing };
      }

      const created: UserRecord = {
        id: store.nextUserId++,
        email,
        name: input.name ?? null,
        image: input.image ?? null,
        role,
        provider: input.provider ?? null,
        companyName: null,
        phone: null,
        defaultPostcode: null,
        defaultTailLift: false,
        createdAt: now,
        lastLoginAt: now,
      };
      store.users.push(created);
      return { ...created };
    }
  );
}

export async function getUserByEmail(email: string): Promise<UserRecord | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  return withDbFallback(
    'getUserByEmail',
    async (db) => {
      const rows = await db
        .select()
        .from(users)
        .where(eq(sql`lower(${users.email})`, normalized))
        .limit(1);
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const found = store.users.find((u) => normalizeEmail(u.email) === normalized);
      return found ? { ...found } : null;
    }
  );
}

export async function updateUserProfile(
  email: string,
  patch: UpdateUserProfileInput
): Promise<UserRecord | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  const updateSet: Partial<UserRecord> = {};
  if (patch.companyName !== undefined) {
    updateSet.companyName = patch.companyName ? patch.companyName.trim() : null;
  }
  if (patch.phone !== undefined) {
    updateSet.phone = patch.phone ? patch.phone.trim() : null;
  }
  if (patch.defaultPostcode !== undefined) {
    updateSet.defaultPostcode = patch.defaultPostcode
      ? patch.defaultPostcode.trim().toUpperCase()
      : null;
  }
  if (patch.defaultTailLift !== undefined) {
    updateSet.defaultTailLift = Boolean(patch.defaultTailLift);
  }

  if (Object.keys(updateSet).length === 0) {
    return getUserByEmail(normalized);
  }

  return withDbFallback(
    'updateUserProfile',
    async (db) => {
      const rows = await db
        .update(users)
        .set(updateSet)
        .where(eq(sql`lower(${users.email})`, normalized))
        .returning();
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.users.find((u) => normalizeEmail(u.email) === normalized);
      if (!existing) return null;
      Object.assign(existing, updateSet);
      return { ...existing };
    }
  );
}

export async function createOrder(input: CreateOrderInput): Promise<OrderRecord> {
  const normalizedEmail = normalizeEmail(input.customerEmail);
  const normalizedPostcode = input.postcode.trim().toUpperCase();
  const now = new Date();
  const createdAt = input.createdAt ?? now;
  const resolvedStatus = input.status ?? 'pending';
  const resolvedFulfilmentStatus =
    input.fulfilmentStatus ?? deriveDefaultFulfilmentStatus(input.paymentMode, resolvedStatus);

  let resolvedUserId = input.userId ?? null;
  if (input.userId === undefined && normalizedEmail) {
    const matchedUser = await getUserByEmail(normalizedEmail);
    resolvedUserId = matchedUser?.id ?? null;
  }

  const values = {
    orderReference: input.orderReference.trim(),
    userId: resolvedUserId,
    customerEmail: normalizedEmail,
    companyName: input.companyName ?? null,
    purchaseOrderNumber: input.purchaseOrderNumber ?? null,
    paymentMode: input.paymentMode,
    status: resolvedStatus,
    stripeSessionId: input.stripeSessionId ?? null,
    stripeInvoiceId: input.stripeInvoiceId ?? null,
    invoiceNumber: input.invoiceNumber ?? null,
    hostedInvoiceUrl: input.hostedInvoiceUrl ?? null,
    invoicePdfUrl: input.invoicePdfUrl ?? null,
    itemsJson: input.itemsJson,
    totalUnits: input.totalUnits,
    subtotalExVatPence: input.subtotalExVatPence,
    deliveryExVatPence: input.deliveryExVatPence ?? 0,
    vatPence: input.vatPence ?? 0,
    totalIncVatPence: input.totalIncVatPence,
    postcode: normalizedPostcode,
    deliveryZone: input.deliveryZone ?? null,
    requiresTailLift: Boolean(input.requiresTailLift),
    contactName: input.contactName ?? null,
    contactPhone: input.contactPhone ?? null,
    shippingAddressJson: input.shippingAddressJson ?? null,
    deliveryNotes: input.deliveryNotes ?? null,
    palletCount: input.palletCount ?? estimatePalletCount(input.totalUnits),
    fulfilmentStatus: resolvedFulfilmentStatus,
    carrierName: input.carrierName ?? null,
    consignmentNumber: input.consignmentNumber ?? null,
    trackingUrl: input.trackingUrl ?? null,
    estimatedDeliveryDate: input.estimatedDeliveryDate ?? null,
    dispatchedAt:
      resolvedFulfilmentStatus === 'dispatched' || resolvedFulfilmentStatus === 'delivered'
        ? createdAt
        : null,
    deliveredAt: resolvedFulfilmentStatus === 'delivered' ? createdAt : null,
    internalNotes: input.internalNotes ?? null,
    adminAcknowledgedAt: input.adminAcknowledgedAt ?? null,
    adminNotifiedAt: null,
    customerConfirmedAt: null,
    dispatchNotifiedAt: null,
    fulfilmentEventsJson: input.fulfilmentEventsJson ?? [],
    notificationsJson: input.notificationsJson ?? [],
    createdAt,
    updatedAt: now,
  };

  return withDbFallback(
    'createOrder',
    async (db) => {
      const [row] = await db
        .insert(orders)
        .values(values)
        .onConflictDoUpdate({
          target: orders.orderReference,
          set: {
            userId: values.userId,
            customerEmail: values.customerEmail,
            companyName: values.companyName,
            purchaseOrderNumber: values.purchaseOrderNumber,
            paymentMode: values.paymentMode,
            status: values.status,
            stripeSessionId: values.stripeSessionId,
            stripeInvoiceId: values.stripeInvoiceId,
            invoiceNumber: values.invoiceNumber,
            hostedInvoiceUrl: values.hostedInvoiceUrl,
            invoicePdfUrl: values.invoicePdfUrl,
            itemsJson: values.itemsJson,
            totalUnits: values.totalUnits,
            subtotalExVatPence: values.subtotalExVatPence,
            deliveryExVatPence: values.deliveryExVatPence,
            vatPence: values.vatPence,
            totalIncVatPence: values.totalIncVatPence,
            postcode: values.postcode,
            deliveryZone: values.deliveryZone,
            requiresTailLift: values.requiresTailLift,
            contactName: values.contactName,
            contactPhone: values.contactPhone,
            shippingAddressJson: values.shippingAddressJson,
            deliveryNotes: values.deliveryNotes,
            palletCount: values.palletCount,
            updatedAt: now,
          },
        })
        .returning();
      return row;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.orders.find((o) => o.orderReference === values.orderReference);
      if (existing) {
        Object.assign(existing, {
          ...values,
          fulfilmentStatus: existing.fulfilmentStatus || values.fulfilmentStatus,
          fulfilmentEventsJson:
            existing.fulfilmentEventsJson?.length > 0
              ? existing.fulfilmentEventsJson
              : values.fulfilmentEventsJson,
          notificationsJson:
            existing.notificationsJson?.length > 0
              ? existing.notificationsJson
              : values.notificationsJson,
          createdAt: existing.createdAt,
          updatedAt: now,
        });
        return { ...existing };
      }

      const created: OrderRecord = {
        id: store.nextOrderId++,
        ...values,
      };
      store.orders.push(created);
      return { ...created };
    }
  );
}

export async function getOrderByReference(orderReference: string): Promise<OrderRecord | null> {
  const ref = orderReference.trim();
  if (!ref) return null;

  return withDbFallback(
    'getOrderByReference',
    async (db) => {
      const rows = await db
        .select()
        .from(orders)
        .where(eq(orders.orderReference, ref))
        .limit(1);
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const found = store.orders.find((o) => o.orderReference === ref);
      return found ? { ...found } : null;
    }
  );
}

export async function updateOrderStatusByStripeSession(
  stripeSessionId: string,
  status: string,
  patch?: OrderStatusPatch
): Promise<OrderRecord | null> {
  const sessionId = stripeSessionId.trim();
  if (!sessionId) return null;

  const now = new Date();

  return withDbFallback(
    'updateOrderStatusByStripeSession',
    async (db) => {
      const existingRows = await db
        .select()
        .from(orders)
        .where(eq(orders.stripeSessionId, sessionId))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return null;

      const updateFields = applyPatchToOrderRecord(existing, status, now, patch);
      const rows = await db
        .update(orders)
        .set(updateFields)
        .where(eq(orders.id, existing.id))
        .returning();
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.orders.find((o) => o.stripeSessionId === sessionId);
      if (!existing) return null;
      const updateFields = applyPatchToOrderRecord(existing, status, now, patch);
      Object.assign(existing, updateFields);
      return { ...existing };
    }
  );
}

export async function updateOrderStatusByStripeInvoice(
  stripeInvoiceId: string,
  status: string,
  patch?: OrderStatusPatch
): Promise<OrderRecord | null> {
  const invoiceId = stripeInvoiceId.trim();
  if (!invoiceId) return null;

  const now = new Date();

  return withDbFallback(
    'updateOrderStatusByStripeInvoice',
    async (db) => {
      const existingRows = await db
        .select()
        .from(orders)
        .where(eq(orders.stripeInvoiceId, invoiceId))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return null;

      const updateFields = applyPatchToOrderRecord(existing, status, now, patch);
      const rows = await db
        .update(orders)
        .set(updateFields)
        .where(eq(orders.id, existing.id))
        .returning();
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.orders.find((o) => o.stripeInvoiceId === invoiceId);
      if (!existing) return null;
      const updateFields = applyPatchToOrderRecord(existing, status, now, patch);
      Object.assign(existing, updateFields);
      return { ...existing };
    }
  );
}

function computeFulfilmentUpdateFields(
  existing: OrderRecord,
  input: UpdateOrderFulfilmentInput,
  now: Date
): Partial<OrderRecord> {
  const currentFulfilment =
    normalizeFulfilmentStatus(existing.fulfilmentStatus) ??
    deriveDefaultFulfilmentStatus(existing.paymentMode, existing.status);

  let nextFulfilment = input.fulfilmentStatus ?? currentFulfilment;
  let nextStatus = existing.status;

  if (input.markPaid) {
    const normalizedCurrent = existing.status.trim().toLowerCase();
    nextStatus =
      normalizedCurrent === 'dispatched' || normalizedCurrent === 'delivered'
        ? existing.status
        : 'paid';
    if (!input.fulfilmentStatus && currentFulfilment === 'awaiting_payment') {
      nextFulfilment = 'queued_workshop';
    }
  }

  if (input.fulfilmentStatus) {
    nextStatus = deriveLegacyOrderStatus(nextStatus, nextFulfilment);
  }

  const updateFields: Partial<OrderRecord> = {
    status: nextStatus,
    fulfilmentStatus: nextFulfilment,
    updatedAt: now,
  };

  if (input.acknowledge || input.fulfilmentStatus || input.markPaid) {
    if (!existing.adminAcknowledgedAt) {
      updateFields.adminAcknowledgedAt = now;
    }
  }

  if (nextFulfilment === 'dispatched' && !existing.dispatchedAt) {
    updateFields.dispatchedAt = now;
  }
  if (nextFulfilment === 'delivered' && !existing.deliveredAt) {
    updateFields.deliveredAt = now;
    if (!existing.dispatchedAt) {
      updateFields.dispatchedAt = now;
    }
  }

  if (input.carrierName !== undefined) {
    updateFields.carrierName = input.carrierName ? input.carrierName.trim() : null;
  }
  if (input.consignmentNumber !== undefined) {
    updateFields.consignmentNumber = input.consignmentNumber
      ? input.consignmentNumber.trim()
      : null;
  }
  if (input.trackingUrl !== undefined) {
    updateFields.trackingUrl = input.trackingUrl ? input.trackingUrl.trim() : null;
  }
  if (input.estimatedDeliveryDate !== undefined) {
    updateFields.estimatedDeliveryDate = input.estimatedDeliveryDate
      ? input.estimatedDeliveryDate.trim()
      : null;
  }
  if (input.internalNotes !== undefined) {
    updateFields.internalNotes = input.internalNotes ? input.internalNotes.trim() : null;
  }
  if (input.deliveryNotes !== undefined) {
    updateFields.deliveryNotes = input.deliveryNotes ? input.deliveryNotes.trim() : null;
  }
  if (input.contactName !== undefined) {
    updateFields.contactName = input.contactName ? input.contactName.trim() : null;
  }
  if (input.contactPhone !== undefined) {
    updateFields.contactPhone = input.contactPhone ? input.contactPhone.trim() : null;
  }
  if (input.shippingAddressJson !== undefined) {
    updateFields.shippingAddressJson = input.shippingAddressJson;
    if (input.shippingAddressJson?.postalCode?.trim()) {
      updateFields.postcode = input.shippingAddressJson.postalCode.trim().toUpperCase();
    }
  }

  const existingEvents = Array.isArray(existing.fulfilmentEventsJson)
    ? existing.fulfilmentEventsJson
    : [];
  const nextEvents = [...existingEvents];

  if (input.markPaid) {
    nextEvents.push(
      buildFulfilmentEvent(
        {
          actorEmail: input.actorEmail,
          action: '30-Day B2B Proforma marked Paid (BACS / Manual Settlement)',
          fromStatus: currentFulfilment,
          toStatus: nextFulfilment,
          note: input.note ?? null,
        },
        now
      )
    );
  } else if (nextFulfilment !== currentFulfilment) {
    nextEvents.push(
      buildFulfilmentEvent(
        {
          actorEmail: input.actorEmail,
          action: `Stage updated to ${nextFulfilment}`,
          fromStatus: currentFulfilment,
          toStatus: nextFulfilment,
          note: input.note ?? null,
        },
        now
      )
    );
  } else if (input.acknowledge && !existing.adminAcknowledgedAt) {
    nextEvents.push(
      buildFulfilmentEvent(
        {
          actorEmail: input.actorEmail,
          action: 'Order acknowledged by Admin',
          fromStatus: currentFulfilment,
          toStatus: nextFulfilment,
          note: input.note ?? null,
        },
        now
      )
    );
  } else if (
    input.carrierName !== undefined ||
    input.consignmentNumber !== undefined ||
    input.internalNotes !== undefined ||
    input.note
  ) {
    nextEvents.push(
      buildFulfilmentEvent(
        {
          actorEmail: input.actorEmail,
          action: 'Fulfilment & freight details updated',
          fromStatus: currentFulfilment,
          toStatus: nextFulfilment,
          note:
            input.note ||
            (input.consignmentNumber ? `Consignment: ${input.consignmentNumber}` : null),
        },
        now
      )
    );
  }

  updateFields.fulfilmentEventsJson = nextEvents;
  return updateFields;
}

export async function updateOrderFulfilment(
  orderReference: string,
  input: UpdateOrderFulfilmentInput
): Promise<OrderRecord | null> {
  const ref = orderReference.trim();
  if (!ref) return null;
  const now = new Date();

  return withDbFallback(
    'updateOrderFulfilment',
    async (db) => {
      const existingRows = await db
        .select()
        .from(orders)
        .where(eq(orders.orderReference, ref))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return null;

      const fields = computeFulfilmentUpdateFields(existing, input, now);
      const rows = await db
        .update(orders)
        .set(fields)
        .where(eq(orders.id, existing.id))
        .returning();
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.orders.find((o) => o.orderReference === ref);
      if (!existing) return null;
      const fields = computeFulfilmentUpdateFields(existing, input, now);
      Object.assign(existing, fields);
      return { ...existing };
    }
  );
}

export async function appendOrderNotifications(
  orderReference: string,
  records: OrderNotificationRecord[],
  timestamps?: {
    adminNotifiedAt?: Date;
    customerConfirmedAt?: Date;
    dispatchNotifiedAt?: Date;
  }
): Promise<OrderRecord | null> {
  const ref = orderReference.trim();
  if (!ref) return null;
  if (records.length === 0 && !timestamps) {
    return getOrderByReference(ref);
  }

  const now = new Date();

  return withDbFallback(
    'appendOrderNotifications',
    async (db) => {
      const existingRows = await db
        .select()
        .from(orders)
        .where(eq(orders.orderReference, ref))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return null;

      const currentLogs = Array.isArray(existing.notificationsJson)
        ? existing.notificationsJson
        : [];
      const updateSet: Partial<OrderRecord> = {
        notificationsJson: deduplicateNotificationRecords([...currentLogs, ...records]),
        updatedAt: now,
      };
      if (timestamps?.adminNotifiedAt && !existing.adminNotifiedAt) {
        updateSet.adminNotifiedAt = timestamps.adminNotifiedAt;
      }
      if (timestamps?.customerConfirmedAt && !existing.customerConfirmedAt) {
        updateSet.customerConfirmedAt = timestamps.customerConfirmedAt;
      }
      if (timestamps?.dispatchNotifiedAt) {
        updateSet.dispatchNotifiedAt = timestamps.dispatchNotifiedAt;
      }

      const rows = await db
        .update(orders)
        .set(updateSet)
        .where(eq(orders.id, existing.id))
        .returning();
      return rows[0] ?? null;
    },
    () => {
      const store = getMemoryStore();
      const existing = store.orders.find((o) => o.orderReference === ref);
      if (!existing) return null;
      const currentLogs = Array.isArray(existing.notificationsJson)
        ? existing.notificationsJson
        : [];
      existing.notificationsJson = deduplicateNotificationRecords([
        ...currentLogs,
        ...records,
      ]);
      if (timestamps?.adminNotifiedAt && !existing.adminNotifiedAt) {
        existing.adminNotifiedAt = timestamps.adminNotifiedAt;
      }
      if (timestamps?.customerConfirmedAt && !existing.customerConfirmedAt) {
        existing.customerConfirmedAt = timestamps.customerConfirmedAt;
      }
      if (timestamps?.dispatchNotifiedAt) {
        existing.dispatchNotifiedAt = timestamps.dispatchNotifiedAt;
      }
      existing.updatedAt = now;
      return { ...existing };
    }
  );
}

export async function getOrdersForCustomer(params: {
  userId?: number | null;
  email?: string | null;
}): Promise<OrderRecord[]> {
  const validUserId =
    typeof params.userId === 'number' && Number.isFinite(params.userId)
      ? params.userId
      : null;
  const normalizedEmail = params.email ? normalizeEmail(params.email) : '';

  if (validUserId === null && !normalizedEmail) {
    return [];
  }

  return withDbFallback(
    'getOrdersForCustomer',
    async (db) => {
      const conditions: SQL[] = [];
      if (validUserId !== null) {
        conditions.push(eq(orders.userId, validUserId));
      }
      if (normalizedEmail) {
        conditions.push(eq(sql`lower(${orders.customerEmail})`, normalizedEmail));
      }

      const whereClause = conditions.length > 1 ? or(...conditions) : conditions[0];
      return db
        .select()
        .from(orders)
        .where(whereClause)
        .orderBy(desc(orders.createdAt), desc(orders.id));
    },
    () => {
      const store = getMemoryStore();
      const matches = store.orders.filter((order) => {
        const userIdMatches = validUserId !== null && order.userId === validUserId;
        const emailMatches =
          Boolean(normalizedEmail) && normalizeEmail(order.customerEmail) === normalizedEmail;
        return userIdMatches || emailMatches;
      });
      return sortOrdersNewestFirst(matches).map((order) => ({ ...order }));
    }
  );
}

export async function listAllOrders(): Promise<OrderRecord[]> {
  return withDbFallback(
    'listAllOrders',
    async (db) => {
      return db.select().from(orders).orderBy(desc(orders.createdAt), desc(orders.id));
    },
    () => {
      const store = getMemoryStore();
      return sortOrdersNewestFirst(store.orders).map((order) => ({ ...order }));
    }
  );
}

export function computeAdminOrderQueueSummary(rows: OrderRecord[]): AdminOrderQueueSummary {
  let needsActionCount = 0;
  let awaitingPaymentCount = 0;
  let workshopCount = 0;
  let readyForDispatchCount = 0;
  let dispatchedCount = 0;
  let deliveredCount = 0;
  let onHoldCount = 0;

  for (const order of rows) {
    if (isOrderNeedsAction(order)) {
      needsActionCount += 1;
    }
    const stage =
      normalizeFulfilmentStatus(order.fulfilmentStatus) ??
      deriveDefaultFulfilmentStatus(order.paymentMode, order.status);

    switch (stage) {
      case 'awaiting_payment':
        awaitingPaymentCount += 1;
        break;
      case 'queued_workshop':
      case 'in_fabrication':
        workshopCount += 1;
        break;
      case 'ready_for_dispatch':
        readyForDispatchCount += 1;
        break;
      case 'dispatched':
        dispatchedCount += 1;
        break;
      case 'delivered':
        deliveredCount += 1;
        break;
      case 'on_hold':
        onHoldCount += 1;
        break;
      default:
        break;
    }
  }

  return {
    needsActionCount,
    awaitingPaymentCount,
    workshopCount,
    readyForDispatchCount,
    dispatchedCount,
    deliveredCount,
    onHoldCount,
    totalCount: rows.length,
  };
}

export async function getAdminOrderQueueSummary(): Promise<AdminOrderQueueSummary> {
  const rows = await listAllOrders();
  return computeAdminOrderQueueSummary(rows);
}

export async function getCustomerCounts(since?: Date): Promise<CustomerCountsResult> {
  return withDbFallback(
    'getCustomerCounts',
    async (db) => {
      const rows = await db
        .select({
          role: users.role,
          createdAt: users.createdAt,
          lastLoginAt: users.lastLoginAt,
        })
        .from(users);

      return aggregateCustomerCounts(rows, since);
    },
    () => {
      const store = getMemoryStore();
      return aggregateCustomerCounts(store.users, since);
    }
  );
}

function aggregateCustomerCounts(
  rows: Array<{ role: string; createdAt: Date; lastLoginAt: Date }>,
  since?: Date
): CustomerCountsResult {
  let totalCustomers = 0;
  let newCustomersInPeriod = 0;
  let activeCustomersInPeriod = 0;
  let totalAdmins = 0;

  for (const row of rows) {
    if (row.role === 'admin') {
      totalAdmins += 1;
      continue;
    }

    totalCustomers += 1;
    if (!since || row.createdAt >= since) {
      newCustomersInPeriod += 1;
    }
    if (!since || row.lastLoginAt >= since) {
      activeCustomersInPeriod += 1;
    }
  }

  return {
    totalCustomers,
    newCustomersInPeriod,
    activeCustomersInPeriod,
    totalAdmins,
  };
}

export async function insertAnalyticsEvent(
  input: InsertAnalyticsEventInput
): Promise<AnalyticsEventRecord> {
  const createdAt = input.createdAt ?? new Date();
  const values = {
    eventName: input.eventName,
    userId: input.userId ?? null,
    sessionId: input.sessionId ?? null,
    sku: input.sku ?? null,
    productTitle: input.productTitle ?? null,
    optionType: input.optionType ?? null,
    optionValue: input.optionValue ?? null,
    quantity: input.quantity ?? null,
    discountPercentage: input.discountPercentage ?? null,
    totalExVatPence: input.totalExVatPence ?? null,
    paymentMethod: input.paymentMethod ?? null,
    contactMethod: input.contactMethod ?? null,
    searchQuery: input.searchQuery ?? null,
    path: input.path ?? null,
    createdAt,
  };

  return withDbFallback(
    'insertAnalyticsEvent',
    async (db) => {
      const [row] = await db.insert(analyticsEvents).values(values).returning();
      return row;
    },
    () => {
      const store = getMemoryStore();
      const created: AnalyticsEventRecord = {
        id: store.nextEventId++,
        ...values,
      };
      store.analyticsEvents.push(created);
      return { ...created };
    }
  );
}

export async function listAnalyticsEvents(since?: Date): Promise<AnalyticsEventRecord[]> {
  return withDbFallback(
    'listAnalyticsEvents',
    async (db) => {
      if (since) {
        return db
          .select()
          .from(analyticsEvents)
          .where(gte(analyticsEvents.createdAt, since))
          .orderBy(desc(analyticsEvents.createdAt), desc(analyticsEvents.id));
      }
      return db
        .select()
        .from(analyticsEvents)
        .orderBy(desc(analyticsEvents.createdAt), desc(analyticsEvents.id));
    },
    () => {
      const store = getMemoryStore();
      const filtered = since
        ? store.analyticsEvents.filter((event) => event.createdAt >= since)
        : store.analyticsEvents;
      return sortEventsNewestFirst(filtered).map((event) => ({ ...event }));
    }
  );
}
