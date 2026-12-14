"""Audited mathematical facts, independent of prices and Monte Carlo samples."""
from __future__ import annotations

import hashlib
import json
import math

import playoffs
from playoff_support import qualification_witness, nonqualification_witness

METHOD = "schedule-wins-random-tiebreak-proof-v1"
INVENTORY = dict(zip(playoffs.STAGES, (14, 8, 4, 2, 1)))


def schedule_facts(teams, remaining, realized, divisions):
    """Prove elimination/clinch only for the simulator's supported NFL model."""
    wins = {t: (v.get("wins", 0) if isinstance(v, dict) else v)
            for t, v in realized.items()}
    members = [t for ts in divisions.values() for t in ts]
    conferences = {d.split()[0] for d in divisions}
    valid = (len(teams) == 32 and len(divisions) == 8
             and all(len(ts) == 4 for ts in divisions.values())
             and len(conferences) == 2
             and all(sum(d.split()[0] == c for d in divisions) == 4 for c in conferences)
             and len(set(members)) == 32 and set(members) == set(teams)
             and set(wins) == set(teams)
             and all(isinstance(w, (int, float)) and math.isfinite(w)
                     and w >= 0 and int(w) == w for w in wins.values())
             and all(g.home in wins and g.away in wins and g.home != g.away
                     for g in remaining))
    evidence = {"realized_wins": wins, "divisions": divisions,
                "remaining_schedule": [vars(g) for g in remaining]}
    digest = hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()
    proofs, fixed = {}, {}
    for team in teams:
        proof = {"method": METHOD, "evidence_sha256": digest,
                 "qualification": {"status": "unknown"},
                 "nonqualification": {"status": "unknown"},
                 "scope": "simulator wins and random tiebreaks; not official NFL tiebreaks"}
        facts = {}
        if valid:
            qualification = qualification_witness(team, remaining, wins, divisions)
            proof["qualification"] = qualification
            if qualification["status"] == "infeasible":
                facts = dict.fromkeys(playoffs.STAGES, 0.0)
            else:
                missing = nonqualification_witness(team, remaining, wins, divisions)
                proof["nonqualification"] = missing
                if missing["status"] == "infeasible":
                    facts["berth"] = 1.0
                # Only a guaranteed #1 seed fixes divisional reach; a berth
                # clinch says nothing about winning any subsequent game.
                conf = next(d.split()[0] for d, ts in divisions.items() if team in ts)
                rivals = [t for d, ts in divisions.items() if d.split()[0] == conf
                          for t in ts if t != team]
                if all(wins[team] > wins[t] + sum(
                        t in (g.home, g.away) for g in remaining) for t in rivals):
                    facts.update(berth=1.0, divisional=1.0)
                    proof["guaranteed_top_seed"] = True
        else:
            proof["reason"] = "unsupported or incomplete schedule/model inputs"
        proofs[team], fixed[team] = proof, facts
    return fixed, proofs


