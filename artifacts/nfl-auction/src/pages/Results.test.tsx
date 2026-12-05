import type { AuctionSnapshot } from "@workspace/api-client-react";

let auctionOverride: AuctionSnapshot | null = null;
vi.mock("@/hooks/useActiveAuction", () => ({
  useActiveAuction: (calcuttaId: number | undefined) => ({
    data: auctionOverride?.calcuttaId === calcuttaId ? auctionOverride : null,
    isLoading: false, error: null,
  }),
}));
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Shell } from "@/components/layout/Shell";
import { SeasonProvider } from "@/hooks/useSeason";
import { AdminAccessProvider } from "@/hooks/useAdminAccess";
import Results from "@/pages/Results";

const calcuttas = [
  {
    id: 8,
    seasonId: 8,
    name: "Calcutta VIII",
    sport: "NFL",
    year: 2025,
    isActive: false,
    isComplete: true,
  },
  {
    id: 3,
    seasonId: 3,
    name: "Calcutta III",
    sport: "NFL",
    year: 2023,
    isActive: false,
    isComplete: true,
  },
  {
    id: 1,
    seasonId: 1,
    name: "Calcutta I",
    sport: "NCAAM",
    year: 2022,
    isActive: false,
    isComplete: true,
  },
];

const historicalPools = [
  {
    id: 103,
    name: "Calcutta III",
    sport: "NFL",
    seasonYear: 2023,
    asOfDate: "2023-09-01",
    potSize: 10_000,
  },
  {
    id: 101,
    name: "Calcutta I",
    sport: "NCAAM",
    seasonYear: 2022,
    asOfDate: "2022-03-01",
    potSize: null,
  },
];

const historicalEntries = {
  103: [
    {
      id: 301,
      label: "Buffalo Bills",
      teams: [{ id: 31, name: "Buffalo Bills" }],
      ownership: [
        {
          ownerName: "Alex Owner",
          consortium: "North Star",
          label: "North Star",
        },
      ],
      price: null,
      priceAvailable: false,
      points: null,
      pointsAvailable: false,
      payout: null,
      payoutAvailable: false,
      tracking: null,
    },
  ],
  101: [
    {
      id: 101,
      label: "Duke",
      teams: [{ id: 11, name: "Duke" }],
      ownership: [],
      price: 100,
      priceAvailable: true,
      points: 4,
      pointsAvailable: true,
      payout: 150,
      payoutAvailable: true,
      tracking: "Final",
    },
  ],
} satisfies Record<number, unknown[]>;

const historicalOwners = {
  103: [
    {
      ownerName: "Alex Owner",
      consortium: "North Star",
      labels: ["North Star"],
      lotCount: 1,
      cost: null,
      costAvailable: false,
      payout: null,
      payoutAvailable: false,
    },
  ],
  101: [
    {
      ownerName: "Casey Owner",
      consortium: "Blue Bloods",
      labels: ["Blue Bloods"],
      lotCount: 1,
      cost: 100,
      costAvailable: true,
      payout: 150,
      payoutAvailable: true,
    },
  ],
} satisfies Record<number, unknown[]>;

const historicalTrades = {
  103: [
    {
      id: 901,
      sheetRef: "1",
      tradeDate: null,
      detail: "Alex trades 25% of Buffalo to Casey",
      scope: "entry",
      entryId: 301,
      entryLabel: "Buffalo Bills",
      fromOwnerId: 1,
      fromOwnerName: "Alex Owner",
      toOwnerId: 2,
      toOwnerName: "Casey Owner",
      pct: 0.25,
      cash: 125,
      cashAvailable: true,
      factor: null,
      basis: null,
      knownBookVariance: false,
      derivedCash: null,
      derivedCashAvailable: false,
      absoluteCashDifference: null,
      absoluteCashDifferenceAvailable: false,
      status: "approved",
    },
  ],
  101: [],
} satisfies Record<number, unknown[]>;

