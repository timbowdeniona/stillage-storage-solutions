import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateFulfilmentEvents,
  deduplicateNotificationRecords,
  deriveDefaultFulfilmentStatus,
  deriveLegacyOrderStatus,
  extractStripeSessionDeliveryDetails,
  isOrderNeedsAction,
  serializeFulfilmentManifestCsv,
} from '../src/lib/orderFulfilment.ts';
import {
  buildAdminOrderEmail,
  buildCustomerOrderEmail,
  buildSlackOrderPayload,
  dispatchOrderNotifications,
} from '../src/lib/orderNotifications.ts';

function makeSampleOrder(overrides = {}) {
  return {
    orderReference: 'SSS-SHT-1210-9001',
    customerEmail: 'buyer@midlands.co.uk',
    companyName: 'Midlands Pressings <Ltd>',
    purchaseOrderNumber: 'PO-9910',
    paymentMode: 'card',
    status: 'paid',
    hostedInvoiceUrl: 'https://invoice.stripe.com/i/test/123',
    invoicePdfUrl: 'https://invoice.stripe.com/i/test/123/pdf',
    invoiceNumber: 'INV-9001',
    itemsJson: [
      {
        sku: 'SSS-SHT-1210',
        title: 'Solid Sheet Steel Stillage',
        slug: 'solid-sheet-steel-stillage',
        quantity: 6,
        basePriceExVatPence: 22000,
        finishOption: 'galvanised',
        finishName: 'Hot-Dip Galvanised',
        mobilityOption: 'forklift-pockets',
        mobilityName: 'Forklift Pockets',
        discountedUnitExVatPence: 20900,
        lineSubtotalExVatPence: 125400,
      },
    ],
    totalUnits: 6,
    subtotalExVatPence: 125400,
    deliveryExVatPence: 9500,
    vatPence: 26980,
    totalIncVatPence: 161880,
    postcode: 'B46 1AB',
    deliveryZone: 'UK Zone A (Midlands)',
    requiresTailLift: true,
    contactName: 'Claire <script>alert(1)</script>',
    contactPhone: '0121 496 0321',
    shippingAddressJson: {
      recipientName: 'Claire Henderson',
      line1: '18 Forge Industrial Estate',
      line2: null,
      city: 'Birmingham',
      county: null,
      postalCode: 'B46 1AB',
      country: 'GB',
    },
    deliveryNotes: 'Deliver to Gate 3 before 15:00',
    palletCount: 2,
    fulfilmentStatus: 'queued_workshop',
    carrierName: 'Palletways UK',
    consignmentNumber: 'PW-88492014',
    trackingUrl: 'https://www.palletways.com/track',
    estimatedDeliveryDate: '2026-12-03',
    notificationsJson: [],
    createdAt: new Date('2026-11-30T10:00:00.000Z'),
    ...overrides,
  };
}

test('deriveDefaultFulfilmentStatus and deriveLegacyOrderStatus preserve analytics compatibility', () => {
  assert.equal(deriveDefaultFulfilmentStatus('card', 'paid'), 'queued_workshop');
  assert.equal(deriveDefaultFulfilmentStatus('b2b_proforma', 'invoiced'), 'awaiting_payment');
  assert.equal(deriveDefaultFulfilmentStatus('card', 'dispatched'), 'dispatched');

  // Moving to workshop or ready_for_dispatch keeps status='paid' so COMPLETED_ORDER_STATUSES matches
  assert.equal(deriveLegacyOrderStatus('paid', 'in_fabrication'), 'paid');
  assert.equal(deriveLegacyOrderStatus('paid', 'ready_for_dispatch'), 'paid');
  assert.equal(deriveLegacyOrderStatus('invoiced', 'in_fabrication'), 'invoiced');
  assert.equal(deriveLegacyOrderStatus('paid', 'dispatched'), 'dispatched');
  assert.equal(deriveLegacyOrderStatus('paid', 'delivered'), 'delivered');
  assert.equal(deriveLegacyOrderStatus('paid', 'cancelled'), 'cancelled');
});

test('isOrderNeedsAction flags unacknowledged paid or invoiced orders only', () => {
  assert.equal(
    isOrderNeedsAction({ status: 'paid', fulfilmentStatus: 'queued_workshop', adminAcknowledgedAt: null }),
    true
  );
  assert.equal(
    isOrderNeedsAction({ status: 'invoiced', fulfilmentStatus: 'awaiting_payment', adminAcknowledgedAt: null }),
    true
  );
  assert.equal(
    isOrderNeedsAction({
      status: 'paid',
      fulfilmentStatus: 'queued_workshop',
      adminAcknowledgedAt: new Date(),
    }),
    false
  );
  assert.equal(
    isOrderNeedsAction({ status: 'pending', fulfilmentStatus: 'awaiting_payment', adminAcknowledgedAt: null }),
    false
  );
  assert.equal(
    isOrderNeedsAction({ status: 'cancelled', fulfilmentStatus: 'cancelled', adminAcknowledgedAt: null }),
    false
  );
});

