import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

const url = process.env.XIV_TEST_DATABASE_URL;
test("overlapping ESPN dates accept identical games and reject conflicts or same-page duplicates", async () => {
  const { fetchScoreboards } = await import("./adapters/cfp/markets.ts");
  const { espnSlots } = await import("./adapters/cfp/bindings.ts");
  const game = {
    id: espnSlots["qf-1"],
    season: { year: 2026, type: 3 },
    competitions: [{ notes: [{ headline: "College Football Playoff Quarterfinal" }] }],
  };
  const pages = (second) => {
    let first = true;
    return async () => {
      const events = first ? [game] : second;
      first = false;
      return Response.json({ events });
    };
  };
  assert.equal((await fetchScoreboards(pages([game]))).length, 1);
  await assert.rejects(fetchScoreboards(pages([game, game])), /INCORRECT_PROVIDER_BINDING/);
  await assert.rejects(
    fetchScoreboards(pages([{ ...game, date: "2027-01-01T22:00Z" }])),
    /CONFLICTING_PROVIDER_EVENT/,
  );
});
const enabled = Boolean(url);
let db,
  app,
  server,
  base,
  poolId,
  auctionId,
  lotId,
  buyer,
  seller,
  group,
  controller,
  memberKey,
  memberId,
  anonymousId,
  ctx,
  scope,
  nomination,
  salePreview;