const liveOwnerRows = [
  {
    bidderId: 80,
    bidderName: "Live Owner",
    consortium: "Live Consortium",
    teamCount: 1,
    totalCost: 1_000,
    totalRealizedReturn: 0,
    totalNetReturn: -1_000,
    netPctReturn: -1,
    totalMtm: 1_200,
    totalNetMtm: 200,
    marketStatus: "fresh",
    marketStatusReasons: [],
    teams: [],
  },
];
let liveOwnerRowsOverride: Array<Record<string, unknown>> | undefined;

const liveTeamRows = [
  {
    teamId: 31,
    teamName: "Buffalo Bills",
    conference: "AFC",
    division: "East",
    seed: null,
    owners: [
      {
        bidderId: 80,
        bidderName: "Live Owner",
        ownershipShare: 0.5,
        cost: 500,
        realizedGross: 0,
        net: -500,
        mtmNet: 100,
        ptsToBreakeven: null,
      },
      {
        bidderId: 81,
        bidderName: "Sam Owner",
        ownershipShare: 0.5,
        cost: 500,
        realizedGross: 0,
        net: -500,
        mtmNet: 100,
        ptsToBreakeven: null,
      },
    ],
    ownershipSegments: [
      {
        bidderId: 80,
        bidderName: "Live Owner",
        ownershipShare: 0.5,
        source: "primary",
      },
      {
        bidderId: 81,
        bidderName: "Sam Owner",
        ownershipShare: 0.5,
        source: "primary",
      },
    ],
    wins: 0,
    losses: 0,
    ties: 0,
    ptDiff: 0,
    playoffBerth: false,
    sbBerth: false,
    winSuperBowl: false,
    cost: 1_000,
    realizedReturn: 0,
    netReturn: -1_000,
    netMtm: 200,
    ptsToBreakeven: null,
    marketStatus: "fresh",
    marketStatusReasons: [],
  },
];

let mtmValuation: any;
let availableCalcuttas = calcuttas;
let availabilityData: { latestPeriod: number; previousPeriod: number | null } | undefined;
let teamQueryState: {
  data: typeof liveTeamRows | undefined;
  isLoading: boolean;
  isError?: boolean;
} | undefined;
let teamQueryCalls: Array<{ params: Record<string, unknown>; enabled: boolean }> = [];
const retryTeamResults = vi.fn();

vi.mock("@workspace/api-client-react", () => {
  const queryKey = (...args: unknown[]) => args;
  const emptyQuery = () => ({ data: [], isLoading: false });

  return {
    useGetCalcuttas: () => ({ data: availableCalcuttas, isLoading: false }),
    useGetHistoricalPools: () => ({ data: historicalPools, isLoading: false }),
    useGetHistoricalPoolEntries: (poolId: number) => ({
      data: historicalEntries[poolId as keyof typeof historicalEntries] ?? [],
      isLoading: false,
    }),
    useGetHistoricalPoolOwners: (poolId: number) => ({
      data: historicalOwners[poolId as keyof typeof historicalOwners] ?? [],
      isLoading: false,
    }),
    useGetHistoricalPoolTrades: (poolId: number) => ({
      data: historicalTrades[poolId as keyof typeof historicalTrades] ?? [],
      isLoading: false,
    }),
    useGetResults: (params: Record<string, unknown>, options: { query: { enabled: boolean } }) => {
      teamQueryCalls.push({ params, enabled: options.query.enabled });
      return {
        ...(options.query.enabled
          ? teamQueryState ?? { data: liveTeamRows, isLoading: false, isError: false }
          : { data: undefined, isLoading: false, isError: false }),
        refetch: retryTeamResults,
      };
    },
    useGetResultsByOwner: () => ({ data: liveOwnerRowsOverride ?? liveOwnerRows, isLoading: false }),
    useGetBidders: () => ({
      data: [
        { id: 80, name: "Live Owner", consortium: "Zach L. / Greg K." },
        { id: 81, name: "Sam Owner", consortium: "Sam R." },
      ],
      isLoading: false,
    }),
    useGetSportPeriods: emptyQuery,
    useGetSeasons: emptyQuery,
    useGetResultsCompare: () => ({ data: undefined, isLoading: false }),
    useGetResultsAvailability: () => ({ data: availabilityData, isLoading: false }),
    useGetAuctionSummary: () => ({ data: undefined, isLoading: false }),
    useGetMtmValuation: () => ({ data: mtmValuation, isLoading: false }),
    useGetMtmSnapshots: emptyQuery,
    useGetTrades: emptyQuery,
    getGetMtmValuationQueryKey: queryKey,
    getGetResultsQueryKey: queryKey,
    getGetResultsByOwnerQueryKey: queryKey,
    getGetBiddersQueryKey: queryKey,
    getGetResultsCompareQueryKey: queryKey,
    getGetResultsAvailabilityQueryKey: queryKey,
    getGetAuctionSummaryQueryKey: queryKey,
    getGetMtmSnapshotsQueryKey: queryKey,
    getGetTradesQueryKey: queryKey,
    getGetHistoricalPoolEntriesQueryKey: queryKey,
    getGetHistoricalPoolOwnersQueryKey: queryKey,
    getGetHistoricalPoolTradesQueryKey: queryKey,
  };
});

