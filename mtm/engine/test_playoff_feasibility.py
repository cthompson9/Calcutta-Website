"""Proof/normalization regressions: no network, database, or publication."""
import copy
import itertools
import json
import random
import unittest
from unittest.mock import patch

import playoffs
import simulate
import playoff_feasibility as feasibility
from playoff_support import nonqualification_witness
from test_playoff_support import league


def fixture():
    teams, divisions = league()
    realized = dict.fromkeys(teams, 0)
    quotes = {t: dict(zip(playoffs.ELIM_ORDER, (.6, .1, .1, .1, .05, .05)))
              for t in teams}
    return teams, divisions, realized, quotes


def can_miss(target, wins, divisions):
    """Independent adverse-tie rank oracle, used only by exhaustive tests."""
    own = next(d for d, ts in divisions.items() if target in ts)
    ahead = {t for d, ts in divisions.items() if d.split()[0] == own.split()[0]
             for t in ts if t != target and wins[t] >= wins[target]}
    if not ahead.intersection(divisions[own]):
        return False
    occupied = {d for d, ts in divisions.items() if ahead.intersection(ts)}
    return len(ahead) - len(occupied) >= 3


class PlayoffFeasibilityTests(unittest.TestCase):
    def prepare(self, realized=None, quotes=None, games=None, verified=None):
        teams, divisions, default_realized, default_quotes = fixture()
        return feasibility.prepare_targets(
            teams, games or [], realized or default_realized, divisions,
            quotes or default_quotes, verified=verified)

    def assert_inventory(self, norm):
        for stage, total in feasibility.INVENTORY.items():
            self.assertAlmostEqual(sum(p[stage] for p in norm["probs"].values()), total, places=7)
        for p in norm["probs"].values():
            values = [1] + [p[s] for s in playoffs.STAGES] + [0]
            self.assertTrue(all(a >= b for a, b in zip(values, values[1:])))

    def test_nonqualification_proof_matches_exhaustive_schedule_and_adverse_ties(self):
        teams, divisions, _, _ = fixture()
        rng = random.Random(1881)
        for _ in range(20):
            actual = {t: rng.randrange(6) for t in teams}
            games = [simulate.Game(*rng.sample(teams, 2)) for _ in range(6)]
            completions = []
            for outcomes in itertools.product((0, 1), repeat=len(games)):
                wins = dict(actual)
                for code, game in zip(outcomes, games):
                    wins[game.home if code == 0 else game.away] += 1
                completions.append(wins)
            for target in teams:
                expected = any(can_miss(target, wins, divisions) for wins in completions)
                proof = nonqualification_witness(target, games, actual, divisions)
                self.assertNotEqual(proof["status"], "unknown")
                self.assertEqual(proof["status"] == "feasible", expected, (target, actual))

    def test_stale_last_bid_cent_carried_and_zero_epsilon_all_lose_to_proof(self):
        teams, _, realized, quotes = fixture()
        eliminated = teams[0]
        realized.update(dict.fromkeys(teams, 10))
        realized[eliminated] = 0
        for method, price in (("last_in_book", .05), ("bid_plus_cent", .01),
                              ("carried_forward", .2), ("zero_price_epsilon", 0)):
            with self.subTest(method=method):
                quotes[eliminated] = dict.fromkeys(playoffs.ELIM_ORDER, price)
                original = copy.deepcopy(quotes)
                norm, _, _, audit = self.prepare(realized, quotes)
                self.assertEqual(quotes, original)
                self.assertEqual(norm["exclusive"][eliminated],
                                 {k: float(k == "no_playoffs") for k in playoffs.ELIM_ORDER})
                self.assertEqual(norm["probs"][eliminated], dict.fromkeys(playoffs.STAGES, 0))
                row = audit["teams"][eliminated]
                self.assertEqual(row["original_exclusive_targets"], original[eliminated])
                self.assertEqual(row["override_reason"], "proven_elimination")
                self.assertEqual(row["severity"], "informational")
                self.assertEqual(row["proof"]["qualification"]["status"], "infeasible")
                self.assertEqual(len(row["proof"]["evidence_sha256"]), 64)
                json.dumps(audit)
                self.assert_inventory(norm)

    def test_multiple_eliminations_conserve_joint_brackets_and_pool(self):
        teams, divisions, realized, quotes = fixture()
        realized.update(dict.fromkeys(teams, 10))
        eliminated = [teams[0], teams[1], teams[16], teams[17]]
        realized.update(dict.fromkeys(eliminated, 0))
        norm, _, _, audit = self.prepare(realized, quotes)
        self.assert_inventory(norm)
        rubric = {"banked": 150, "per_win": 10, "per_pt_diff": 1,
                  "bonuses": dict(zip(playoffs.STAGES, (50, 100, 200, 400, 800)))}
        result = simulate.monte_carlo(
            dict.fromkeys(teams, 0), [], realized, divisions, runs=2500, seed=33,
            rubric=rubric, pot=97625, stage_targets=norm["probs"],
            playoff_target_audit=audit, support_runs_per_team=13,
            return_path_library=True, calibration_tolerance=.05)
        self.assertTrue(result["calibration_converged"])
        for team in eliminated:
            self.assertEqual(result["stage_probs"][team], dict.fromkeys(playoffs.STAGES, 0))
        for path in result["path_library"]:
            self.assertAlmostEqual(sum(path["payout"].values()), 97625, places=7)
            for s, count in feasibility.INVENTORY.items():
                self.assertEqual(sum(p[s] for p in path["advancement"].values()), count)
            for p in path["advancement"].values():
                values = [p[s] for s in playoffs.STAGES]
                self.assertTrue(all(a >= b for a, b in zip(values, values[1:])))

    def test_clinched_berth_does_not_fix_later_stages(self):
        teams, divisions, realized, _ = fixture()
        realized[teams[0]] = 10
        # Own division is won, but another conference rival can be #1.
        realized[teams[4]] = 11
        norm, _, _, audit = self.prepare(realized)
        row = audit["teams"][teams[0]]
        self.assertEqual(row["schedule_fixed_reach"], {"berth": 1})
        self.assertEqual(norm["probs"][teams[0]]["berth"], 1)
        self.assertTrue(all(0 < norm["probs"][teams[0]][s] < 1 for s in playoffs.STAGES[1:]))
        self.assertFalse(norm["fixed_facts"][teams[0]]["divisional"])
        self.assert_inventory(norm)
        result = simulate.monte_carlo(
            dict.fromkeys(teams, 0), [], realized, divisions, runs=2500, seed=33,
            stage_targets=norm["probs"], playoff_target_audit=audit,
            support_runs_per_team=13, calibration_tolerance=.05)
        self.assertTrue(result["calibration_converged"])
        self.assertEqual(result["stage_probs"][teams[0]]["berth"], 1)
        self.assertTrue(0 < result["stage_probs"][teams[0]]["divisional"] < 1)

    def test_guaranteed_top_seed_fixes_bye_but_not_conference(self):
        teams, _, realized, _ = fixture()
        realized[teams[0]] = 10
        norm, _, _, audit = self.prepare(realized)
        row = audit["teams"][teams[0]]
        self.assertEqual(row["schedule_fixed_reach"], {"berth": 1, "divisional": 1})
        self.assertEqual(norm["probs"][teams[0]]["divisional"], 1)
        self.assertFalse(norm["fixed_facts"][teams[0]]["conference"])
        self.assert_inventory(norm)

    def test_verified_settlement_conflict_is_data_integrity_error(self):
        teams, _, realized, quotes = fixture()
        realized.update(dict.fromkeys(teams, 10))
        realized[teams[0]] = 0
        quotes[teams[0]]["wild_card"] = 1
        with self.assertRaisesRegex(ValueError, "data-integrity.*verified settlement contradicts"):
            self.prepare(realized, quotes, verified={teams[0]: {"wild_card": True}})

    def test_verified_settlement_zero_cannot_override_proven_clinch(self):
        teams, _, realized, quotes = fixture()
        realized[teams[0]] = 10
        quotes[teams[0]]["no_playoffs"] = 1
        with self.assertRaisesRegex(ValueError, "data-integrity.*verified settlement contradicts"):
            self.prepare(realized, quotes, verified={teams[0]: {"no_playoffs": True}})

    def test_settled_no_playoffs_no_fixes_berth_only_and_remains_exact(self):
        teams, _, _, quotes = fixture()
        quotes[teams[0]]["no_playoffs"] = 0
        norm, _, _, _ = self.prepare(quotes=quotes, verified={teams[0]: {"no_playoffs": True}})
        self.assertEqual(norm["probs"][teams[0]]["berth"], 1)
        self.assertTrue(norm["fixed_facts"][teams[0]]["berth"])
        self.assertFalse(norm["fixed_facts"][teams[0]]["divisional"])
        self.assert_inventory(norm)

    def test_settled_yes_exhausts_exclusive_family(self):
        teams, _, _, quotes = fixture()
        quotes[teams[0]]["wild_card"] = 1
        norm, _, _, _ = self.prepare(quotes=quotes, verified={teams[0]: {"wild_card": True}})
        self.assertEqual(norm["probs"][teams[0]]["berth"], 1)
        self.assertEqual(norm["probs"][teams[0]]["divisional"], 0)
        self.assert_inventory(norm)

    def test_unknown_proofs_never_manufacture_fixed_facts(self):
        teams, divisions, realized, _ = fixture()
        divisions = dict(list(divisions.items())[:-1])  # incomplete model
        fixed, proofs = feasibility.schedule_facts(teams, [], realized, divisions)
        self.assertTrue(all(not p for p in fixed.values()))
        self.assertTrue(all(p["qualification"]["status"] == "unknown" for p in proofs.values()))
        self.assertEqual(nonqualification_witness(
            teams[0], [], realized, fixture()[1], max_nodes=0)["status"], "unknown")

    def test_feasible_zero_pilot_hits_and_unknown_still_fail_closed(self):
        teams, divisions, realized, _ = fixture()
        targets = {t: {s: n / 32 for s, n in feasibility.INVENTORY.items()} for t in teams}
        # With no support budget, a single sample cannot establish all targets.
        for unknown in (False, True):
            with self.subTest(unknown=unknown):
                def proof(*args):
                    return ({t: {} for t in teams},
                            {t: {"qualification": {"status": "unknown"}} for t in teams})
                context = patch.object(feasibility, "schedule_facts", side_effect=proof if unknown else feasibility.schedule_facts)
                with context, self.assertRaisesRegex(ValueError, "no simulated support"):
                    simulate.monte_carlo(realized, [], realized, divisions,
                                         stage_targets=targets, runs=1, seed=41)

    def test_unrelated_calibration_failure_remains_fatal(self):
        from test_smoke import _longshot_fixture
        # Existing solver's non-convergence is still a hard failure; no
        # feasibility override changes calibration tolerances or success flags.
        teams, divisions, ratings, games, realized, targets, _ = _longshot_fixture()
        # Both AFC teams have support, but cannot BOTH be AFC champion on
        # one legal path. Keep global inventories and nested targets valid.
        favored = teams[:2]
        for t in teams:
            targets[t] = {
                s: ((.45 if s == "sb_win" else .9) if t in favored else
                    (n - (0.9 if s == "sb_win" else 1.8)) / 30)
                for s, n in feasibility.INVENTORY.items()
            }
        result = simulate.monte_carlo(
            ratings, games, realized, divisions, runs=1000, stage_targets=targets,
            calibration_iters=20, support_runs_per_team=13)
        self.assertFalse(result["calibration_converged"])
        self.assertIn(result["calibration_diagnostics"]["classification"],
                      {"incomplete", "plateau", "oscillation"})


if __name__ == "__main__":
    unittest.main()
