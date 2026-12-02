# Task: 010 - Admin Order Notifications (Slack & Email) & Fulfilment Hub

## 1. Overview & Objectives
Design and implement end-to-end **Multi-Channel Order Notifications (Slack Channel + Email + In-App Badge)** and a dedicated **Admin Order Fulfilment & Dispatch Hub (`/admin/orders`)** for **Stillage Storage Solutions** (`stillagestoragesolutions.co.uk`), tailored specifically to UK B2B steel stillage manufacturing (Wrexham workshop fabrication) and UK HGV pallet network freight.

### Audit of Current Gaps
1. **Zero Admin or Customer Notifications**:
   - Neither [`src/app/api/checkout/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/checkout/route.ts) (when a 30-day B2B Proforma is raised) nor [`src/app/api/webhooks/stripe/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/webhooks/stripe/route.ts) (`checkout.session.completed`, `invoice.paid`) posts to Slack or sends any email alert to administrators or buyers.
2. **Delivery Street Address & Site Contact Details Lost**:
   - Stripe Embedded Checkout ([`src/lib/stripe.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/lib/stripe.ts)) collects UK shipping address, phone number, and custom PO/site notes, **but [`db/schema.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/db/schema.ts) only stores `postcode`**. Street address lines, recipient name, site contact phone, and Stripe custom PO notes are never persisted to `orders`.
   - B2B Proforma Checkout ([`src/components/CheckoutClient.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/CheckoutClient.tsx)) only captures Company Name, Email, Postcode, and PO Number — omitting street address and site contact phone required to book HGV pallet freight.
   - [`src/app/api/checkout/session/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/checkout/session/route.ts) verifies payment on `/checkout/return` without syncing payment status or shipping details back to Postgres if the Stripe webhook is delayed or not running locally.
3. **No Admin Fulfilment Workspace**:
   - [`src/components/AdminAnalyticsDashboard.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminAnalyticsDashboard.tsx) only renders a read-only 6-column summary table at the bottom of `/admin/analytics` with no visibility into stillage SKUs, finishes (e.g. *Hot-Dip Galvanised* vs *RAL 5010*), base/mobility options (*Castors* vs *Forklift Pockets*), tail-lift requirements, or dispatch controls.
   - Status badges for `dispatched` and `delivered` already exist in [`src/components/AccountPortalClient.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AccountPortalClient.tsx) and `AdminAnalyticsDashboard.tsx`, but there is no admin UI or API to progress an order through fabrication and HGV dispatch.

### Core Objectives
1. **Instant, Idempotent Order Notifications (Slack + Email + In-App Badge, £0/month)**:
   - **Slack Channel (`SLACK_ORDER_WEBHOOK_URL`)**: Post rich **Slack Block Kit** cards into your team's `#orders` / `#workshop` channel with full SKU/Finish/Base specs, Ex./Inc. VAT value, postcode, **Tail-Lift vs. Forklift** warning, and 1-click `[Open in Fulfilment Hub]` + `[Print Workshop Job Sheet]` buttons.
   - **Transactional Email (`RESEND_API_KEY`)**: Send branded HTML/plain-text admin alerts and customer order confirmations, proforma alerts, and HGV dispatch advice emails.
   - **In-App Badge & Audit Log**: Surface a live **"Needs Action"** count badge in the Admin header and log every Slack/Email delivery (or dry-run preview when credentials aren't set yet) on the order with 1-click preview/resend.
2. **Complete Delivery & Site Offloading Data Capture**:
   - Persist full UK street address, site contact name, phone number, pallet count, and access/PO notes across both Stripe Embedded Card Checkout and 30-Day B2B Proforma Checkout.
3. **Workshop-to-Haulier Fulfilment Hub (`/admin/orders`)**:
   - Operational queue (`Awaiting Payment` → `Queued for Workshop` → `In Fabrication` → `Ready for Dispatch` → `Dispatched` → `Delivered`), manual BACS payment confirmation for 30-day proformas, HGV carrier & consignment tracking, internal workshop notes, and timestamped audit history.
4. **1-Click Printable Shop-Floor & Freight Paperwork**:
   - Printable **Workshop Fabrication Job Sheet** (SKUs, quantities, finish, base/mobility, QA sign-off) and **HGV Delivery Note / Packing Slip** (delivery address, site phone, PO ref, tail-lift callout, POD signature box).
5. **Live Customer Order Tracking (`/account`)**:
   - Reflect workshop fabrication progress, HGV haulier name, consignment number, tracking link, and estimated delivery date directly inside the Customer Account Portal.

---

## 2. Context & Client Considerations

### Notification Channels (£0/month Fixed Cost)
| Channel | Integration Method | Fixed Monthly Cost | Usage Cost | Key UK Operational Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Slack Channel (`#orders`)** | Slack Incoming Webhook + Block Kit JSON (`fetch`) | **£0 / month** | **£0** (unlimited) | Create an Incoming Webhook in Slack App settings (`https://hooks.slack.com/services/...`). Supports interactive link buttons straight to `/admin/orders?ref=...` and Stripe Invoices. |
| **Transactional Email** | Resend REST API (`fetch`, zero SDK bloat) | **£0 / month** | **£0** up to 3,000 emails/mo (100/day) | Full itemised VAT/build receipts & HGV dispatch advice; falls back cleanly to in-app HTML preview when unset. |
| **Fulfilment Hub & A4 Paperwork** | Existing Next.js 15 + Netlify DB (Postgres) + CSS `@media print` | **£0 / month** | **£0** | Zero extra npm dependencies (`pg` + `drizzle-orm` + native `fetch`). |

### Engineering Safeguards
1. **Independent Channel Fault-Tolerance & Idempotency**:
   - Slack and Email execute via `Promise.allSettled(...)` — if one channel fails or is unconfigured, the other still fires normally and checkout/webhooks never fail.
   - Channel-specific idempotency tracking in `orders.notificationsJson` ensures Stripe webhook retries + `/checkout/return` checks never double-post to Slack or double-send emails.

---

## 3. Scope & Deliverables

### In Scope
1. **Database Schema & Repository Layer (`db/schema.ts`, `db/migrations/`, `src/lib/orderFulfilment.ts`, `src/lib/repository.ts`, `src/lib/seedAccountsData.ts`)**:
   - Extend `orders` with:
     - `contactName`, `contactPhone`, `shippingAddressJson` (`OrderShippingAddress`), `deliveryNotes`, `palletCount`
     - `fulfilmentStatus` (`'awaiting_payment' | 'queued_workshop' | 'in_fabrication' | 'ready_for_dispatch' | 'dispatched' | 'delivered' | 'on_hold' | 'cancelled'`)
     - `carrierName`, `consignmentNumber`, `trackingUrl`, `estimatedDeliveryDate`, `dispatchedAt`, `deliveredAt`
     - `internalNotes`, `adminAcknowledgedAt`, `adminNotifiedAt`, `customerConfirmedAt`, `dispatchNotifiedAt`
     - `fulfilmentEventsJson` (`OrderFulfilmentEvent[]`) & `notificationsJson` (`OrderNotificationRecord[]` tracking `channel: 'slack' | 'email'`, `eventType`, `recipient`, `status: 'sent' | 'skipped_unconfigured' | 'failed'`, `providerId`, `createdAt`)
   - SQL migration file `db/migrations/20261128100000_add_order_fulfilment_and_notifications.sql`.
   - Repository helpers (`getOrderByReference`, `updateOrderFulfilment`, `appendOrderNotifications`, `getAdminOrderQueueSummary`) with full `withDbFallback` in-memory support.
2. **Multi-Channel Notification Engine (`src/lib/orderNotifications.ts`)**:
   - **Slack Block Kit Dispatcher (`SLACK_ORDER_WEBHOOK_URL`)**: Structured Block Kit payload with header, metadata fields, itemised stillage SKU/Finish/Base list, bold **Tail-Lift vs. Forklift** badge, and action buttons (`Open in Fulfilment Hub`, `Print Workshop Job Sheet`, `View Stripe Invoice`).
   - **Email Dispatcher (`RESEND_API_KEY`, `ORDER_NOTIFICATION_FROM_EMAIL`, `ADMIN_NOTIFICATION_EMAILS`)**: Branded HTML + plain-text emails for Admin New Order / Proforma Raised / Proforma Paid and Customer Order Confirmation / HGV Dispatch Advice.
3. **Checkout, Return & Stripe Webhook Wiring**:
   - Update [`src/components/CheckoutClient.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/CheckoutClient.tsx) & [`src/app/api/checkout/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/checkout/route.ts) to capture Delivery Contact Name, Site Phone, Street Address, Town/City, and Site Access Notes on checkout (pre-filled from saved user profile) and fire Slack + Email proforma notifications.
   - Update [`src/app/api/webhooks/stripe/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/webhooks/stripe/route.ts) and [`src/app/api/checkout/session/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/checkout/session/route.ts) via `src/lib/orderLifecycleSync.ts` to persist Stripe shipping address, phone, and custom PO field, advance `fulfilmentStatus` to `queued_workshop`, and trigger idempotent Slack + Email notifications.
4. **Admin Order Fulfilment APIs (`src/app/api/admin/orders/*`)**:
   - `GET /api/admin/orders` — Filterable order queue + stage KPI counts + unacknowledged count + channel configuration status (`slack`, `email`) + CSV export (`?format=csv`).
   - `GET /api/admin/orders/summary` — Lightweight unacknowledged count for the Admin Header badge.
   - `POST /api/admin/orders/sync-stripe` — Reconcile recent Stripe Checkout Sessions & B2B Invoices into Postgres.
   - `GET / PATCH /api/admin/orders/[orderReference]` — Fetch full order detail, acknowledge order, transition fulfilment/payment status (including manual BACS payment confirmation and early workshop release for trusted PO accounts), save HGV carrier/consignment/notes, and optionally post dispatch update to Slack + send Customer Dispatch Email.
   - `POST /api/admin/orders/[orderReference]/notify` — Preview payloads (Slack Block Kit JSON, HTML/Text Email) or manually trigger/resend any individual channel (`slack`, `email`).
5. **Admin Fulfilment UI & Printable Documents**:
   - [`src/app/admin/orders/page.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/admin/orders/page.tsx) & [`src/components/AdminOrdersDashboard.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminOrdersDashboard.tsx) — Operational KPI strip, channel health pills (`Slack`, `Email`), stage tabs, instant search, Fulfilment Inspector, 1-click stage transitions, HGV consignment form, audit timeline, and **Notification Log & Preview/Resend** panel.
   - [`src/app/admin/orders/[orderReference]/print/page.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/admin/orders/[orderReference]/print/page.tsx) & [`src/components/AdminOrderPrintSheet.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminOrderPrintSheet.tsx) — Clean A4 print view (`?doc=jobsheet` for **Wrexham Workshop Fabrication Job Sheet** and `?doc=delivery` for **HGV Pallet Delivery Note & POD Slip**).
6. **Navigation & Customer Portal Updates**:
   - [`src/components/Header.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/Header.tsx) — Add **Orders & Fulfilment** to Admin dropdown & mobile drawer with live unacknowledged badge.
   - [`src/components/AdminAnalyticsDashboard.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminAnalyticsDashboard.tsx) — Add top switcher to **Orders & Fulfilment** and link every row in *Recent Orders & Proformas* to `/admin/orders?ref=...`.
   - [`src/components/AccountPortalClient.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AccountPortalClient.tsx) — Display visual fulfilment progress stepper, HGV haulier, consignment ref, tracking button, and estimated delivery date on customer order cards.

### Out of Scope
- WhatsApp Business API and Twilio SMS integrations (explicitly excluded in favour of Slack + Email).
- Automated two-way EDI booking APIs with specific pallet networks (CSV manifest export + manual consignment entry covers standard UK pallet depot portals at £0 cost).

---

## 4. Step-by-Step Implementation Plan

### Phase 1: Schema, Migration & Fulfilment Repository
- [x] **Task 1.1**: Create `src/lib/orderFulfilment.ts` pure domain helpers, extend `orders` in [`db/schema.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/db/schema.ts), and add SQL migration `db/migrations/20261128100000_add_order_fulfilment_and_notifications.sql`.
- [x] **Task 1.2**: Update [`src/lib/seedAccountsData.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/lib/seedAccountsData.ts) and [`src/lib/repository.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/lib/repository.ts) with realistic UK delivery addresses, workshop/dispatch seed states, and repository methods.

### Phase 2: Slack + Email Notification Engine & Checkout/Stripe Sync
- [x] **Task 2.1**: Create `src/lib/orderNotifications.ts` implementing Slack Block Kit webhook sender (`SLACK_ORDER_WEBHOOK_URL`) and Resend REST Email sender (`RESEND_API_KEY`, `ORDER_NOTIFICATION_FROM_EMAIL`, `ADMIN_NOTIFICATION_EMAILS`) with per-channel idempotency and dry-run fallback. Document env vars in [`.env.example`](file:///Users/timbo/Dev/stillage-storage-solutions/.env.example).
- [x] **Task 2.2**: Enhance [`src/components/CheckoutClient.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/CheckoutClient.tsx) and [`src/app/api/checkout/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/checkout/route.ts) to collect street address, contact name, phone, and delivery notes, persist `palletCount` + shipping details, and fire Slack + Email proforma notifications.
- [x] **Task 2.3**: Create `src/lib/orderLifecycleSync.ts` and wire [`src/app/api/webhooks/stripe/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/webhooks/stripe/route.ts) and [`src/app/api/checkout/session/route.ts`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/api/checkout/session/route.ts) to extract Stripe shipping address, phone, customer name, and custom PO field, transition paid orders to `queued_workshop`, and trigger idempotent Slack + Email notifications.

### Phase 3: Admin Fulfilment APIs & Stripe Reconciliation
- [x] **Task 3.1**: Implement `GET /api/admin/orders` and `GET /api/admin/orders/summary`.
- [x] **Task 3.2**: Implement `GET` & `PATCH /api/admin/orders/[orderReference]`.
- [x] **Task 3.3**: Implement `POST /api/admin/orders/[orderReference]/notify` and `POST /api/admin/orders/sync-stripe`.

### Phase 4: Admin Fulfilment Hub UI, Print Sheets & Customer Tracking
- [x] **Task 4.1**: Build [`src/app/admin/orders/page.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/admin/orders/page.tsx) and [`src/components/AdminOrdersDashboard.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminOrdersDashboard.tsx).
- [x] **Task 4.2**: Build [`src/app/admin/orders/[orderReference]/print/page.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/admin/orders/[orderReference]/print/page.tsx) and [`src/components/AdminOrderPrintSheet.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminOrderPrintSheet.tsx).
- [x] **Task 4.3**: Wire Admin navigation & cross-links in [`src/components/Header.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/Header.tsx) and [`src/components/AdminAnalyticsDashboard.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AdminAnalyticsDashboard.tsx), and add live fulfilment + HGV tracking display to [`src/components/AccountPortalClient.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/components/AccountPortalClient.tsx) & [`src/app/account/page.tsx`](file:///Users/timbo/Dev/stillage-storage-solutions/src/app/account/page.tsx).

### Phase 5: Automated Tests & Production Build Verification
- [x] **Task 5.1**: Add `tests/admin-order-fulfilment.test.mjs` testing notification idempotency, Slack Block Kit & Email payload formatting, HTML escaping, fault isolation, Stripe session delivery extraction, fulfilment stage transitions, and CSV manifest formula-injection protection.
- [x] **Task 5.2**: Run `npm test`, `npx tsc --noEmit`, and `npm run build` to verify zero regressions across the entire platform.

---

## 5. Verification & Testing Strategy
1. **Automated Unit & Integration Suite (`npm test`)**:
   - Verify Slack Block Kit JSON and Resend email formatting via mocked `fetch` tests.
   - Verify repeated webhook + `/checkout/return` calls never duplicate Slack posts or Email sends.
   - Verify valid fulfilment transitions (`awaiting_payment` → `queued_workshop` → `in_fabrication` → `ready_for_dispatch` → `dispatched` → `delivered`), audit trail entries, and CSV export escaping.
2. **TypeScript & Next.js Build (`npx tsc --noEmit && npm run build`)**:
   - Confirm clean compilation of all Server Components, Route Handlers, and Drizzle types.

---

## 6. Client Handover & Operational Guide

### Notification Environment Variables (`.env.local` & Netlify)
- **Slack Channel (£0/mo)**:
  - `SLACK_ORDER_WEBHOOK_URL=https://hooks.slack.com/services/T.../B.../...` *(Slack App → Incoming Webhooks → select `#orders` channel)*
- **Email (£0/mo via Resend free tier)**:
  - `RESEND_API_KEY=re_...`
  - `ORDER_NOTIFICATION_FROM_EMAIL="Stillage Storage Solutions <orders@stillagestoragesolutions.co.uk>"`
  - `ADMIN_NOTIFICATION_EMAILS="timdbowden@gmail.com,admin@plantandrobinson.com"` *(defaults to `ADMIN_EMAILS`)*