test('extractStripeSessionDeliveryDetails extracts shipping_details, collected_information, phone, and custom PO', () => {
  const details = extractStripeSessionDeliveryDetails({
    id: 'cs_test_1',
    customer_details: {
      email: 'Buyer@Example.co.uk ',
      name: 'Jane Buyer',
      phone: '+447700900123',
    },
    collected_information: {
      shipping_details: {
        name: 'Goods In Yard',
        address: {
          line1: 'Unit 2 Steel Way',
          line2: 'Dock Road',
          city: 'Sheffield',
          postal_code: 's9 2tn',
          country: 'GB',
        },
      },
    },
    custom_fields: [
      { key: 'purchase_order_ref', text: { value: 'PO-SHEFF-77' } },
    ],
    metadata: { postcode: 'S9 1AA' },
  });

  assert.equal(details.customerEmail, 'buyer@example.co.uk');
  assert.equal(details.contactName, 'Goods In Yard');
  assert.equal(details.contactPhone, '+447700900123');
  assert.equal(details.purchaseOrderNumber, 'PO-SHEFF-77');
  assert.deepEqual(details.shippingAddress, {
    recipientName: 'Goods In Yard',
    line1: 'Unit 2 Steel Way',
    line2: 'Dock Road',
    city: 'Sheffield',
    county: null,
    postalCode: 'S9 2TN',
    country: 'GB',
  });
});

test('buildSlackOrderPayload formats Block Kit header, build specs, tail-lift warning, and admin links', () => {
  const order = makeSampleOrder();
  const payload = buildSlackOrderPayload(
    order,
    'order_paid',
    'https://stillagestoragesolutions.co.uk'
  );

  const jsonStr = JSON.stringify(payload);
  assert.match(jsonStr, /New Paid Card Order — SSS-SHT-1210-9001/);
  assert.match(jsonStr, /TAIL-LIFT \+ PUMP TRUCK OFFLOADING REQUIRED/);
  assert.match(jsonStr, /6x SSS-SHT-1210/);
  assert.match(jsonStr, /Hot-Dip Galvanised/);
  assert.match(jsonStr, /Forklift Pockets/);
  assert.match(
    jsonStr,
    /https:\/\/stillagestoragesolutions\.co\.uk\/admin\/orders\?ref=SSS-SHT-1210-9001/
  );
  assert.match(
    jsonStr,
    /https:\/\/stillagestoragesolutions\.co\.uk\/admin\/orders\/SSS-SHT-1210-9001\/print\?doc=jobsheet/
  );
});

