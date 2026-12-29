# Calcutta V1 Stripe-only membership rehearsal

This is a test-only preparatory tool, not live billing or an authorization system.
No Sleeper or other billing integration, no pool deposits, custody, prizes, payouts,
or wager processing. Existing Calcutta routes, database and behavior are unchanged.
The $12 monthly and $120 annual amounts are proposed test prices; confirm production
pricing and commercial/processor eligibility before launch.

## Run locally

Node 24, no new packages or paid infrastructure.

1. Open the intended business's Stripe account and switch to a **test sandbox**.
   Store a test-only secret or appropriate restricted API key in the local
   environment as STRIPE_TEST_SECRET_KEY, not in Git, chat, or a browser bundle.
2. Print the no-network plan: `node scripts/stripe-sandbox.mjs plan`.
3. `node scripts/stripe-sandbox.mjs setup` creates or reuses one test software
   subscription product and the fixed monthly/annual prices. Repeat to verify
   the IDs stay the same. Unexpected existing product or price fails closed.
4. `node scripts/stripe-sandbox.mjs checkout monthly demo-request-001` creates
   a test-only hosted Checkout Session. Use the returned Stripe URL. Repeat with
   the same request ID to rehearse an immediate idempotent retry; use a fresh
   opaque ID for a new session. Stripe's API v1 idempotency keys may expire after
   24 hours. Set STRIPE_SANDBOX_RETURN_ORIGIN to a private test site's trusted
   HTTPS origin or leave the default local dev server. Do **not** use live cards.
5. Use Stripe's published test card in the sandbox:
   https://docs.stripe.com/testing. No money moves.
6. `node scripts/stripe-sandbox.mjs status cs_test_...` reads back test Checkout
   and subscription state. It never grants an actual app entitlement.
7. Run the isolated repeatable fixture: `node --test scripts/stripe-sandbox.test.mjs`.

The free software tier is an app-side $0 state, no card or Stripe subscription.
The production application has commissioner authentication but not a verified
per-member sign-in/entitlement system. Before enabling customer billing, add
authenticated individual accounts and a durable customer/subscription mapping,
server-owned prices, signed webhooks (raw body signature verification), durable
event deduplication and reconciliation for subscription lifecycle, and the customer
portal. Never activate paid access from client redirect or session ID alone.
No live credentials, public endpoint, or production deploy are part of this rehearsal.
Confirm Stripe's eligibility for the exact software-only, no-prize membership first.
See https://stripe.com/legal/restricted-businesses and https://stripe.com/pricing.
