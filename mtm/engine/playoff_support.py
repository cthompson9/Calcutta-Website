"""Exact qualification witnesses for the simulator's wins/random-tiebreak rules.

Witnesses support low-prior proposal paths and proof-based target constraints.
No external optimizer is needed: game outcomes are an integral max-flow problem.
"""
from collections import deque


class _Flow:
    def __init__(self, size):
        self.edges = [[] for _ in range(size)]

    def add(self, start, end, capacity):
        forward = [end, capacity, len(self.edges[end])]
        backward = [start, 0, len(self.edges[start])]
        self.edges[start].append(forward)
        self.edges[end].append(backward)
        return forward

    def solve(self, source, sink):
        total = 0
        while True:
            levels = [-1] * len(self.edges)
            levels[source] = 0
            queue = deque([source])
            while queue:
                node = queue.popleft()
                for dest, cap, _ in self.edges[node]:
                    if cap and levels[dest] < 0:
                        levels[dest] = levels[node] + 1
                        queue.append(dest)
            if levels[sink] < 0:
                return total, {i for i, level in enumerate(levels) if level >= 0}
            offsets = [0] * len(self.edges)

            def push(node, amount):
                if node == sink:
                    return amount
                while offsets[node] < len(self.edges[node]):
                    edge = self.edges[node][offsets[node]]
                    dest, cap, reverse = edge
                    if cap and levels[dest] == levels[node] + 1:
                        sent = push(dest, min(amount, cap))
                        if sent:
                            edge[1] -= sent
                            self.edges[dest][reverse][1] += sent
                            return sent
                    offsets[node] += 1
                return 0

            while amount := push(source, len(self.edges)):
                total += amount


def qualification_witness(target, remaining, realized_wins, divisions):
    """Find a legal win-out season in which target qualifies, or prove none.

    A division berth caps the target's division rivals at its win ceiling.
    Otherwise target needs a wildcard: all but at most two non-division
    winners must be capped. Uncapped teams consume one free exemption per
    division and two additional wildcard exemptions. A failed flow's min-cut
    identifies teams of which at least one MUST be uncapped, so branching is
    exhaustive without guessing winners or enumerating all game outcomes.

    The witness uses the engine's favorable random tie resolution. It does
    not claim to implement NFL head-to-head or other official tiebreaks.
    """
    division_of = {team: div for div, teams in divisions.items() for team in teams}
    target_division = division_of[target]
    conference = target_division.split()[0]
    rivals = sorted(
        team for team, div in division_of.items()
        if team != target and div.split()[0] == conference
    )
    wins = {team: float(realized_wins.get(team, 0)) for team in division_of}
    ceiling = wins[target] + sum(
        target in (game.home, game.away) for game in remaining)
    fixed = {}
    games = []
    for i, game in enumerate(remaining):
        if target in (game.home, game.away):
            fixed[i] = target
        elif game.home in rivals and game.away in rivals:
            games.append((i, game.home, game.away))
        elif game.home in rivals:
            fixed[i] = game.away
        elif game.away in rivals:
            fixed[i] = game.home
    # Fixed outcomes only give wins to the target or another conference.
    searched = 0

    def assign(uncapped):
        nonlocal searched
        searched += 1
        nodes = {team: 1 + len(games) + i for i, team in enumerate(rivals)}
        sink = 1 + len(games) + len(rivals)
        flow = _Flow(sink + 1)
        unbounded = len(games) + 1
        for team, node in nodes.items():
            capacity = unbounded if team in uncapped else int(ceiling - wins[team])
            if capacity < 0:
                return None, {team}
            flow.add(node, sink, capacity)
        choices = []
        for gi, (index, home, away) in enumerate(games, 1):
            flow.add(0, gi, 1)
            home_edge = flow.add(gi, nodes[home], unbounded)
            flow.add(gi, nodes[away], unbounded)
            choices.append((index, home, away, home_edge))
        value, cut = flow.solve(0, sink)
        if value != len(games):
            return None, {
                team for team, node in nodes.items()
                if node in cut and team not in uncapped
            }
        return {
            **fixed,
            **{i: home if edge[1] < unbounded else away
               for i, home, away, edge in choices},
        }, set()

    # A division winner needs no wildcard exemptions.
    outside_division = frozenset(
        team for team in rivals if division_of[team] != target_division)
    witness, _ = assign(outside_division)
    if witness is not None:
        return {"status": "feasible", "route": "division", "winners": witness,
                "search_nodes": searched, "ceiling": ceiling}

    mandatory = frozenset(team for team in rivals if wins[team] > ceiling)
    visited = set()

    def search(uncapped):
        if uncapped in visited:
            return None
        visited.add(uncapped)
        occupied_divisions = {division_of[team] for team in uncapped}
        if len(uncapped) - len(occupied_divisions) > 2:
            return None
        witness, cut = assign(uncapped)
        if witness is not None:
            return witness
        # Every valid extension has to uncap at least one team in this cut.
        for team in sorted(cut, key=lambda t: (-wins[t], t)):
            witness = search(uncapped | {team})
            if witness is not None:
                return witness
        return None

    witness = search(mandatory)
    if witness is not None:
        return {"status": "feasible", "route": "wildcard", "winners": witness,
                "search_nodes": searched, "ceiling": ceiling}
    return {"status": "infeasible", "route": None, "winners": {},
            "search_nodes": searched, "ceiling": ceiling}