test('buildAdminOrderEmail and buildCustomerOrderEmail escape HTML and render dispatch details', () => {
  const order = makeSampleOrder();
  const adminEmail = buildAdminOrderEmail(order, 'order_paid', 'https://example.co.uk');
  assert.equal(adminEmail.html.includes('<script>alert(1)</script>'), false);
  assert.equal(adminEmail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  assert.equal(adminEmail.html.includes('Midlands Pressings &lt;Ltd&gt;'), true);

  const dispatchEmail = buildCustomerOrderEmail(
    order,
    'order_dispatched',
    'https://example.co.uk'
  );
  assert.match(dispatchEmail.subject, /HGV Pallet Dispatch Advice: SSS-SHT-1210-9001/);
  assert.match(dispatchEmail.html, /Palletways UK/);
  assert.match(dispatchEmail.html, /PW-88492014/);
  assert.match(dispatchEmail.html, /Track Consignment/);
});

test('dispatchOrderNotifications handles unconfigured dry-runs, mocked sends, idempotency, and fault isolation', async () => {
  const order = makeSampleOrder();

  // 1. Unconfigured env records skipped_unconfigured without throwing
  const dryRun = await dispatchOrderNotifications({
    order,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    includeCustomerEmail: true,
    env: {},
  });
  assert.equal(dryRun.recordsToAppend.length, 3);
  assert.equal(
    dryRun.recordsToAppend.every((r) => r.status === 'skipped_unconfigured'),
    true
  );

  // 2. Configured Slack + Resend sends HTTP requests and respects idempotency
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: 'resend_msg_1' }), { status: 200 });
  };

  const configuredEnv = {
    SLACK_ORDER_WEBHOOK_URL: 'https://hooks.slack.com/services/T123/B456/secret789',
    RESEND_API_KEY: 're_live_test_123456',
    ADMIN_NOTIFICATION_EMAILS: 'ops@stillage.co.uk',
  };

  const liveRun = await dispatchOrderNotifications({
    order,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    includeCustomerEmail: true,
    env: configuredEnv,
    fetchImpl: okFetch,
  });

  assert.equal(calls.length, 3); // 1 Slack + 1 Admin email + 1 Customer email
  assert.equal(liveRun.adminNotified, true);
  assert.equal(liveRun.customerNotified, true);
  assert.equal(
    liveRun.recordsToAppend.every((r) => r.status === 'sent'),
    true
  );

  // Repeat call with persisted recordsToAppend must make zero duplicate requests
  const repeatOrder = makeSampleOrder({ notificationsJson: liveRun.recordsToAppend });
  const repeatCalls = [];
  const repeatRun = await dispatchOrderNotifications({
    order: repeatOrder,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    includeCustomerEmail: true,
    env: configuredEnv,
    fetchImpl: async (url, init) => {
      repeatCalls.push({ url, init });
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(repeatCalls.length, 0);
  assert.equal(repeatRun.recordsToAppend.length, 0);

  // forceResend overrides idempotency
  const resendCalls = [];
  const forcedRun = await dispatchOrderNotifications({
    order: repeatOrder,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    channels: ['slack'],
    forceResend: true,
    env: configuredEnv,
    fetchImpl: async (url, init) => {
      resendCalls.push({ url, init });
      return new Response('ok', { status: 200 });
    },
  });
  assert.equal(resendCalls.length, 1);
  assert.equal(forcedRun.recordsToAppend[0].status, 'sent');

  // 3. Fault isolation: Slack HTTP 500 does not block Resend email
  const partialFailRun = await dispatchOrderNotifications({
    order,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    includeCustomerEmail: false,
    env: configuredEnv,
    fetchImpl: async (url) => {
      if (String(url).includes('hooks.slack.com')) {
        return new Response('channel_not_found', { status: 500 });
      }
      return new Response(JSON.stringify({ id: 'resend_ok_2' }), { status: 200 });
    },
  });
  const slackRec = partialFailRun.recordsToAppend.find((r) => r.channel === 'slack');
  const emailRec = partialFailRun.recordsToAppend.find((r) => r.channel === 'email');
  assert.equal(slackRec?.status, 'failed');
  assert.equal(emailRec?.status, 'sent');
});

test('dispatchOrderNotifications supports SLACK_BOT_TOKEN + SLACK_ORDER_CHANNEL via chat.postMessage', async () => {
  const order = makeSampleOrder();
  const botEnv = {
    SLACK_BOT_TOKEN: 'xoxb-test-token-12345',
    SLACK_ORDER_CHANNEL: '#stillage-orders',
  };

  const botCalls = [];
  const okBotRun = await dispatchOrderNotifications({
    order,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    channels: ['slack'],
    env: botEnv,
    fetchImpl: async (url, init) => {
      botCalls.push({ url, init });
      return new Response(JSON.stringify({ ok: true, ts: '1700000000.000100' }), {
        status: 200,
      });
    },
  });

  assert.equal(botCalls.length, 1);
  assert.equal(botCalls[0].url, 'https://slack.com/api/chat.postMessage');
  assert.equal(botCalls[0].init.headers.Authorization, 'Bearer xoxb-test-token-12345');
  assert.equal(okBotRun.recordsToAppend[0].status, 'sent');
  assert.equal(okBotRun.recordsToAppend[0].recipient, '#stillage-orders');
  assert.equal(okBotRun.recordsToAppend[0].providerId, '1700000000.000100');

  // Verify Slack API { ok: false, error: 'channel_not_found' } is recorded as failed even on HTTP 200
  const errBotRun = await dispatchOrderNotifications({
    order,
    eventType: 'order_paid',
    siteOrigin: 'https://example.co.uk',
    channels: ['slack'],
    env: botEnv,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), {
        status: 200,
      }),
  });
  assert.equal(errBotRun.recordsToAppend[0].status, 'failed');
  assert.match(errBotRun.recordsToAppend[0].error || '', /channel_not_found/);
});