def prepare_targets(teams, remaining, realized, divisions, quotes, *,
                    verified=None, settlement_evidence=None,
                    reference_policy=True, inventory=None):
    """Preserve raw inputs and power-normalize effective quotes with hard facts."""
    verified = verified or {}
    fixed, proofs = schedule_facts(teams, remaining, realized, divisions)
    exclusive, alphas, reach_fixed, reach_raw, audit = {}, {}, {}, {}, {}
    for team in teams:
        original = {k: float(quotes[team].get(k, 0)) for k in playoffs.ELIM_ORDER}
        effective = dict(original)
        flags = {k: bool(verified.get(team, {}).get(k, False)) for k in playoffs.ELIM_ORDER}
        if any(flags[k] and original[k] not in (0, 1) for k in flags):
            raise ValueError(f"data-integrity error: nonbinary verified settlement for {team}")
        # Translate cumulative schedule facts into their impossible exclusive
        # partitions. Elimination fixes the entire exclusive distribution.
        derived = {}
        for stage, value in fixed[team].items():
            index = playoffs.STAGES.index(stage) + 1
            if value == 1:
                derived.update({k: 0.0 for k in playoffs.ELIM_ORDER[:index]})
            else:
                derived.update({k: 0.0 for k in playoffs.ELIM_ORDER[index:]})
                if stage == "berth":
                    derived["no_playoffs"] = 1.0
        for outcome, value in derived.items():
            if flags[outcome] and original[outcome] != value:
                raise ValueError(
                    f"data-integrity error: verified settlement contradicts schedule proof "
                    f"for {team}:{outcome}; settlement={original[outcome]}, proof={value}")
            effective[outcome], flags[outcome] = value, True
        # A settled YES in an exhaustive exclusive family also proves the
        # other outcomes NO. Settled NO alone does not fix other outcomes.
        yes = [k for k in flags if flags[k] and effective[k] == 1]
        if len(yes) > 1:
            raise ValueError(f"data-integrity error: contradictory verified outcomes for {team}")
        if all(flags.values()) and sum(effective.values()) != 1:
            raise ValueError(f"data-integrity error: verified outcomes are not exhaustive for {team}")
        if yes:
            for k in flags:
                if k != yes[0]:
                    effective[k], flags[k] = 0.0, True
        if reference_policy or any(flags.values()):
            normalized = playoffs.normalize_exclusive(effective, flags)
            exclusive[team], alphas[team] = normalized["probabilities"], normalized["alpha"]
        else:
            exclusive[team] = effective
        reach_raw[team] = playoffs.reach_from_elimination(exclusive[team])
        reach_fixed[team] = {}
        for i, stage in enumerate(playoffs.STAGES, 1):
            # Either the suffix is fully settled, or its complementary
            # prefix is fixed at zero (e.g. settled no_playoffs=0).
            suffix, prefix = playoffs.ELIM_ORDER[i:], playoffs.ELIM_ORDER[:i]
            reach_fixed[team][stage] = (
                all(flags[k] for k in suffix)
                or all(flags[k] and effective[k] == 0 for k in prefix))
            if all(flags[k] and effective[k] == 0 for k in prefix):
                reach_raw[team][stage] = 1.0
            elif all(flags[k] for k in suffix):
                reach_raw[team][stage] = sum(effective[k] for k in suffix)
        audit[team] = {
            "original_exclusive_targets": original,
            "original_reach_targets": playoffs.reach_from_elimination(original),
            "effective_exclusive_inputs": effective,
            "verified_settlement_facts": verified.get(team, {}),
            "settlement_evidence": (settlement_evidence or {}).get(team, {}),
            "schedule_fixed_reach": fixed[team],
            "proof": proofs[team],
            "override_reason": ("proven_elimination" if fixed[team].get("berth") == 0
                                else "proven_clinching" if fixed[team] else None),
            "severity": "informational",
        }
    norm = playoffs.normalize_all(
        reach_raw, inventory or INVENTORY, fixed=reach_fixed,
        method_version="reference-mark-power-v1" if reference_policy else "normalized-point-v2")
    for team in teams:
        audit[team]["effective_reach_targets"] = norm["probs"][team]
        audit[team]["effective_exclusive_targets"] = norm["exclusive"][team]
        audit[team]["fixed_reach"] = reach_fixed[team]
    return norm, exclusive, alphas, {"method": METHOD, "teams": audit}


def adjust_direct_targets(teams, remaining, realized, divisions, targets):
    """Safety boundary for direct simulator users supplying cumulative targets."""
    fixed, proofs = schedule_facts(teams, remaining, realized, divisions)
    if not any(fixed.values()):
        return targets, {"method": METHOD, "proofs": proofs}
    adjusted = {t: {**targets[t], **fixed[t]} for t in teams}
    norm = playoffs.normalize_all(
        adjusted, INVENTORY,
        fixed={t: {s: s in fixed[t] for s in playoffs.STAGES} for t in teams})
    return norm["probs"], {"method": METHOD, "teams": {
        t: {"original_reach_targets": targets[t],
            "effective_reach_targets": norm["probs"][t],
            "schedule_fixed_reach": fixed[t], "proof": proofs[t]}
        for t in teams}}