function renderResults() {
  return render(
    <SeasonProvider>
      <AdminAccessProvider>
        <Shell>
          <Results />
        </Shell>
      </AdminAccessProvider>
    </SeasonProvider>,
  );
}

async function selectCalcutta(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByTestId("select-calcutta-desktop"));
  await user.click(await screen.findByRole("option", { name: label }));
}

describe("Results Calcutta data source", () => {
  beforeEach(() => {
    auctionOverride = null;
    mtmValuation = undefined;
    liveOwnerRowsOverride = undefined;
    availableCalcuttas = calcuttas;
    availabilityData = undefined;
    teamQueryState = undefined;
    teamQueryCalls = [];
    retryTeamResults.mockClear();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it.each([undefined, { latestPeriod: 0, previousPeriod: null }, { latestPeriod: 13, previousPeriod: 12 }])(
    "loads current Calcutta XII teams without waiting for or pinning to availability %j",
    async (availability) => {
      availableCalcuttas = [{ ...calcuttas[0], id: 67, seasonId: 2, name: "Calcutta XII", year: 2026, isActive: true, isComplete: false }];
      availabilityData = availability;
      teamQueryState = {
        data: Array.from({ length: 32 }, (_, i) => ({
          ...liveTeamRows[0],
          teamId: i + 1,
          teamName: `Current NFL Team ${i + 1}`,
          wins: 8,
          losses: 5,
        })),
        isLoading: false,
      };
      const user = userEvent.setup();
      renderResults();
      await user.click(screen.getByTestId("tab-byTeam"));

      expect(teamQueryCalls.at(-1)).toEqual({
        params: { season: 2026, calcuttaId: 67, basis: "realized" },
        enabled: true,
      });
      expect(screen.getByText("Current NFL Team 32")).toBeInTheDocument();
      expect(screen.getAllByText("8-5")).toHaveLength(32);
      expect(screen.queryByText(/Results will appear here once/)).not.toBeInTheDocument();
    },
  );

  it("shows loading rather than the empty season message before team data arrives", () => {
    teamQueryState = { data: undefined, isLoading: true };
    window.history.replaceState(null, "", "/?resultsView=byTeam");
    renderResults();
    expect(screen.getByRole("status", { name: "Loading results" })).toBeInTheDocument();
    expect(screen.queryByText(/Results will appear here once/)).not.toBeInTheDocument();
  });

  it("does not treat an unfetched team query as an unstarted season", () => {
    teamQueryState = { data: undefined, isLoading: false };
    window.history.replaceState(null, "", "/?resultsView=byTeam");
    renderResults();
    expect(screen.getByRole("status", { name: "Loading results" })).toBeInTheDocument();
    expect(screen.queryByText(/Results will appear here once/)).not.toBeInTheDocument();
  });

  it("shows a distinct team request failure and offers retry", async () => {
    teamQueryState = { data: undefined, isLoading: false, isError: true };
    window.history.replaceState(null, "", "/?resultsView=byTeam");
    const user = userEvent.setup();
    renderResults();
    expect(screen.getByRole("alert")).toHaveTextContent("Unable to load team results");
    expect(screen.queryByText(/Results will appear here once/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry team results" }));
    expect(retryTeamResults).toHaveBeenCalledOnce();
  });

  it("does not claim an empty successful team response means the season is unstarted", () => {
    teamQueryState = { data: [], isLoading: false };
    window.history.replaceState(null, "", "/?resultsView=byTeam");
    renderResults();
    expect(screen.getByText("No team results returned")).toBeInTheDocument();
    expect(screen.queryByText(/Results will appear here once/)).not.toBeInTheDocument();
  });

  it("renders normalized consortium and team rows for Calcutta III without zero-filling nulls", async () => {
    const user = userEvent.setup();
    renderResults();

    await selectCalcutta(user, "Calcutta III - NFL 2023");

    const ownerRow = await screen.findByTestId("historical-owner-row");
    expect(within(ownerRow).getByText("North Star")).toBeInTheDocument();
    expect(within(ownerRow).getAllByText("—")).toHaveLength(4);
    expect(within(ownerRow).queryByText("$0.00")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("tab-byTeam"));

    const teamRow = await screen.findByTestId("historical-team-row");
    expect(within(teamRow).getByText("Buffalo Bills")).toBeInTheDocument();
    expect(within(teamRow).getByText("North Star")).toBeInTheDocument();
    expect(within(teamRow).getAllByText("—")).toHaveLength(5);
    expect(within(teamRow).queryByText("$0.00")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("tab-historicalTrades"));

    const tradeRow = await screen.findByTestId("historical-trade-row");
    expect(within(tradeRow).getByText("Buffalo Bills")).toBeInTheDocument();
    expect(within(tradeRow).getByText("Alex Owner")).toBeInTheDocument();
    expect(within(tradeRow).getByText("Casey Owner")).toBeInTheDocument();
    expect(within(tradeRow).getByText("25.0%")).toBeInTheDocument();
  });

  it("shows the selected non-NFL pool results view without falling back to historical data", async () => {
    const user = userEvent.setup();
    renderResults();

    await selectCalcutta(user, "Calcutta I - NCAAM 2022");

    expect(await screen.findByRole("region", { name: "NCAAM results" })).toBeInTheDocument();
    expect(screen.getByText(/no auction sales yet/i)).toBeInTheDocument();
    expect(screen.getByText(/scoring, payouts and mtm are not available/i)).toBeInTheDocument();
    expect(screen.getByText("total pot")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Detail panel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "By Consortium" })).toBeInTheDocument();
    expect(screen.queryByText("Blue Bloods")).not.toBeInTheDocument();
  });

  it("shows registered consortia and owners in a draft pool before any sale", async () => {
    auctionOverride = {
      id: 60, calcuttaId: 1, status: "setup", revision: 0,
      currentLotId: null, createdAt: "2026-09-01T00:00:00Z", startedAt: null, completedAt: null,
      lots: [], sales: [], metrics: { poolSizeCents: 0, lotsSold: 0, totalLots: 0, averageSaleCents: null },
      consortia: [{ id: 70, auctionId: 60, displayName: "Draft Crew", active: 1, owners: [
        { bidderId: 81, bidderName: "Taylor", share: 0.75 },
        { bidderId: 82, bidderName: "Morgan", share: 0.25 },
      ] }],
    };
    const user = userEvent.setup();
    renderResults();
    await selectCalcutta(user, "Calcutta I - NCAAM 2022");

    const roster = await screen.findByTestId("auction-roster-summary");
    expect(within(roster).getByText("Draft Crew")).toBeInTheDocument();
    expect(within(roster).getByText("Taylor 75.00% · Morgan 25.00%")).toBeInTheDocument();
    const row = screen.getByTestId("row-consortium-0");
    expect(within(row).getByText("Draft Crew")).toBeInTheDocument();
    expect(within(row).getAllByText("—")).toHaveLength(3);
    await user.click(row);
    expect(screen.getByText(/No lot has been sold to this consortium yet/)).toBeInTheDocument();
    await user.click(screen.getByTestId("tab-byTeam"));
    expect(screen.getByTestId("auction-roster-summary")).toBeInTheDocument();
  });

  it("shows the selected NFL auction roster independently of financial owner rows", () => {
    auctionOverride = {
      id: 61, calcuttaId: 8, status: "setup", revision: 0,
      currentLotId: null, createdAt: "2026-09-01T00:00:00Z", startedAt: null, completedAt: null,
      lots: [], sales: [], metrics: { poolSizeCents: 0, lotsSold: 0, totalLots: 0, averageSaleCents: null },
      consortia: [{ id: 71, auctionId: 61, displayName: "New NFL Group", active: 1, owners: [
        { bidderId: 83, bidderName: "Jordan", share: 1 },
      ] }],
    };
    renderResults();
    const roster = screen.getByTestId("auction-roster-summary");
    expect(within(roster).getByText("New NFL Group")).toBeInTheDocument();
    expect(within(roster).getByText("Jordan 100.00%")).toBeInTheDocument();
  });

  it("keeps Calcutta VIII on live Results without the retired command-center label or Compare tab", () => {
    renderResults();

    expect(screen.queryByText("Results command center · 2025")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Compare" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("historical-results-notice")).not.toBeInTheDocument();
  });

  it("does not expose stale MTM diagnostics on Results", () => {
    mtmValuation = {
      available: true,
      mark: {
        snapshotId: 227,
        type: "canonical",
        approximate: false,
        quality: "good",
        stale: false,
        staleReasons: [],
        selectionReason: "latest append-only canonical period selection",
      },
      teams: [],
      owners: [],
      conditionalPayouts: {},
      gameEvSwings: [],
    };
    renderResults();
    expect(screen.queryByTestId("stale-mtm-warning")).not.toBeInTheDocument();
    expect(screen.queryByText(/stale market inputs/i)).not.toBeInTheDocument();
  });

  it("restores the By Team tab and originating ownership disclosure", async () => {
    window.history.replaceState(
      null,
      "",
      "/?resultsView=byTeam&returnTeamId=31&returnBidderId=80",
    );

    renderResults();

    expect(screen.getByTestId("tab-byTeam")).toHaveClass("text-primary");
    expect(
      await screen.findByRole("button", {
        name: "Zach L. / Greg K., +50.0%",
      }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("link", {
        name: "View original auction result for Buffalo Bills",
      }),
    ).toBeInTheDocument();
  });

  it("links a trade-derived consortium position to its trade instead of the auction", async () => {
    const user = userEvent.setup();
    const tradeTeam = {
      ...liveTeamRows[0],
      ownershipSegments: [{
        bidderId: 80,
        bidderName: "Live Owner",
        ownershipShare: 0.5,
        source: "trade" as const,
        tradeId: 44,
      }],
    };
    liveOwnerRowsOverride = [{
      ...liveOwnerRows[0],
      teams: [tradeTeam],
    }];
    renderResults();

    await user.click(screen.getByRole("button", { name: /Zach L\. \/ Greg K\./i }));

    expect(
      await screen.findByRole("link", {
        name: "View trade #44 for Buffalo Bills",
      }),
    ).toHaveAttribute("href", expect.stringContaining("/trades"));
    expect(
      screen.queryByRole("link", {
        name: "View original auction result for Buffalo Bills",
      }),
    ).not.toBeInTheDocument();
  });

  it("filters consortium rows without retaining non-matching co-owners", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/?resultsView=byTeam");
    renderResults();

    await user.click(
      screen.getByRole("button", { name: "One row per consortium" }),
    );
    await user.type(
      screen.getByPlaceholderText(
        "Filter by team, consortium, conference, division…",
      ),
      "Sam R",
    );

    expect(screen.getByText("Sam R.")).toBeInTheDocument();
    expect(screen.queryByText("Zach L. / Greg K.")).not.toBeInTheDocument();
    expect(screen.getByText("Buffalo Bills")).toBeInTheDocument();
  });
});