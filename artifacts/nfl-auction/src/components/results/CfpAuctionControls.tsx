import { useState } from "react";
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
    [launch, setLaunch] = useState(""),
    [cents, setCents] = useState(""),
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
    refetchInterval: 15000,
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
    await auction.refetch();
    onChange();
  };
  const a = auction.data,
    active = a?.lots.find((l) => l.id === a.currentLotId);
  if (!a)
    return (
      <p role="status">
        {auction.error ? describe(auction.error) : "Loading auction…"}
      </p>
    );
  const parseShares = (input: string) =>
    input.split(",").map((pair) => {
      const [id, bp] = pair.trim().split("/");
      if (
        !/^[1-9]\d*$/.test(id ?? "") ||
        !/^\d+$/.test(bp ?? "") ||
        Number(bp) > 10000 ||
        Number(bp) < 1
      )
        throw Error("Enter each ID and share as ID/basis points.");
      return { id: id!, basisPoints: Number(bp) };
    });
  return (
    <section className="space-y-3 rounded-md border p-4">
      <h2 className="text-xl font-semibold">Commissioner auction desk</h2>
      <p>
        Auction {a.status} · revision {a.revision}
      </p>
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
              <details>
                <summary>Consortium roster</summary>
                <p>
                  {a.consortia.map((c) => c.id + " · " + c.name).join(", ") ||
                    "No consortia registered."}
                </p>
                <label>
                  Consortium name{" "}
                  <input
                    className={field}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>{" "}
                <label>
                  Bidder IDs and shares{" "}
                  <input
                    className={field}
                    placeholder="12/6000, 34/4000"
                    value={owners}
                    onChange={(e) => setOwners(e.target.value)}
                  />
                </label>{" "}
                <Button
                  variant="outline"
                  disabled={busy || !name || !owners}
                  onClick={() =>
                    void action(async () => {
                      const members = parseShares(owners).map((a) => ({
                        bidderId: a.id,
                        basisPoints: a.basisPoints,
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
                    Price in USD cents{" "}
                    <input
                      className={field}
                      inputMode="numeric"
                      value={cents}
                      onChange={(e) => setCents(e.target.value)}
                    />
                  </label>{" "}
                  <label>
                    Consortium IDs and shares{" "}
                    <input
                      className={field}
                      placeholder="5/10000"
                      value={group}
                      onChange={(e) => setGroup(e.target.value)}
                    />
                  </label>{" "}
                  <Button
                    disabled={
                      busy ||
                      !active.nominationId ||
                      !/^\d+$/.test(cents) ||
                      !group
                    }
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
              ) : (
                <div className="flex flex-wrap gap-2">
                  {a.lots
                    .filter((l) => l.status === "available")
                    .map((l) => (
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
              )}
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    const res = await fetch("/api/listener/tickets", {
                      method: "POST",
                      headers: {
                        ...options.headers,
                        "Content-Type": "application/json",
                      },
                      body: JSON.stringify({ auctionId: a.auctionId }),
                    });
                    if (!res.ok)
                      throw Error("Listener pairing is unavailable.");
                    const uri = new URL((await res.json()).launchUrl);
                    if (uri.protocol !== "calcutta-listener:")
                      throw Error("Invalid pairing link.");
                    setLaunch(uri.href);
                  })
                }
              >
                Create listener ticket
              </Button>
              {launch && (
                <a className="underline" href={launch}>
                  Open paired listener
                </a>
              )}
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
