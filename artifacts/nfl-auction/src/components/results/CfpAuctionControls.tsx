import { ListenerConnect } from "../auction/ListenerConnect";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentApi } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
type Props = { poolId: number; adminKey: string; onChange: () => void };
type Command = agentApi.AgentPreviewCommandBody["command"];
type Preview = { previewId: string; changes: string[] };
const describe = (error: unknown) => {
  const e = error as {
    data?: { code?: string; recovery?: string };
    message?: string;
  };
  return (
    [e.data?.code, e.data?.recovery].filter(Boolean).join(" · ") ||
    e.message ||
    "Request failed."
  );
};
const field = "rounded-md border border-input bg-background px-2 py-1";
function SplitPicker({
  label,
  choices,
  value,
  update,
}: {
  label: string;
  choices: Array<{ id: number; name: string }>;
  value: string;
  update: (value: string) => void;
}) {
  const selected = JSON.parse(value || "[]") as Array<{
    id: string;
    percent: string;
  }>;
  const save = (rows: typeof selected) =>
    update(rows.length ? JSON.stringify(rows) : "");
  function equal(ids: string[]) {
    save(
      ids.map((id, i) => ({
        id,
        percent: String(
          (Math.floor(10000 / ids.length) + (i < 10000 % ids.length ? 1 : 0)) /
            100,
        ),
      })),
    );
  }
  return (
    <div className="space-y-2">
      <select
        className={field}
        aria-label={label}
        value=""
        onChange={(e) => equal([...selected.map((r) => r.id), e.target.value])}
      >
        <option value="" disabled>
          {label}…
        </option>
        {choices
          .filter((c) => !selected.some((r) => r.id === String(c.id)))
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
      </select>
      {selected.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2">
          <label>
            {choices.find((c) => String(c.id) === r.id)?.name ?? "Unavailable"}{" "}
            <input
              className={field + " w-24"}
              inputMode="decimal"
              value={r.percent}
              onChange={(e) =>
                save(
                  selected.map((s) =>
                    s === r ? { ...s, percent: e.target.value } : s,
                  ),
                )
              }
            />{" "}
            %
          </label>
          <Button
            variant="outline"
            onClick={() =>
              equal(selected.filter((s) => s !== r).map((s) => s.id))
            }
          >
            Remove
          </Button>
        </div>
      ))}
      {selected.length > 1 && (
        <p className="text-xs">
          Adding or removing a name resets to equal shares. Adjust percentages
          after selecting everyone.
        </p>
      )}
    </div>
  );
}
export function CfpAuctionControls({ poolId, adminKey, onChange }: Props) {
  const options = {
    headers: { Authorization: "Bearer " + adminKey },
    cache: "no-store" as const,
  };
  const [session] = useState(() => crypto.randomUUID()),
    [preview, setPreview] = useState<Preview | null>(null),
    [key, setKey] = useState(""),
    [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(""),
    [job, setJob] = useState(""),
    [price, setPrice] = useState(""),
    [group, setGroup] = useState(""),
    [owners, setOwners] = useState(""),
    [name, setName] = useState("");
  async function scope() {
    return (await agentApi.agentGetContext({ poolId }, options)).data.scope;
  }
  const auction = useQuery({
    queryKey: ["cfp-auction", poolId, session],
    queryFn: async () =>
      (await agentApi.agentGetAuction(await scope(), options)).data,
    refetchInterval: 5000,
    gcTime: 0,
  });
  async function action(work: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try {
      await work();
    } catch (e) {
      setNotice(describe(e));
    } finally {
      setBusy(false);
    }
  }
  function review(p: Preview) {
    setPreview(p);
    setKey(crypto.randomUUID());
  }
  function prepare(command: Command) {
    void action(async () => {
      review(
        (
          await agentApi.agentPreviewCommand(
            { ...(await scope()), command },
            options,
          )
        ).data.preview,
      );
    });
  }
  const complete = async () => {
    if (!preview) return;
    await agentApi.agentApprovePreview(
      { poolId, previewId: preview.previewId },
      options,
    );
    const r = (
      await agentApi.agentExecuteCommand(
        { poolId, previewId: preview.previewId, idempotencyKey: key },
        options,
      )
    ).data.receipt;
    setNotice("Receipt " + r.commandId + " · " + r.status);
    setJob(r.jobId ?? "");
    setPreview(null);
    setOwners("");
    setName("");
    await auction.refetch();
    onChange();
  };
  const a = auction.data,
    active = a?.lots.find((l) => l.id === a.currentLotId);
  useEffect(() => {
    setPrice("");
    setGroup("");
  }, [active?.nominationId]);
  const cents = /^\d+(?:\.\d{1,2})?$/.test(price)
    ? Math.round(Number(price) * 100)
    : 0;
  if (!a)
    return (
      <p role="status">
        {auction.error ? describe(auction.error) : "Loading auction…"}
      </p>
    );
  const available = a.lots.filter(
    (l) => l.status === "available" && l.saleCents == null,
  );
  function nominateRandom() {
    if (busy || !available.length || a?.currentLotId != null) return;
    // Rejection sampling avoids modulo bias. The preview pins the chosen lot.
    const range = 2 ** 32;
    const limit = range - (range % available.length);
    const draw = new Uint32Array(1);
    do {
      crypto.getRandomValues(draw);
    } while (draw[0]! >= limit);
    prepare({
      kind: "nominate_lot",
      lotId: String(available[draw[0]! % available.length]!.id),
    });
  }
  const parseShares = (input: string) => {
    const rows = JSON.parse(input) as Array<{ id: string; percent: string }>;
    const shares = rows.map((r) => ({
      id: r.id,
      basisPoints: Math.round(Number(r.percent) * 100),
    }));
    if (
      !rows.length ||
      rows.some((r) => !/^\d+(?:\.\d{1,2})?$/.test(r.percent)) ||
      shares.some((s) => s.basisPoints <= 0) ||
      shares.reduce((sum, s) => sum + s.basisPoints, 0) !== 10000
    )
      throw Error(
        "Enter positive shares totaling 100%, with up to two decimal places.",
      );
    return shares;
  };
  return (
    <section className="space-y-3 rounded-md border p-4">
      <h2 className="text-xl font-semibold">Commissioner auction desk</h2>
      <p>
        Auction {a.status} · revision {a.revision}
      </p>
      {!preview &&
        a.status !== "complete" &&
        a.currentLotId == null &&
        available.length > 0 && (
          <section
            aria-label="Nominate next team"
            className="space-y-3 rounded-md border bg-muted/30 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">
                Nominate next team · {available.length} available
              </h3>
              <Button disabled={busy} onClick={nominateRandom}>
                Nominate random team
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              Draw at random or choose a team below. Review the pick before
              putting it on the block.
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {available.map((l) => (
                <Button
                  key={l.id}
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    prepare({ kind: "nominate_lot", lotId: String(l.id) })
                  }
                >
                  Nominate {l.name}
                </Button>
              ))}
            </div>
          </section>
        )}
      {a.status !== "complete" && (
        <ListenerConnect
          key={a.auctionId}
          auctionId={a.auctionId}
          adminKey={adminKey}
        />
      )}
      {preview ? (
        <div className="space-y-2" aria-label="Command preview">
          <h3 className="font-semibold">Review changes</h3>
          <ul>
            {preview.changes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
          <Button disabled={busy} onClick={() => void action(complete)}>
            Approve and execute
          </Button>{" "}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setPreview(null)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <>
          {a.pendingSales.map((p) => (
            <Button
              key={p.previewId}
              variant="outline"
              disabled={busy}
              onClick={() => review(p)}
            >
              Review voice sale · {p.changes[0]}
            </Button>
          ))}
          {a.status !== "complete" && (
            <>
              <details
                open={a.status === "setup"}
                className="space-y-2 rounded border p-3"
              >
                <summary className="cursor-pointer font-semibold">
                  Load consortia · {a.consortia.length} registered
                </summary>
                {a.consortia.map((c) => (
                  <p key={c.id}>
                    <strong>{c.name}</strong> ·{" "}
                    {a.roster
                      .filter((r) => r.consortiumId === c.id)
                      .map((r) => r.name + " " + r.basisPoints / 100 + "%")
                      .join(" · ")}
                  </p>
                ))}
                <label>
                  Consortium name{" "}
                  <input
                    className={field}
                    value={name}
                    maxLength={120}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <SplitPicker
                  label="Add owner"
                  choices={a.availableBidders}
                  value={owners}
                  update={setOwners}
                />
                <p className="text-xs text-muted-foreground">
                  Choose existing bidders. Registration does not grant account
                  access.
                </p>
                <Button
                  disabled={busy || !name.trim() || !owners}
                  onClick={() =>
                    void action(async () => {
                      const members = parseShares(owners).map((o) => ({
                        bidderId: o.id,
                        basisPoints: o.basisPoints,
                      }));
                      review(
                        (
                          await agentApi.agentPreviewCommand(
                            {
                              ...(await scope()),
                              command: {
                                kind: "add_consortium",
                                name,
                                owners: members,
                                enrollOwners: true,
                              },
                            },
                            options,
                          )
                        ).data.preview,
                      );
                    })
                  }
                >
                  Preview roster
                </Button>
              </details>
              {active ? (
                <div className="space-y-2">
                  <p>On the block · {active.name}</p>
                  <label>
                    Bid or hammer ($){" "}
                    <input
                      className={field}
                      inputMode="decimal"
                      placeholder="500.00"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                    />
                  </label>{" "}
                  <Button
                    variant="outline"
                    disabled={busy || !active.nominationId || !cents}
                    onClick={() =>
                      prepare({
                        kind: "record_bid",
                        lotId: String(active.id),
                        nominationId: active.nominationId!,
                        totalCents: cents,
                      })
                    }
                  >
                    Preview bid
                  </Button>
                  {active.currentBidCents != null && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        setPrice((active.currentBidCents! / 100).toFixed(2))
                      }
                    >
                      Use latest bid · ${" "}
                      {(active.currentBidCents / 100).toFixed(2)}
                    </Button>
                  )}
                  <SplitPicker
                    label="Add winner"
                    choices={a.consortia}
                    value={group}
                    update={setGroup}
                  />
                  <Button
                    disabled={busy || !active.nominationId || !cents || !group}
                    onClick={() =>
                      void action(async () => {
                        const allocations = parseShares(group).map((a) => ({
                          consortiumId: a.id,
                          basisPoints: a.basisPoints,
                        }));
                        review(
                          (
                            await agentApi.agentPreviewCommand(
                              {
                                ...(await scope()),
                                command: {
                                  kind: "record_sale",
                                  lotId: String(active.id),
                                  nominationId: active.nominationId!,
                                  totalCents: Number(cents),
                                  allocations,
                                },
                              },
                              options,
                            )
                          ).data.preview,
                        );
                      })
                    }
                  >
                    Preview sale
                  </Button>
                </div>
              ) : null}
              {a.lots.length > 0 &&
                a.lots.every((l) => l.status === "sold") && (
                  <Button
                    disabled={busy}
                    onClick={() => prepare({ kind: "complete_auction" })}
                  >
                    Preview auction close
                  </Button>
                )}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => prepare({ kind: "refresh_actuals" })}
            >
              Preview score refresh
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => prepare({ kind: "recalculate_mtm" })}
            >
              Preview valuation run
            </Button>
            {a.status === "complete" && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => prepare({ kind: "finalize_settlement" })}
              >
                Preview final settlement
              </Button>
            )}
          </div>
        </>
      )}
      {job && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            void action(async () => {
              const j = (
                await agentApi.agentGetJob({ poolId, jobId: job }, options)
              ).data.job;
              setNotice(
                [j.kind, j.status, j.detail].filter(Boolean).join(" · "),
              );
            })
          }
        >
          Check job status
        </Button>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
