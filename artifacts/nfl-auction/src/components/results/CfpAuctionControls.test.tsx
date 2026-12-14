import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CfpAuctionControls } from "./CfpAuctionControls";
const preview = vi.hoisted(() =>
  vi.fn(async (_body: unknown) => ({
    data: { preview: { previewId: "review", changes: ["Check bid"] } },
  })),
);
const state = vi.hoisted(() => ({ setup: false }));
vi.mock("@workspace/api-client-react", () => ({
  agentApi: {
    agentGetContext: async () => ({
      data: { scope: { poolId: 2, revision: "r", snapshotId: null } },
    }),
    agentGetAuction: async () => ({
      data: {
        auctionId: 3,
        currentLotId: state.setup ? null : 5,
        revision: 9,
        status: state.setup ? "setup" : "live",
        lots: state.setup
          ? [
              {
                id: 6,
                name: "Available",
                status: "available",
                saleCents: null,
              },
              { id: 7, name: "Sold", status: "sold", saleCents: 1500 },
            ]
          : [
              { id: 6, name: "Other", status: "available", saleCents: null },
              {
                id: 5,
                name: "Georgia",
                nominationId: "n",
                currentBidCents: 9000,
              },
            ],
        pendingSales: [],
        consortia: [{ id: 7, name: "Pair" }],
        roster: [],
        availableBidders: [],
      },
    }),
    agentPreviewCommand: preview,
  },
}));
it("offers listener pairing and previews a dollar bid separately from a sale", async () => {
  const queryClient = new QueryClient();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ connected: false }) })),
  );
  try {
    render(
      <QueryClientProvider client={queryClient}>
        <CfpAuctionControls adminKey="fixture" poolId={2} onChange={() => {}} />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Open Calcutta Listener" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nominate random team")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Bid or hammer/), {
      target: { value: "100.05" },
    });
    fireEvent.click(screen.getByText("Preview bid"));
    await screen.findByText("Check bid");
    expect(preview.mock.calls[0]?.[0]).toMatchObject({
      command: {
        kind: "record_bid",
        totalCents: 10005,
        lotId: "5",
        nominationId: "n",
      },
    });
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText(/Use latest bid/));
    fireEvent.change(screen.getByLabelText("Add winner"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByText("Preview sale"));
    await waitFor(() =>
      expect(preview.mock.calls[1]?.[0]).toMatchObject({
        command: {
          kind: "record_sale",
          totalCents: 9000,
          allocations: [{ consortiumId: "7", basisPoints: 10000 }],
        },
      }),
    );
  } finally {
    vi.unstubAllGlobals();
    queryClient.clear();
  }
});

it("previews only unsold teams for both random and manual nomination", async () => {
  const client = new QueryClient();
  state.setup = true;
  preview.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ connected: false }) })),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <CfpAuctionControls adminKey="fixture" poolId={2} onChange={() => {}} />
      </QueryClientProvider>,
    );
    const random = await screen.findByRole("button", {
      name: "Nominate random team",
    });
    expect(screen.queryByText("Nominate Sold")).not.toBeInTheDocument();
    fireEvent.click(random);
    await screen.findByText("Approve and execute");
    expect(screen.queryByText("Nominate random team")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Nominate Available"));
    await screen.findByText("Approve and execute");
    expect(preview).toHaveBeenCalledTimes(2);
    for (const [body] of preview.mock.calls)
      expect(body).toMatchObject({
        command: { kind: "nominate_lot", lotId: "6" },
      });
  } finally {
    state.setup = false;
    vi.unstubAllGlobals();
    client.clear();
  }
});
