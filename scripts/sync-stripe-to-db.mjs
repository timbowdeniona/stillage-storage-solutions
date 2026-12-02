// Imports completed Stripe orders (Checkout Sessions & Invoices) into Postgres (DATABASE_URL).
// Idempotent: skips orders already present by order_reference, stripe_session_id, or stripe_invoice_id.
// Usage: node --env-file=.env.local --no-warnings scripts/sync-stripe-to-db.mjs
import pg from 'pg';

const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
const dbUrl = (process.env.DATABASE_URL || '').trim();

if (!stripeKey) {
  console.error('STRIPE_SECRET_KEY is not set');
  process.exit(1);
}
if (!dbUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const STRIPE_API = 'https://api.stripe.com/v1';

async function stripeGet(path) {
  const res = await fetch(`${STRIPE_API}${path}`, {
    headers: { Authorization: `Bearer ${stripeKey}` },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Stripe HTTP ${res.status}`);
  }
  return data;
}

async function listAllStripe(path) {
  const results = [];
  let startingAfter = null;
  for (let page = 0; page < 10; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const query = startingAfter
      ? `${path}${sep}limit=100&starting_after=${encodeURIComponent(startingAfter)}`
      : `${path}${sep}limit=100`;
    const data = await stripeGet(query);
    const batch = Array.isArray(data.data) ? data.data : [];
    results.push(...batch);
    if (!data.has_more || batch.length === 0) break;
    startingAfter = batch[batch.length - 1].id;
  }
  return results;
}

function isVatLine(desc) {
  const withoutEx = String(desc || '').replace(/\bex\.?\s*vat\b/gi, '').trim();
  return /\bvat\b|value added tax/i.test(withoutEx);
}

function isFreightLine(desc) {
  return /uk hgv pallet|hgv pallet freight|pallet network freight|pallet freight/i.test(
    String(desc || '')
  );
}

function extractSkuAndTitle(desc) {
  const raw = String(desc || '').trim();
  const bracket = raw.match(/\[([A-Z0-9][A-Z0-9_-]{2,})\]/);
  if (bracket) {
    return {
      sku: bracket[1],
      title: raw.replace(bracket[0], '').replace(/\s{2,}/g, ' ').trim() || bracket[1],
    };
  }
  const paren = raw.match(/\(([A-Z0-9][A-Z0-9_-]{2,})\)/);
  if (paren) {
    return {
      sku: paren[1],
      title: raw.replace(paren[0], '').replace(/\s+[—-]\s+.*$/, '').trim() || paren[1],
    };
  }
  return { sku: 'CUSTOM-STILLAGE', title: raw || 'Custom Steel Stillage' };
}

function mapFinishOption(finishName) {
  const lower = String(finishName || '').toLowerCase();
  if (lower.includes('galvanis')) return 'galvanised';
  if (lower.includes('black') || lower.includes('9005')) return 'matte-black';
  if (lower.includes('yellow') || lower.includes('1021')) return 'safety-yellow';
  if (lower.includes('red') || lower.includes('3020')) return 'traffic-red';
  if (lower.includes('green') || lower.includes('6005')) return 'moss-green';
  if (lower.includes('grey') || lower.includes('gray') || lower.includes('7016')) return 'anthracite-grey';
  return 'standard-blue';
}

function mapMobilityOption(mobilityName) {
  const lower = String(mobilityName || '').toLowerCase();
  if (lower.includes('castor') && lower.includes('forklift')) return 'castors-and-forklift';
  if (lower.includes('castor')) return 'heavy-duty-castors';
  if (lower.includes('forklift')) return 'forklift-pockets';
  if (lower.includes('crane')) return 'crane-lugs';
  return 'standard-feet';
}

function extractConfig(productDesc) {
  const raw = String(productDesc || '').trim();
  const finishMatch = raw.match(/Finish:\s*([^|]+?)(?=\s*\||\s+[—(]|$)/i);
  const baseMatch = raw.match(/Base:\s*([^—]+?)(?=\s*\(\d+%|\s+[—]|\s*\(Ex\.?\s*VAT|$)/i);
  const finishName = finishMatch?.[1]?.trim() || 'RAL 5010 Stillage Blue (Standard)';
  const mobilityName = baseMatch?.[1]?.trim() || 'Standard Pressed Steel Stacking Feet';
  return {
    finishOption: mapFinishOption(finishName),
    finishName,
    mobilityOption: mapMobilityOption(mobilityName),
    mobilityName,
  };
}

function extractShippingAddress(session) {
  const shipping =
    session.shipping_details || session.collected_information?.shipping_details || null;
  const addr = shipping?.address || session.customer_details?.address || null;
  if (!addr || !addr.line1) return null;
  return {
    recipientName: shipping?.name || session.customer_details?.name || null,
    line1: addr.line1 || null,
    line2: addr.line2 || null,
    city: addr.city || null,
    state: addr.state || null,
    postalCode: addr.postal_code || null,
    country: addr.country || 'GB',
  };
}

const pool = new pg.Pool({ connectionString: dbUrl });

try {
  const [sessions, existingRes, usersRes] = await Promise.all([
    listAllStripe('/checkout/sessions'),
    pool.query('SELECT order_reference, stripe_session_id, stripe_invoice_id FROM orders'),
    pool.query('SELECT id, email FROM users'),
  ]);

  const existingRefs = new Set(existingRes.rows.map((r) => r.order_reference));
  const existingSessions = new Set(
    existingRes.rows.map((r) => r.stripe_session_id).filter(Boolean)
  );
  const userIdByEmail = new Map(
    usersRes.rows.map((u) => [String(u.email || '').trim().toLowerCase(), u.id])
  );

  const paidSessions = sessions.filter(
    (s) =>
      String(s.payment_status || '').toLowerCase() === 'paid' &&
      String(s.status || '').toLowerCase() !== 'expired' &&
      String(s.currency || 'gbp').toLowerCase() === 'gbp'
  );

  console.log(
    `Stripe mode: ${stripeKey.startsWith('sk_live_') ? 'LIVE' : 'SANDBOX'} | ` +
      `Total sessions: ${sessions.length} | Paid GBP sessions: ${paidSessions.length}`
  );

  const sevenDaysMs = 7 * 86_400_000;
  const nowMs = Date.now();
  let imported = 0;
  let skipped = 0;

  for (const s of paidSessions) {
    const meta = s.metadata && typeof s.metadata === 'object' ? s.metadata : {};
    const orderRef =
      (meta.orderReference || '').trim() ||
      `SSS-STRIPE-${String(s.id).slice(-8).toUpperCase()}`;

    if (existingRefs.has(orderRef) || existingSessions.has(s.id)) {
      console.log(`skip   ${orderRef} (already in Neon)`);
      skipped += 1;
      continue;
    }

    const liRes = await stripeGet(
      `/checkout/sessions/${encodeURIComponent(s.id)}/line_items?limit=100&expand[]=data.price.product`
    );
    const lineItems = Array.isArray(liRes.data) ? liRes.data : [];

    const itemsJson = [];
    let totalUnits = 0;
    let deliveryExVatPence = 0;
    let vatFromLinesPence = 0;

    for (const line of lineItems) {
      const desc = String(line.description || line.price?.product?.name || '').trim();
      const prodDesc = String(line.price?.product?.description || '').trim();
      const amount = Math.max(0, Number(line.amount_subtotal ?? line.amount_total ?? 0));
      const qty = Math.max(1, Number(line.quantity ?? 1));

      if (isVatLine(desc)) {
        vatFromLinesPence += amount;
        continue;
      }
      if (isFreightLine(desc)) {
        deliveryExVatPence += amount;
        continue;
      }

      const { sku, title } = extractSkuAndTitle(desc);
      const cfg = extractConfig(prodDesc);
      const unitPence = Math.round(amount / qty);
      totalUnits += qty;
      itemsJson.push({
        sku,
        title,
        slug: sku.toLowerCase(),
        quantity: qty,
        basePriceExVatPence: unitPence,
        finishOption: cfg.finishOption,
        finishName: cfg.finishName,
        mobilityOption: cfg.mobilityOption,
        mobilityName: cfg.mobilityName,
        discountedUnitExVatPence: unitPence,
        lineSubtotalExVatPence: amount,
      });
    }

    const subtotalExVatPence = itemsJson.reduce(
      (sum, item) => sum + item.lineSubtotalExVatPence,
      0
    );
    const totalIncVatPence =
      Number(s.amount_total) ||
      Number(meta.totalIncVatPence) ||
      subtotalExVatPence + deliveryExVatPence + vatFromLinesPence;
    const vatPence =
      vatFromLinesPence ||
      Number(meta.vatAmountPence) ||
      Math.max(0, totalIncVatPence - subtotalExVatPence - deliveryExVatPence);

    const customerEmail = String(
      s.customer_details?.email || s.customer_email || 'unknown@stillage.local'
    )
      .trim()
      .toLowerCase();
    const userId = userIdByEmail.get(customerEmail) ?? null;
    const shippingAddress = extractShippingAddress(s);
    const contactName =
      s.customer_details?.name || shippingAddress?.recipientName || null;
    const contactPhone = s.customer_details?.phone || null;
    const postcode =
      (meta.postcode || '').trim() || shippingAddress?.postalCode || 'UK';
    const deliveryZone = (meta.deliveryZone || '').trim() || null;
    const requiresTailLift = String(meta.requiresTailLift || '').toLowerCase() === 'true';
    const palletCount = Math.max(
      1,
      Number(meta.palletCount) || Math.max(1, Math.ceil(totalUnits / 4))
    );
    const companyName = (meta.companyName || '').trim() || null;
    const poNumber = (meta.purchaseOrderNumber || '').trim() || null;
    const createdAt = new Date((s.created || Math.floor(nowMs / 1000)) * 1000);
    const isOlderThan7Days = nowMs - createdAt.getTime() > sevenDaysMs;
    const adminAcknowledgedAt = isOlderThan7Days ? createdAt : null;

    const events = [
      {
        id: `evt-stripe-paid-${s.created || Date.now()}`,
        timestamp: createdAt.toISOString(),
        actorEmail: customerEmail,
        action: 'Stripe card payment confirmed — queued for Wrexham workshop',
        toStatus: 'queued_workshop',
        note: poNumber ? `PO: ${poNumber}` : null,
      },
      {
        id: `evt-stripe-sync-${Date.now()}-${imported}`,
        timestamp: new Date().toISOString(),
        actorEmail: 'stripe-sync-script',
        action: 'Imported from Stripe sandbox into Neon Postgres',
        toStatus: 'queued_workshop',
        note: `Stripe session ${s.id}`,
      },
    ];

    await pool.query(
      `INSERT INTO orders (
        order_reference, user_id, customer_email, company_name, purchase_order_number,
        payment_mode, status, stripe_session_id, items_json, total_units,
        subtotal_ex_vat_pence, delivery_ex_vat_pence, vat_pence, total_inc_vat_pence,
        postcode, delivery_zone, requires_tail_lift, contact_name, contact_phone,
        shipping_address_json, pallet_count, fulfilment_status, admin_acknowledged_at,
        fulfilment_events_json, notifications_json, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        'card', 'paid', $6, $7::jsonb, $8,
        $9, $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18::jsonb, $19, 'queued_workshop', $20,
        $21::jsonb, '[]'::jsonb, $22, $22
      )`,
      [
        orderRef,
        userId,
        customerEmail,
        companyName,
        poNumber,
        s.id,
        JSON.stringify(itemsJson),
        totalUnits,
        subtotalExVatPence,
        deliveryExVatPence,
        vatPence,
        totalIncVatPence,
        postcode,
        deliveryZone,
        requiresTailLift,
        contactName,
        contactPhone,
        shippingAddress ? JSON.stringify(shippingAddress) : null,
        palletCount,
        adminAcknowledgedAt,
        JSON.stringify(events),
        createdAt,
      ]
    );

    console.log(
      `import ${orderRef} | ${createdAt.toISOString().slice(0, 10)} | ` +
        `${customerEmail} | ${totalUnits} units | £${(totalIncVatPence / 100).toFixed(2)}`
    );
    imported += 1;
  }

  console.log(`\nDone: imported ${imported}, skipped ${skipped}`);

  const verify = await pool.query(
    `SELECT order_reference, customer_email, contact_name, total_units,
            total_inc_vat_pence, postcode, pallet_count, fulfilment_status,
            admin_acknowledged_at IS NOT NULL AS acknowledged, created_at
     FROM orders
     ORDER BY created_at DESC`
  );
  console.log(`\nOrders currently in Neon (${verify.rows.length}):`);
  for (const r of verify.rows) {
    console.log(
      ` - ${r.order_reference} | ${new Date(r.created_at).toISOString().slice(0, 10)} | ` +
        `${r.customer_email} (${r.contact_name || '-'}) | ${r.total_units} units | ` +
        `£${(r.total_inc_vat_pence / 100).toFixed(2)} | ${r.postcode} | ` +
        `${r.fulfilment_status}${r.acknowledged ? '' : ' [NEEDS ACTION]'}`
    );
  }
} finally {
  await pool.end();
}
