import test from "node:test";
import assert from "node:assert/strict";
import { stripeClient, setup, checkout, status, plans } from "./stripe-sandbox.mjs";

const purpose = "calcutta-analytics-sandbox-v1";
const productId = "calcutta_analytics_membership_sandbox_v1";
function fixture() {
  const products = new Map(), prices = new Map(), sessions = new Map();
  const writes = [];
  const call = async (path, opts = {}) => {
    const v = opts.values ?? {};
    if (path === "products/" + productId) return products.get(productId) ?? null;
    if (path === "products") {
      writes.push(path);
      const p = { id: v.id, active: true, livemode: false, metadata: { purpose: v["metadata[purpose]"] } };
      products.set(p.id, p); return p;
    }
    if (path === "prices" && opts.method !== "POST") return { data: prices.has(v["lookup_keys[]"]) ? [prices.get(v["lookup_keys[]"])] : [], has_more: false };
    if (path === "prices") {
      writes.push(path);
      const p = { id: "price_" + v["recurring[interval]"], active: true, livemode: false,
        product: v.product, lookup_key: v.lookup_key, currency: v.currency, unit_amount: Number(v.unit_amount),
        recurring: { interval: v["recurring[interval]"], interval_count: 1, usage_type: "licensed" } };
      prices.set(p.lookup_key, p); return p;
    }
    if (path === "checkout/sessions") {
      const existing = sessions.get(opts.idempotencyKey);
      if (existing) return existing;
      writes.push(path);
      const plan = v["metadata[plan]"];
      assert.equal(v.mode, "subscription");
      assert.equal(v["line_items[0][price]"], prices.get(plans[plan].lookup).id);
      assert.equal(v["line_items[0][quantity]"], "1");
      assert.equal(v["subscription_data[metadata][purpose]"], purpose);
      const s = { id: "cs_test_" + (sessions.size+1), livemode: false, mode: "subscription",
        metadata: { purpose, plan }, amount_total: plans[plan].cents, currency: "usd",
        url: "https://checkout.stripe.com/c/pay/cs_test_" + (sessions.size+1),
        status: "open", payment_status: "unpaid", subscription: null };
      sessions.set(opts.idempotencyKey, s); return s;
    }
    if (path.startsWith("checkout/sessions/")) return [...sessions.values()].find(s => path.endsWith(s.id));
    assert.fail("Unexpected API call " + path);
  };
  return { call, products, prices, sessions, writes };
}

test("rejects live keys and missing credentials before network access", () => {
  for (const key of ["sk_live_secret","rk_live_secret","",undefined,"pk_test_public"]) {
    assert.throws(() => stripeClient(key), /live keys are prohibited/);
  }
});

test("only sends to Stripe test API transport, encodes form, pins version, disables redirects", async () => {
  let captured;
  const call = stripeClient("sk_test_example", async (url, options) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({ livemode: false }), { status: 200 });
  });
  await call("prices", { method: "POST", values: { "recurring[interval]": "month" }, idempotencyKey: "test-id" });
  assert.equal(captured.url, "https://api.stripe.com/v1/prices");
  assert.equal(captured.options.headers["Idempotency-Key"], "test-id");
  assert.match(captured.options.headers["Stripe-Version"], /^2026-/);
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.options.body.get("recurring[interval]"), "month");
});

test("catalog setup reuses existing prices and creates nothing on repeat", async () => {
  const f = fixture();
  const one = await setup(f.call), two = await setup(f.call);
  assert.deepEqual(one, two);
  assert.deepEqual(f.writes, ["products", "prices", "prices"]);
  assert.equal(one.testMode, true);
  assert.equal(f.prices.get(plans.monthly.lookup).unit_amount, 1200);
  assert.equal(f.prices.get(plans.annual.lookup).unit_amount, 12000);
});

test("catalog refuses live response or unexpected price; no checkout writes", async () => {
  const f = fixture(); await setup(f.call);
  f.prices.get(plans.monthly.lookup).unit_amount = 999;
  await assert.rejects(checkout(f.call, "monthly", "http://localhost:5173", "request001"), /price differs/);
  f.products.get(productId).livemode = true;
  await assert.rejects(setup(f.call), /test-mode object/);
  assert.equal(f.sessions.size, 0);
});

test("sandbox checkout replay uses same session and reads open/active status without granting entitlements", async () => {
  const f = fixture(); await setup(f.call);
  const a = await checkout(f.call, "monthly", "http://localhost:5173", "request001");
  const b = await checkout(f.call, "monthly", "http://localhost:5173", "request001");
  assert.deepEqual(a, b);
  assert.equal(f.sessions.size, 1);
  assert.equal((await status(f.call, a.id)).mockPaid, false);
  const session = [...f.sessions.values()][0];
  session.status = "complete"; session.payment_status = "paid";
  session.subscription = { livemode: false, status: "active", metadata: { purpose } };
  const done = await status(f.call, a.id);
  assert.equal(done.mockPaid, true);
  assert.equal(done.appEntitlementGranted, false);
  session.subscription.status = "canceled";
  assert.equal((await status(f.call, a.id)).mockPaid, false);
});

test("does not accept a live checkout ID, free plan checkout, or untrusted return origin", async () => {
  const f = fixture(); await setup(f.call);
  await assert.rejects(status(f.call, "cs_live_example"), /sandbox checkout/);
  await assert.rejects(checkout(f.call, "free", "http://localhost:5173", "request001"), /monthly or annual/);
  await assert.rejects(checkout(f.call, "monthly", "http://not-local.example", "request001"), /HTTPS origin/);
  assert.equal(f.sessions.size, 0);
});