test('deduplicateFulfilmentEvents and deduplicateNotificationRecords collapse repeated automatic rows', () => {
  const repeatedEvents = [
    {
      id: 'e1',
      timestamp: '2026-12-01T15:37:00.000Z',
      actorEmail: 'tim@valleychapel.co.uk',
      action: 'Stripe card payment confirmed — queued for Wrexham workshop',
      toStatus: 'queued_workshop',
    },
    {
      id: 'e2',
      timestamp: '2026-12-01T15:37:01.000Z',
      actorEmail: 'tim@valleychapel.co.uk',
      action: 'Stripe card payment confirmed — queued for Wrexham workshop',
      toStatus: 'queued_workshop',
    },
    {
      id: 'e3',
      timestamp: '2026-12-01T15:41:00.000Z',
      actorEmail: 'timdbowden@gmail.com',
      action: 'Order acknowledged by Admin',
      toStatus: 'queued_workshop',
    },
  ];
  const dedupedEvents = deduplicateFulfilmentEvents(repeatedEvents);
  assert.equal(dedupedEvents.length, 2);
  assert.equal(dedupedEvents[0].id, 'e1');
  assert.equal(dedupedEvents[1].id, 'e3');

  const repeatedNotifs = [
    {
      id: 'n1',
      channel: 'email',
      eventType: 'order_paid',
      recipient: 'timdbowden@gmail.com',
      status: 'failed',
      error: 'domain is not verified',
      createdAt: '2026-12-01T15:37:00.000Z',
    },
    {
      id: 'n2',
      channel: 'email',
      eventType: 'order_paid',
      recipient: 'timdbowden@gmail.com',
      status: 'sent',
      providerId: 'msg_2',
      error: null,
      createdAt: '2026-12-01T15:40:00.000Z',
    },
  ];
  const dedupedNotifs = deduplicateNotificationRecords(repeatedNotifs);
  assert.equal(dedupedNotifs.length, 1);
  assert.equal(dedupedNotifs[0].status, 'sent');
  assert.equal(dedupedNotifs[0].id, 'n2');
});

test('dispatchOrderNotifications skips failed rows on automatic sync and falls back to onboarding@resend.dev on unverified domain', async () => {
  const failedOrder = makeSampleOrder({
    notificationsJson: [
      {
        id: 'n-fail',
        channel: 'email',
        eventType: 'order_paid',
        recipient: 'ops@stillage.co.uk',
        status: 'failed',
        error: 'domain is not verified',
        createdAt: '2026-12-01T15:37:00.000Z',
      },
    ],
  });

  const env = {
    RESEND_API_KEY: 're_live_test_123456',
    ORDER_NOTIFICATION_FROM_EMAIL: 'Stillage Storage Solutions <orders@stillagestoragesolutions.co.uk>',
    ADMIN_NOTIFICATION_EMAILS: 'ops@stillage.co.uk',
  };

  let callCount = 0;
  const autoRun = await dispatchOrderNotifications({
    order: failedOrder,
    eventType: 'order_paid',
    channels: ['email'],
    env,
    fetchImpl: async () => {
      callCount += 1;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(callCount, 0);
  assert.equal(autoRun.recordsToAppend.length, 0);

  // With forceResend: true, verify automatic fallback to onboarding@resend.dev when domain is not verified
  const sentFroms = [];
  const forcedRun = await dispatchOrderNotifications({
    order: failedOrder,
    eventType: 'order_paid',
    channels: ['email'],
    forceResend: true,
    env,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      sentFroms.push(body.from);
      if (sentFroms.length === 1) {
        return new Response(
          JSON.stringify({ message: 'The stillagestoragesolutions.co.uk domain is not verified.' }),
          { status: 403 }
        );
      }
      return new Response(JSON.stringify({ id: 'resend_fallback_1' }), { status: 200 });
    },
  });
  assert.deepEqual(sentFroms, [
    'Stillage Storage Solutions <orders@stillagestoragesolutions.co.uk>',
    'Stillage Storage Solutions <onboarding@resend.dev>',
  ]);
  assert.equal(forcedRun.recordsToAppend[0].status, 'sent');
  assert.equal(forcedRun.recordsToAppend[0].providerId, 'resend_fallback_1');
});

test('serializeFulfilmentManifestCsv formats manifest columns and prevents CSV formula injection', () => {
  const order = makeSampleOrder({
    companyName: '=HYPERLINK("http://evil.test","Click")',
    deliveryNotes: '+CMD|calc',
  });
  const csv = serializeFulfilmentManifestCsv([order]);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Order Reference,Order Date,Payment Mode/);
  assert.equal(lines[1].includes("'=HYPERLINK"), true);
  assert.match(lines[1], /YES - TAIL-LIFT \+ PUMP TRUCK/);
  assert.match(lines[1], /PW-88492014/);
});
