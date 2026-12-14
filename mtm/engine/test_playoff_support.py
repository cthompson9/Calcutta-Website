"""General rare-event support checks; run with python -m unittest discover."""
import itertools
import random
import unittest

import numpy as np

import simulate
from playoff_support import qualification_witness


def league():
    divisions = {
        f"{conf} D{d}": [f"{conf}{d}{i}" for i in range(4)]
        for conf in ("AFC", "NFC") for d in range(4)
    }
    teams = [t for members in divisions.values() for t in members]
    return teams, divisions


def qualifies(target, wins, divisions):
    """Independent qualification test with a favorable target tiebreak."""
    division = next(div for div, members in divisions.items() if target in members)
    if all(wins[t] <= wins[target] for t in divisions[division]):
        return True
    ahead = {
        t for div, members in divisions.items() if div.split()[0] == division.split()[0]
        for t in members if wins[t] > wins[target]
    }
    divisions_ahead = sum(
        bool(ahead.intersection(members))
        for div, members in divisions.items() if div.split()[0] == division.split()[0]
    )
    return len(ahead) - divisions_ahead <= 2


class QualificationWitnessTests(unittest.TestCase):
    def test_matches_exhaustive_outcomes_for_all_teams(self):
        """768 team/seasons, independently checking every remaining outcome."""
        teams, divisions = league()
        rng = random.Random(9913)
        routes = set()
        infeasible = 0
        for fixture in range(24):
            actuals = {t: rng.randrange(0, 5) for t in teams}
            games = [simulate.Game(*rng.sample(teams, 2)) for _ in range(8)]
            completions = []
            for outcomes in itertools.product((0, 1), repeat=len(games)):
                wins = dict(actuals)
                for outcome, game in zip(outcomes, games):
                    wins[game.home if outcome == 0 else game.away] += 1
                completions.append(wins)
            for target in teams:
                with self.subTest(fixture=fixture, target=target):
                    expected = any(qualifies(target, wins, divisions) for wins in completions)
                    result = qualification_witness(target, games, actuals, divisions)
                    self.assertEqual(result["status"] == "feasible", expected)
                    self.assertEqual(result, qualification_witness(
                        target, games, actuals, divisions))
                    if not expected:
                        infeasible += 1
                        continue
                    routes.add(result["route"])
                    wins = dict(actuals)
                    for i, game in enumerate(games):
                        winner = result["winners"].get(i, game.home)
                        self.assertIn(winner, (game.home, game.away))
                        wins[winner] += 1
                    self.assertTrue(qualifies(target, wins, divisions))
                    self.assertEqual(sum(wins.values()), sum(actuals.values()) + len(games))
        self.assertEqual(routes, {"division", "wildcard"})
        self.assertGreater(infeasible, 0)

    def test_all_teams_receive_every_positive_stage_support(self):
        """Rename and rotate the long shot through every slot, not named teams."""
        teams, divisions = league()
        stages = ("berth", "divisional", "conference", "sb_berth", "sb_win")
        inventory = (14, 8, 4, 2, 1)
        targets = {t: dict(zip(stages, (n / 32 for n in inventory))) for t in teams}
        for target in teams:
            conf = target[:3]
            other_conf = "NFC" if conf == "AFC" else "AFC"
            members = [t for t in teams if t.startswith(conf) and t != target]
            # Target must win out; no division route exists. Enough same-
            # conference teams can be kept at its ceiling for a wildcard.
            target_div = next(div for div, ts in divisions.items() if target in ts)
            actuals = dict.fromkeys(teams, 0)
            actuals[next(t for t in divisions[target_div] if t != target)] = 3
            opponents = [t for t in teams if t.startswith(other_conf)]
            games = [simulate.Game(target, opponents[0])] + [
                simulate.Game(t, opponents[(i + 1) % 16]) for i, t in enumerate(members)
            ]
            ratings = {t: (-1000 if t.startswith(other_conf) else 0) for t in teams}
            with self.subTest(target=target):
                result = simulate.monte_carlo(
                    ratings, games, actuals, divisions, runs=96,
                    support_runs_per_team=3, seed=9913, stage_targets=targets,
                    calibration_iters=0)
                support = result["support_sampling"]
                self.assertEqual(support["qualification"][target]["status"], "feasible")
                for stage in stages:
                    self.assertGreater(
                        support["target_support"][f"{target}:{stage}"]["support_path_count"], 0)

    def test_mathematically_eliminated_team_is_not_inserted(self):
        teams, divisions = league()
        target = teams[0]
        actuals = {t: (0 if t == target else 10) for t in teams}
        result = qualification_witness(target, [], actuals, divisions)
        self.assertEqual(result["status"], "infeasible")
        self.assertEqual(result["winners"], {})
        targets = {
            t: dict(berth=14/32, divisional=8/32, conference=4/32,
                    sb_berth=2/32, sb_win=1/32) for t in teams
        }
        result = simulate.monte_carlo(
            dict.fromkeys(teams, 0), [], actuals, divisions, runs=2000,
            support_runs_per_team=3, stage_targets=targets)
        self.assertEqual(result["effective_stage_targets"][target], dict.fromkeys(targets[target], 0))
        self.assertEqual(result["stage_probs"][target], dict.fromkeys(targets[target], 0))
        self.assertTrue(result["calibration_converged"])

    def test_flow_branches_over_competing_wildcard_races(self):
        teams, divisions = league()
        target = "AFC00"
        actuals = dict.fromkeys(teams, 2)
        actuals["AFC01"] = 3
        # No division route exists. Rivals are all at the target's ceiling,
        # and every outcome must make someone finish above it. Max-flow must
        # distribute eight coupled games into a valid set of exemptions.
        pairs = [
            ("AFC02", "AFC10"), ("AFC03", "AFC10"),
            ("AFC11", "AFC20"), ("AFC12", "AFC20"),
            ("AFC21", "AFC30"), ("AFC22", "AFC30"),
            ("AFC13", "AFC31"), ("AFC23", "AFC32"),
        ]
        games = [simulate.Game(a, b) for a, b in pairs]
        result = qualification_witness(target, games, actuals, divisions)
        self.assertEqual(result["status"], "feasible")
        self.assertEqual(result["route"], "wildcard")
        self.assertGreater(result["search_nodes"], 2)
        final = dict(actuals)
        for winner in result["winners"].values():
            final[winner] += 1
        self.assertTrue(qualifies(target, final, divisions))

    def test_win_band_projection_preserves_mass_and_settled_zeros(self):
        weights = np.asarray([1., 1., 1., 0.])
        values = np.asarray([0., .5, 1., 1.])
        simulate._project_weighted_mean(weights, values, .54995)
        self.assertAlmostEqual(float(np.sum(weights)), 3)
        self.assertAlmostEqual(float(np.dot(weights, values) / np.sum(weights)), .54995)
        self.assertEqual(weights[-1], 0)
        with self.assertRaisesRegex(ValueError, "no feasible simulated support"):
            simulate._project_weighted_mean(np.asarray([1., 0.]), np.asarray([0., 1.]), .5)

    def test_joint_calibration_keeps_win_and_playoff_bands(self):
        teams, divisions = league()
        home, away = teams[0], teams[16]
        games = [simulate.Game(home, away)]
        actuals = dict.fromkeys(teams, 0)
        base = simulate.monte_carlo(actuals, games, actuals, divisions, runs=2000, seed=9)
        result = simulate.monte_carlo(
            actuals, games, actuals, divisions, runs=2000, seed=9,
            stage_targets=base["stage_probs"], calibration_tolerance=.1,
            remaining_win_targets={home: .7, away: .3})
        self.assertTrue(result["calibration_converged"])
        self.assertGreater(result["calibration_diagnostics"]["counters"][
            "win_band_projected_updates"], 0)
        self.assertTrue(all(abs(v) <= .1 for v in result["calibration_residuals"].values()))
        self.assertTrue(all(
            abs(v) <= .1 for v in result["calibration_diagnostics"][
                "final_win_probability_residuals"].values()))

    def test_settled_later_round_zero_keeps_earlier_support(self):
        teams, divisions = league()
        targets = {
            t: dict(berth=14/32, divisional=8/32, conference=4/32,
                    sb_berth=2/32, sb_win=1/32) for t in teams
        }
        target = teams[0]
        targets[target]["sb_win"] = 0
        result = simulate.monte_carlo(
            dict.fromkeys(teams, 0), [], dict.fromkeys(teams, 0), divisions,
            runs=96, support_runs_per_team=3, seed=9913,
            stage_targets=targets, calibration_iters=0)
        support = result["support_sampling"]["target_support"]
        self.assertGreater(support[f"{target}:sb_berth"]["positive_weight_path_count"], 0)
        self.assertEqual(support[f"{target}:sb_win"]["positive_weight_path_count"], 0)


if __name__ == "__main__":
    unittest.main()
