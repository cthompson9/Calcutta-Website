import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MlbResults } from "./MlbResults";

const state = vi.hoisted(() => ({
  adminKey: null as string | null,
  status: "partial",
  stale: true,
}));
vi.mock("@/hooks/useAdminAccess", () => ({
  useAdminAccess: () => ({ adminKey: state.adminKey }),
}));
vi.mock("@workspace/api-client-react", () => ({
  getGetMlbResultsQueryKey: () => ["mlb-results", 2061],
  useGetMlbResults: () => ({
    data: {
      status: state.status, pot: 21460, earnedPoints: null, provisionalPoints: null,
      dollarsPerPoint: null, tournamentComplete: false,
      reasons: ["Postseason discovery is incomplete (7/22 days)."],
      teams: [], consortia: [], series: [], rounds: [], rules: [],
      mtmReason: "Realized results only.",
      refresh: {
        enabled: true, stale: state.stale, lastSuccess: "2026-10-06T20:00:00Z",
        lastAttempt: "2026-10-06T20:00:00Z", lastFailure: null, nextRetry: null,
        coveredDays: 7, requiredDays: 22, sourceUrl: "https://example.com/results",
      },
    },
    isLoading: false, error: null, refetch: vi.fn(), isFetching: false,
  }),
}));
const calcutta = {
  id: 2061, seasonId: 2, name: "Calcutta XIII", sport: "MLB", year: 2026,
  isActive: true, isComplete: false, isCanonical: false,
};

describe("MLB diagnostic banners", () => {
  beforeEach(() => {
    state.adminKey = null;
    state.status = "partial";
    state.stale = true;
  });
  it("hides stale and partial banners for public visitors without inventing financial values", () => {
    render(<MlbResults calcutta={calcutta} />);
    expect(screen.queryByTestId("mlb-stale")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mlb-status-banner")).not.toBeInTheDocument();
    expect(screen.getByTestId("text-mlb-rate")).toHaveTextContent("—");
  });
  it("shows both banners only while admin mode is unlocked and hides them again on locking", () => {
    const view = render(<MlbResults calcutta={calcutta} />);
    state.adminKey = "test-admin";
    view.rerender(<MlbResults calcutta={calcutta} />);
    expect(screen.getByTestId("mlb-stale")).toBeInTheDocument();
    expect(screen.getByTestId("mlb-status-banner")).toHaveTextContent("Partial coverage");
    state.adminKey = null;
    view.rerender(<MlbResults calcutta={calcutta} />);
    expect(screen.queryByTestId("mlb-stale")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mlb-status-banner")).not.toBeInTheDocument();
  });
  it("keeps a genuine results-unavailable message visible for public visitors", () => {
    state.status = "unavailable";
    render(<MlbResults calcutta={calcutta} />);
    expect(screen.getByTestId("mlb-status-banner")).toHaveTextContent("Results unavailable");
    expect(screen.queryByTestId("mlb-stale")).not.toBeInTheDocument();
  });
  it("does not show a stale banner to admins when the data is not stale", () => {
    state.adminKey = "test-admin";
    state.stale = false;
    render(<MlbResults calcutta={calcutta} />);
    expect(screen.queryByTestId("mlb-stale")).not.toBeInTheDocument();
  });
});