def nonqualification_witness(target, remaining, realized_wins, divisions,
                             max_nodes=20000):
    """Can target miss with adverse random ties? Exact bounded lower-demand flow.

    Losing out is optimal for missing. Give every rival all cross-conference
    wins. To miss, a division rival must tie/exceed target and at least three
    additional teams beyond one winner per occupied division must do so.
    Search required sets, pruning an entire branch when its win demands cannot
    be served by the remaining intra-conference games. A budget exhaustion is
    UNKNOWN, never a clinch. No finite Monte Carlo observations enter this proof.
    """
    division_of = {t: d for d, members in divisions.items() for t in members}
    own = division_of[target]
    conf = own.split()[0]
    rivals = {t for t, d in division_of.items()
              if t != target and d.split()[0] == conf}
    wins = dict(realized_wins)
    games = []
    for game in remaining:
        if game.home in rivals and game.away in rivals:
            games.append((game.home, game.away))
        elif game.home in rivals:
            wins[game.home] += 1
        elif game.away in rivals:
            wins[game.away] += 1
    floor = realized_wins[target]
    demand = {t: max(0, int(floor - wins[t])) for t in rivals}
    candidates = sorted(
        (t for t in rivals if demand[t] <= sum(t in g for g in games)),
        key=lambda t: (demand[t], -wins[t], t))
    searched = 0

    def assign(required):
        nodes = {t: 1 + len(games) + i for i, t in enumerate(required)}
        sink = 1 + len(games) + len(required)
        flow = _Flow(sink + 1)
        for t, node in nodes.items():
            flow.add(node, sink, demand[t])
        for i, (home, away) in enumerate(games, 1):
            flow.add(0, i, 1)
            for t in (home, away):
                if t in nodes:
                    flow.add(i, nodes[t], 1)
        return flow.solve(0, sink)[0] == sum(demand[t] for t in required)

    def sufficient(required):
        occupied = {division_of[t] for t in required}
        return own in occupied and len(required) - len(occupied) >= 3

    def search(required, start):
        nonlocal searched
        if not sufficient(required + candidates[start:]):
            return False
        searched += 1
        if searched > max_nodes:
            raise TimeoutError
        if not assign(required):
            return False
        if sufficient(required):
            return True
        # A minimal losing set has at most four division winners + 3 wildcards.
        if len(required) == 7:
            return False
        return any(search(required + [candidates[i]], i + 1)
                   for i in range(start, len(candidates)))

    try:
        possible = search([], 0)
    except TimeoutError:
        return {"status": "unknown", "search_nodes": searched,
                "reason": "nonqualification proof budget exhausted", "floor": floor}
    return {"status": "feasible" if possible else "infeasible",
            "search_nodes": searched, "floor": floor}