const admin = () => ({ Authorization: "Bearer " + process.env.ADMIN_API_KEY });
const member = () => ({ Authorization: "Bearer " + memberKey });
function token() {
  const value = "cal_" + randomBytes(32).toString("base64url");
  return {
    value,
    id: "credential:" + createHash("sha256").update(value).digest("hex"),
  };
}
async function api(name, args, headers = admin()) {
  const res = await fetch(base + "/api/agent/capabilities/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(args),
  });
  return { status: res.status, body: await res.json() };
}
async function mcp(method, params, headers = admin()) {
  const res = await fetch(base + "/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text(),
    line = text.split("\n").find((x) => x.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}
async function pin() {
  const x = await api("get_context", { poolId });
  assert.equal(x.status, 200);
  return { poolId, revision: x.body.revision, snapshotId: x.body.snapshotId };
}
async function prepare(command, headers = admin()) {
  const x = await api(
    "preview_command",
    { ...(await pin()), command },
    headers,
  );
  assert.equal(x.status, 200, JSON.stringify(x.body));
  return x.body.data.preview;
}
const exec = (p, k, h = admin()) =>
  api(
    "execute_command",
    { poolId, previewId: p.previewId, idempotencyKey: k },
    h,
  );
const approve = (p) =>
  api("approve_preview", { poolId, previewId: p.previewId });
before(async () => {
  if (!enabled) return;
  const parsed = new URL(url);
  assert.ok(
    ["127.0.0.1", "localhost"].includes(parsed.hostname) &&
      /^\/xiv_test_[a-z0-9_]+$/.test(parsed.pathname),
    "A dedicated local database is required",
  );
  process.env.DATABASE_URL = url;
  process.env.CALCUTTA_AGENT_ENABLED = "true";
  process.env.CALCUTTA_AGENT_TENANT = "fixture";
  process.env.SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.LISTENER_PUBLIC_ORIGIN = "https://rehearsal.example";
  process.env.ADMIN_API_KEY = "test-" + randomUUID();
  process.env.MCP_API_KEY = "test-" + randomUUID();
  const lib = await import("@workspace/db");
  db = lib.db;
  controller = lib.closeDatabasePool;
  await db.transaction(async (tx) => {
    await tx.execute(sql.raw(lib.agentCompetitionsMigration.sql));
  });
  assert.equal(
    (await db.execute(sql`select id from calcuttas where name='Calcutta XIV'`))
      .rows.length,
    0,
    "Use an empty fixture pool",
  );
  const { installCfp2026 } = await import("./adapters/cfp/seed.ts");
  poolId = await installCfp2026("fixture", "transport:commissioner");
  assert.equal(
    await installCfp2026("fixture", "transport:commissioner"),
    poolId,
  );
  ({ default: app } = await import("../app.ts"));
  server = await new Promise((ok) => {
    const s = app.listen(0, "127.0.0.1", () => ok(s));
  });
  base = "http://127.0.0.1:" + server.address().port;
  const m = token();
  memberKey = m.value;
  memberId = m.id;
  anonymousId = token().id;
  const ids = await db.execute(
    sql`insert into bidders(name) values('XIV rehearsal seller'),('XIV rehearsal buyer') returning id,name`,
  );
  seller = ids.rows.find((x) => x.name.endsWith("seller")).id;
  buyer = ids.rows.find((x) => x.name.endsWith("buyer")).id;
  auctionId = (
    await db.execute(
      sql`select id from auction_sessions where calcutta_id=${poolId}`,
    )
  ).rows[0].id;
  lotId = (
    await db.execute(
      sql`select id from auction_lots where auction_id=${auctionId} order by id limit 1`,
    )
  ).rows[0].id;
  group = (
    await db.execute(
      sql`insert into auction_consortia(auction_id,display_name,bidder_id) values(${auctionId},'Rehearsal',${seller}) returning id`,
    )
  ).rows[0].id;
  await db.execute(
    sql`insert into auction_consortium_owners(auction_id,consortium_id,bidder_id,share) values(${auctionId},${group},${seller},1)`,
  );
  await db.execute(
    sql`insert into agent_pool_grants(pool_id,tenant_id,principal_id,role,bidder_id) values(${poolId},'fixture',${memberId},'participant',${seller}),(${poolId},'fixture',${anonymousId},'participant',${buyer})`,
  );
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
  if (controller) await controller();
});

test("agent release rehearsal on PostgreSQL", { skip: !enabled }, async (t) => {
  await t.test(
    "installation requires commissioner approval and retries retain the existing ledger",
    async () => {
      assert.equal(
        (await api("preview_installation", {}, member())).status,
        403,
      );
      const setup = await api("preview_installation", {});
      state(setup);
      const { previewId } = setup.body.data;
      const args = { previewId, idempotencyKey: randomUUID() };
      assert.equal(
        (await api("execute_installation", args)).body.code,
        "APPROVAL_REQUIRED",
      );
      state(await api("approve_installation", { previewId }));
      const [first, retry] = await Promise.all([
        api("execute_installation", args),
        api("execute_installation", args),
      ]);
      state(first);
      state(retry);
      assert.equal(first.body.data.poolId, poolId);
      assert.deepEqual(first.body.data, retry.body.data);
    },
  );
  await t.test(
    "discovery, rules, calendar, nullable valuation and byte-equivalent MCP fallback",
    async () => {
      const discovery = await api("list_competitions", {});
      assert.equal(discovery.body.data.competitions.length, 1);
      const c = await api("get_context", { poolId });
      state(c);
      scope = await pin();
      const r = await api("get_results", scope);
      assert.equal(r.body.data.games.length, 11);
      assert.equal(r.body.data.entries.length, 12);
      assert.equal(
        r.body.data.awards.filter((a) => a.ruleId === "qf_bye").length,
        4,
      );
      assert.ok(r.body.data.entries.every((e) => e.projectedCents === null));
      const x = await mcp("tools/call", {
        name: "get_results",
        arguments: scope,
      });
      assert.deepEqual(x.result.structuredContent, r.body);
      assert.deepEqual(JSON.parse(x.result.content[0].text), r.body);
      const defs = await mcp("tools/list", {}, member());
      assert.ok(defs.result.tools.every((d) => d.outputSchema));
      assert.ok(!defs.result.tools.some((d) => d.name === "create_trade"));
    },
  );
  await t.test(
    "principal and portfolio scope across transports and pinned resources",
    async () => {
      const other =
        await db.execute(sql`insert into calcuttas(season_id,name,year,sport,competition_format,is_canonical)
      select season_id,'Private rehearsal',year,sport,competition_format,false from calcuttas where id=${poolId} returning id`);
      const oid = other.rows[0].id;
      await db.execute(
        sql`insert into agent_competitions(pool_id,tenant_id,adapter) values(${oid},'other','CFP_POSTSEASON:2026')`,
      );
      assert.equal(
        (await api("get_context", { poolId: oid }, member())).status,
        403,
      );
      const rpc = await mcp(
        "tools/call",
        { name: "get_context", arguments: { poolId: oid } },
        member(),
      );
      assert.ok(rpc.result.isError);
      const uri =
        "calcutta://pools/" +
        oid +
        "/revisions/" +
        scope.revision +
        "/positions";
      assert.ok((await mcp("resources/read", { uri }, member())).error);
      assert.equal(
        (
          await api(
            "get_portfolio",
            { ...scope, portfolioId: "bidder:" + buyer },
            member(),
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await api(
            "get_context",
            { poolId, principalId: "transport:commissioner" },
            member(),
          )
        ).status,
        400,
      );
    },
  );
  await t.test(
    "commissioner can load a shared consortium without creating account grants",
    async () => {
      const people=(await db.execute(sql`insert into bidders(name) values('XIV fixture A'),('XIV fixture B') returning id`)).rows;
      const owners=people.map(p=>({bidderId:String(p.id),basisPoints:5000}));
      const command={kind:"add_consortium",name:"Fixture pair",owners,enrollOwners:true};
      assert.equal((await api("preview_command",{...await pin(),command},member())).status,403);
      const preview=await prepare(command);
      state(await approve(preview));
      state(await exec(preview,randomUUID()));
      const board=(await api("get_auction",await pin())).body.data;
      for(const {id} of people){
        assert.equal(board.roster.find(r=>r.bidderId===id).basisPoints,5000);
        assert.ok(!board.availableBidders.some(b=>b.id===id));
        assert.equal((await db.execute(sql`select 1 from agent_pool_grants where bidder_id=${id}`)).rows.length,0);
      }
    },
  );
  await t.test(
    "nomination approval, stale and expired previews, and authorization recheck",
    async () => {
      const c = { kind: "nominate_lot", lotId: String(lotId) },
        stale = await prepare(c),
        expired = await prepare(c);
      await db.execute(
        sql`update agent_previews set expires_at=now()-interval '1 second' where id=${expired.previewId}`,
      );
      assert.equal(
        (await exec(expired, "expired-key")).body.code,
        "PREVIEW_EXPIRED",
      );
      nomination = await prepare(c);
      assert.equal(
        (await exec(nomination, "approval-key")).body.code,
        "APPROVAL_REQUIRED",
      );
      assert.equal(
        (
          await api(
            "approve_preview",
            { poolId, previewId: nomination.previewId },
            member(),
          )
        ).status,
        403,
      );
      assert.equal((await approve(nomination)).status, 200);
      assert.equal((await exec(nomination, "nominate-key")).status, 200);
      assert.equal((await exec(stale, "stale-key")).body.code, "STALE_CONTEXT");
    },
  );
  await t.test(
    "provisional bids require the current nomination, approval and replay safely",
    async () => {
      const before = (await api("get_auction", await pin())).body.data;
      const lot = before.lots.find(l=>l.id===lotId);
      const command = {kind:"record_bid",lotId:String(lotId),nominationId:lot.nominationId,totalCents:9100};
      assert.equal((await api("preview_command",{...await pin(),command},member())).status,403);
      assert.equal((await api("preview_command",{...await pin(),command:{...command,nominationId:randomUUID()}})).body.code,"NOMINATION_CHANGED");
      const preview = await prepare(command);
      state(await approve(preview));
      const key=randomUUID();
      state(await exec(preview,key));
      state(await exec(preview,key));
      const after=(await api("get_auction",await pin())).body.data;
      assert.equal(after.revision,before.revision+1);
      const bidding=after.lots.find(l=>l.id===lotId);
      assert.equal(bidding.currentBidCents,9100);
      assert.equal(bidding.saleCents,null);
      assert.deepEqual(bidding.winners,[]);
    },
  );
  await t.test(
    "concurrent REST and MCP execution makes one sale and returns the same receipt",
    async () => {
      const auction = (await api("get_auction", await pin())).body.data;
      const lot = auction.lots.find((l) => l.id === lotId);
      salePreview = await prepare({
        kind: "record_sale",
        lotId: String(lotId),
        nominationId: lot.nominationId,
        totalCents: 10005,
        allocations: [{ consortiumId: String(group), basisPoints: 10000 }],
      });
      assert.equal((await approve(salePreview)).status, 200);
      const [one, two] = await Promise.all([
        exec(salePreview, "one-sale-key"),
        mcp("tools/call", {
          name: "execute_command",
          arguments: {
            poolId,
            previewId: salePreview.previewId,
            idempotencyKey: "one-sale-key",
          },
        }),
      ]);
      assert.equal(one.status, 200, JSON.stringify(one.body));
      assert.deepEqual(
        one.body.data.receipt,
        two.result.structuredContent.data.receipt,
      );
      assert.equal(
        (await exec(nomination, "one-sale-key")).body.code,
        "IDEMPOTENCY_CONFLICT",
      );
      assert.equal(
        (
          await db.execute(
            sql`select count(*)::int n from auction_sales where auction_id=${auctionId}`,
          )
        ).rows[0].n,
        1,
      );
    },
  );
  await t.test("trade proposal, signed legs and revocation", async () => {
    const entry = (await api("get_auction", await pin())).body.data.lots.find(
      (l) => l.id === lotId,
    ).entryId;
    const payload = {
      kind: "propose_trade",
      entryId: String(entry),
      sellerId: String(seller),
      buyerId: String(buyer),
      basisPoints: 5000,
      totalCents: 5000,
    };
    assert.equal(
      (
        await api(
          "preview_command",
          {
            ...(await pin()),
            command: {
              ...payload,
              sellerId: String(buyer),
              buyerId: String(seller),
            },
          },
          member(),
        )
      ).status,
      403,
    );
    const preview = await prepare(payload, member());
    assert.equal(preview.requiresApproval, false);
    await db.execute(
      sql`update agent_pool_grants set revoked_at=now() where pool_id=${poolId} and principal_id=${memberId}`,
    );
    assert.equal(
      (await exec(preview, "participant-key", member())).status,
      403,
    );
    await db.execute(
      sql`update agent_pool_grants set revoked_at=null where pool_id=${poolId} and principal_id=${memberId}`,
    );
    assert.equal(
      (await exec(preview, "participant-key", member())).status,
      200,
    );
    const [pending] = (
      await db.execute(
        sql`select id,status from trades where entry_id=${entry}`,
      )
    ).rows;
    assert.equal(pending.status, "pending");
    const accept = await prepare({
      kind: "approve_trade",
      tradeId: String(pending.id),
    });
    await approve(accept);
    assert.equal((await exec(accept, "approve-trade-key")).status, 200);
    const legs = (
      await db.execute(
        sql`select count(*)::int n,sum(ownership_share) as shares,sum(cost_basis) as cost from positions where trade_id=${pending.id}`,
      )
    ).rows[0];
    assert.equal(legs.n, 2);
    assert.equal(Number(legs.shares), 0);
    assert.equal(Number(legs.cost), 0);
    assert.ok(
      (
        await api("preview_settlement", await pin())
      ).body.data.blockers.includes("TOURNAMENT_INCOMPLETE"),
    );
    const changes = await api(
      "get_changes",
      {
        ...(await pin()),
        fromRevision: scope.revision,
        portfolioId: "bidder:" + seller,
      },
      member(),
    );
    assert.equal(changes.body.data.coverage, "recorded_engine_revisions");
    assert.ok(changes.body.data.drivers.includes("approve_trade"));
  });
  await t.test(
    "paired listener and browser approve and replay one official sale",
    async () => {
      const post = async (path, data, headers = {}) => {
        const res = await fetch(base + "/api" + path, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(data),
        });
        return { status: res.status, data: await res.json() };
      };
      const ticket = await post("/listener/tickets", { auctionId }, admin());
      assert.equal(ticket.status, 200, JSON.stringify(ticket.data));
      const origin = process.env.LISTENER_PUBLIC_ORIGIN,
        code = new URLSearchParams(
          new URL(ticket.data.launchUrl).hash.slice(1),
        ).get("ticket");
      const check = await post("/listener/preview", { origin, ticket: code });
      assert.equal(check.status, 200);
      const paired = await post("/listener/pair", {
        origin,
        ticket: code,
        redemptionId: randomUUID(),
      });
      assert.equal(paired.status, 200);
      const headers = { Authorization: "Bearer " + paired.data.token };
      const inventory = (await api("get_auction", await pin())).body.data;
      const lot = inventory.lots.find((l) => l.status === "available");
      const nomination = await prepare({
        kind: "nominate_lot",
        lotId: String(lot.id),
      });
      await approve(nomination);
      await exec(nomination, randomUUID());
      const next = (await api("get_auction", await pin())).body.data.lots.find(
        (l) => l.id === lot.id,
      );
      const req = {
        idempotencyKey: randomUUID(),
        lotId: lot.id,
        nominationId: next.nominationId,
        totalCents: 1001,
        allocations: [{ consortiumId: group, basisPoints: 10000 }],
      };
      const dest = "/listener/sessions/" + paired.data.id + "/results";
      const waiting = await post(dest, req, headers);
      assert.equal(waiting.status, 202);
      assert.equal(waiting.data.status, "pending_review");
      assert.equal(waiting.data.idempotencyKey, req.idempotencyKey);
      const pending = (await api("get_auction", await pin())).body.data
        .pendingSales;
      assert.equal(pending.length, 1);
      assert.equal((await approve(pending[0])).status, 200);
      const poll = await post(dest, req, headers);
      assert.equal(poll.status, 202);
      assert.deepEqual(poll.data, waiting.data);
      const browser = await exec(pending[0], randomUUID());
      assert.equal(browser.status, 200);
      const retry = await post(dest, req, headers);
      assert.equal(retry.status, 200);
      assert.equal(retry.data.saleId, browser.body.data.receipt.saleId);
      assert.equal(
        (await post(dest, { ...req, totalCents: 2002 }, headers)).status,
        409,
      );
      assert.equal(
        (
          await db.execute(
            sql`select count(*)::int n from auction_sales where auction_id=${auctionId} and source='listener'`,
          )
        ).rows[0].n,
        1,
      );
      const wrong = await fetch(
        base + "/api/calcuttas/" + poolId + "/auctions/" + auctionId,
        { headers: member() },
      );
      assert.equal(wrong.status, 403);
    },
  );
  await t.test("public results and board exclude private portfolios and commissioner actions", async () => {
    await db.execute(sql`insert into agent_pool_grants(pool_id,tenant_id,principal_id,role)
      values(${poolId},'fixture','transport:public','observer')`);
    const pinned = await pin();
    const results = await api("get_results", pinned, {});
    state(results);
    assert.deepEqual(results.body.data.portfolios, []);
    const board = await api("get_auction", pinned, {});
    state(board);
    assert.equal(board.body.data.lots.length, 12);
    assert.deepEqual(board.body.data.pendingSales, []);
    assert.deepEqual(board.body.data.roster, []);
    assert.deepEqual(board.body.data.availableBidders, []);
    assert.deepEqual(board.body.data.lots.find(l=>l.id===lotId).winners,["Rehearsal"]);
    assert.equal((await api("get_portfolio", { ...pinned, portfolioId: "bidder:" + seller }, {})).status, 403);
    assert.equal((await api("preview_command", {
      ...pinned, command: {kind: "recalculate_mtm"},
    }, {})).status, 403);
  });
  await t.test("failed provider read cannot publish or duplicate a queued mark", async (t) => {
    const { runNextJob } = await import("./adapters/cfp/jobs.ts");
    const before = await pin();
    const preview = await prepare({ kind: "recalculate_mtm" });
    state(await approve(preview));
    const key = randomUUID();
    state(await exec(preview, key));
    const network = globalThis.fetch;
    const stub = t.mock.method(globalThis, "fetch", async () => {
      throw new Error("offline fixture");
    });
    const id = await runNextJob();
    assert.ok(id);
    assert.ok(stub.mock.callCount() > 0);
    stub.mock.restore();
    assert.equal(globalThis.fetch, network);
    state(await exec(preview, key));
    assert.equal(await runNextJob(), null);
    const jobs = await db.execute(sql`select id,status,attempts from agent_jobs where pool_id=${poolId} and kind='recalculate_mtm'`);
    assert.deepEqual(jobs.rows, [{ id, status: "failed", attempts: 1 }]);
    assert.equal((await pin()).snapshotId, before.snapshotId);
  });
  await t.test(
    "terminal replay reconciles the whole pot across the signed post-trade ledger",
    async () => {
      const commission = async (command) => {
        const preview = await prepare(command);
        state(await approve(preview));
        const result = await exec(preview, randomUUID());
        state(result);
        return result.body.data.receipt;
      };
      const lots = (
        await api("get_auction", await pin())
      ).body.data.lots.filter((l) => l.status === "available");
      for (const lot of lots) {
        await commission({ kind: "nominate_lot", lotId: String(lot.id) });
        const nominated = (
          await api("get_auction", await pin())
        ).body.data.lots.find((l) => l.id === lot.id);
        await commission({
          kind: "record_sale",
          lotId: String(lot.id),
          nominationId: nominated.nominationId,
          totalCents: 2201 + lot.id,
          allocations: [{ consortiumId: String(group), basisPoints: 10000 }],
        });
      }
      await commission({ kind: "complete_auction" });
      const { CFP_2026 } = await import("./adapters/cfp/config.ts");
      const { espnSlots, espnTeams } =
        await import("./adapters/cfp/bindings.ts");
      const { storeActuals } = await import("./adapters/cfp/refresh.ts");
      const winners = new Map(),
        teamId = (name) =>
          Object.keys(espnTeams).find((k) => espnTeams[k] === name);
      const finals = CFP_2026.slots.map((slot) => {
        const [home, away] = slot.sides.map(
          (s) => s.team ?? winners.get(s.winnerOf),
        );
        winners.set(slot.id, home);
        const competitors = [
          { homeAway: "home", team: { id: teamId(home) }, score: "24" },
          { homeAway: "away", team: { id: teamId(away) }, score: "17" },
        ];
        return {
          slot: slot.id,
          url: "https://example.test/rehearsal",
          event: {
            id: espnSlots[slot.id],
            date: slot.kickoffAt,
            season: { year: 2026, type: 3 },
            competitions: [
              {
                competitors,
                status: {
                  type: {
                    state: "post",
                    completed: true,
                    name: "STATUS_FINAL",
                  },
                },
              },
            ],
          },
        };
      });
      await db.transaction((tx) => storeActuals(tx, poolId, finals));
      await db.transaction((tx) => storeActuals(tx, poolId, finals));
      const final = (await api("preview_settlement", await pin())).body.data;
      assert.deepEqual(final.blockers, []);
      assert.equal(final.balances.length, 2);
      assert.equal(
        final.balances.reduce((n, b) => n + b.grossCents, 0),
        final.potCents,
      );
      assert.equal(
        final.balances.reduce((n, b) => n + b.netCents, 0),
        0,
      );
      assert.equal(
        final.transfers.reduce((n, t) => n + t.cents, 0),
        final.balances.reduce((n, b) => n + Math.max(b.netCents, 0), 0),
      );
      await commission({ kind: "finalize_settlement" });
      assert.equal(
        (
          await db.execute(
            sql`select count(*)::int n from agent_settlements where pool_id=${poolId}`,
          )
        ).rows[0].n,
        1,
      );
    },
  );
});
function state(x) {
  assert.equal(x.status, 200, JSON.stringify(x.body));
  assert.equal(x.body.currency, "USD");
}
