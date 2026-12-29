// Isolated V1 membership rehearsal. No pool balances or payouts; no live keys.
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const PRODUCT_ID = "calcutta_analytics_membership_sandbox_v1";
const marker = "calcutta-analytics-sandbox-v1";
export const plans = Object.freeze({
  monthly: Object.freeze({ cents: 1200, interval: "month", lookup: "calcutta_sandbox_monthly_v1" }),
  annual: Object.freeze({ cents: 12000, interval: "year", lookup: "calcutta_sandbox_annual_v1" }),
});
const apiVersion = "2026-12-16.endive";
const form = (values) => new URLSearchParams(values);
const ensure = (condition, message) => { if (!condition) throw new Error(message); };
const sandbox = (object) => {
  ensure(object && object.livemode === false, "Stripe did not confirm a test-mode object");
  return object;
};
export function stripeClient(key, fetchFn = fetch) {
  ensure(typeof key === "string" && /^(sk|rk)_test_[A-Za-z0-9_]+$/.test(key),
    "Set STRIPE_TEST_SECRET_KEY to a Stripe test-mode secret/restricted key; live keys are prohibited.");
  return async (path, { method = "GET", values = {}, idempotencyKey, allow404 = false } = {}) => {
    const endpoint = new URL("https://api.stripe.com/v1/" + path);
    const headers = { Authorization: "Bearer " + key, "Stripe-Version": apiVersion };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    if (method === "GET") endpoint.search = form(values).toString();
    else headers["Content-Type"] = "application/x-www-form-urlencoded";
    const response = await fetchFn(endpoint, {
      method, headers, ...(method === "GET" ? {} : { body: form(values) }),
      redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (response.status === 404 && allow404) return null;
    if (!response.ok) throw new Error("Stripe API request failed (" + response.status + "). Check test credentials and permissions.");
    return response.json();
  };
}
function validateProduct(product) {
  sandbox(product);
  ensure(product.id === PRODUCT_ID && product.active === true && product.metadata?.purpose === marker,
    "Existing product differs from the intended sandbox product; refusing changes.");
  return product;
}
function validatePrice(price, plan) {
  sandbox(price);
  ensure(typeof price.id === "string" && price.id.startsWith("price_") &&
    price.active === true && price.product === PRODUCT_ID && price.lookup_key === plan.lookup &&
    price.currency === "usd" && price.unit_amount === plan.cents &&
    price.recurring?.interval === plan.interval && price.recurring?.interval_count === 1 &&
    price.recurring?.usage_type === "licensed", "Existing price differs from the sandbox plan; refusing checkout.");
  return price;
}
async function lookupPrice(call, plan) {
  const result = await call("prices", { values: { "lookup_keys[]": plan.lookup, limit: "2" } });
  ensure(Array.isArray(result.data) && result.data.length <= 1 && !result.has_more, "Ambiguous test price lookup");
  return result.data[0] ? validatePrice(result.data[0], plan) : null;
}
export async function setup(call) {
  let product = await call("products/" + PRODUCT_ID, { allow404: true });
  if (!product) product = await call("products", {
    method: "POST", idempotencyKey: marker + "-product",
    values: {
      id: PRODUCT_ID, name: "Calcutta Analytics Membership (Sandbox)",
      description: "Test-only subscription for sports analytics software. No prizes, wager processing, deposits, or payouts.",
      "metadata[purpose]": marker,
    },
  });
  validateProduct(product);
  const result = {};
  for (const [name, plan] of Object.entries(plans)) {
    const price = await lookupPrice(call, plan) ?? await call("prices", {
      method: "POST", idempotencyKey: plan.lookup,
      values: { product: PRODUCT_ID, currency: "usd", unit_amount: String(plan.cents),
        "recurring[interval]": plan.interval, lookup_key: plan.lookup },
    });
    result[name] = validatePrice(price, plan).id;
  }
  return { testMode: true, productId: product.id, prices: result };
}
function returnOrigin(raw) {
  const url = new URL(raw);
  ensure((url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")) &&
    !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash,
    "STRIPE_SANDBOX_RETURN_ORIGIN must be an HTTPS origin or http://localhost with no path, query, or credentials.");
  return url.origin;
}
export async function checkout(call, name, origin, requestId) {
  ensure(Object.hasOwn(plans, name), "Use monthly or annual.");
  ensure(/^[A-Za-z0-9_-]{8,100}$/.test(requestId ?? ""), "Provide a unique non-personal checkout request ID.");
  const target = returnOrigin(origin);
  const plan = plans[name];
  const price = await lookupPrice(call, plan);
  ensure(price, "Run setup first.");
  const session = sandbox(await call("checkout/sessions", {
    method: "POST", idempotencyKey: marker + "-checkout-" + requestId,
    values: {
      mode: "subscription", "line_items[0][price]": price.id, "line_items[0][quantity]": "1",
      "payment_method_types[0]": "card",
      success_url: target + "/?sandbox_checkout=success&session_id={CHECKOUT_SESSION_ID}",
      cancel_url: target + "/?sandbox_checkout=cancel",
      "metadata[purpose]": marker, "metadata[plan]": name,
      "subscription_data[metadata][purpose]": marker,
    },
  }));
  ensure(session.id?.startsWith("cs_test_") && session.mode === "subscription" &&
    session.metadata?.purpose === marker && session.metadata?.plan === name &&
    session.amount_total === plan.cents && session.currency === "usd",
    "Unexpected sandbox Checkout session.");
  const hosted = new URL(session.url);
  ensure(hosted.protocol === "https:" && hosted.hostname === "checkout.stripe.com", "Unexpected checkout host.");
  return { testMode: true, id: session.id, checkoutUrl: session.url, plan: name, requestId };
}
export async function status(call, sessionId) {
  ensure(/^cs_test_[A-Za-z0-9]+$/.test(sessionId ?? ""), "Only sandbox checkout session IDs are accepted.");
  const session = sandbox(await call("checkout/sessions/" + sessionId, { values: { "expand[]": "subscription" } }));
  ensure(session.id === sessionId && session.mode === "subscription" && session.metadata?.purpose === marker,
    "Not a Calcutta membership sandbox session.");
  const name = session.metadata?.plan;
  ensure(Object.hasOwn(plans, name) && session.amount_total === plans[name].cents &&
    session.currency === "usd", "Checkout amount or plan mismatch.");
  const subscription = session.subscription ? sandbox(session.subscription) : null;
  if (subscription) ensure(subscription.metadata?.purpose === marker, "Unexpected subscription.");
  return { testMode: true, id: session.id, plan: name, checkoutStatus: session.status,
    paymentStatus: session.payment_status, subscriptionStatus: subscription?.status ?? null,
    mockPaid: session.status === "complete" && session.payment_status === "paid" && subscription?.status === "active",
    appEntitlementGranted: false };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd = "plan", ...args] = process.argv.slice(2);
  try {
    if (cmd === "plan") console.log(JSON.stringify({ testOnly: true, free: { cents: 0, cardRequired: false }, plans }, null, 2));
    else {
      const call = stripeClient(process.env.STRIPE_TEST_SECRET_KEY);
      let result;
      if (cmd === "setup") result = await setup(call);
      else if (cmd === "checkout") result = await checkout(call, args[0],
        process.env.STRIPE_SANDBOX_RETURN_ORIGIN ?? "http://localhost:5173", args[1] ?? randomUUID());
      else if (cmd === "status") result = await status(call, args[0]);
      else throw new Error("Usage: node scripts/stripe-sandbox.mjs [plan|setup|checkout monthly|checkout annual|status SESSION_ID]");
      // Avoid printing secret keys or full Stripe object payloads.
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
