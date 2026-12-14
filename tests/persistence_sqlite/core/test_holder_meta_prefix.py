"""The store holder's ``state_meta`` prefix read: nothing for an empty prefix, the same rows in the same order as
the literal, ASCII-case-folding ``LIKE`` table scan it replaced, and primary-key range seeks instead of that scan."""
import random

import pytest

from persistence.sqlite._holder import _meta_prefix_ranges, _next_text
from persistence.sqlite._state.common import escape_like
from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_holder import raw_holder


def test_empty_prefix(tmp_path):
    with open_persistence(profile_scope(home=tmp_path)) as store:
        store.state_meta.set("loop:s1", "1")
        assert raw_holder(store).list_meta_prefix("") == []


def _like_scan(holder, prefix):
    """The pre-range query: a literal LIKE over the whole table, in table order."""
    rows = holder._read_all("SELECT key, value FROM state_meta WHERE key LIKE ? ESCAPE '\\'",
                            (escape_like(prefix) + "%",))
    return [(row[0], row[1]) for row in rows]


_ALPHABET = ["a", "A", "b", "B", "l", "L", "o", "O", "p", "P", "z", "Z", ":", "%", "_", "\\", ".", "-", "0", "[",
             "`", "{", "\x7f", "é", "É", "ß", "\ud7ff", "\ue000", "\U0010ffff", "\x00"]


def _word(rng, n):
    return "".join(rng.choice(_ALPHABET) for _ in range(n))


def test_matches_like_scan_rows_and_order(tmp_path):
    rng = random.Random(20261214)
    fixed = ["loop:s1", "LOOP:s2", "LoOp:s3", "loop;", "loop", "loo", "loopx:s", "heartbeat:a", "HEARTBEAT:b",
             "heartbeaT:c", "heartbeat;", "k_1", "k%1", "k11", "kx1", "k\\1", "k\\\\1", "a%b", "a_b", "aXb",
             "Ölpreis", "ölpreis", "\U0010ffff", "\U0010ffffa", "x\U0010ffff\U0010ffff", "y", "\ud7ff\ud7ff",
             "\ue000x", "ß:1", "SS:1", "a", "a\x00b", "lo\x00op:"]
    keys = fixed + [_word(rng, rng.randint(1, 7)) for _ in range(600)]
    prefixes = ["loop:", "LOOP:", "heartbeat:", "HeartBeat:", "k_", "k%", "k\\", "k\\\\", "a_", "a%", "%", "_", "\\",
                "ö", "Ö", "ß", "\U0010ffff", "x\U0010ffff", "\ud7ff", "\ue000", "lo", "zz", "\x00", "a\x00",
                "abcdefgh"]
    prefixes += [_word(rng, rng.randint(1, 6)) for _ in range(300)]
    prefixes += [key[:rng.randint(1, len(key))] for key in rng.sample(keys, 200)]
    with open_persistence(profile_scope(home=tmp_path)) as store:
        for i, key in enumerate(keys):
            store.state_meta.set(key, str(i))
        for key in rng.sample(keys, 50):  # an upsert keeps the key's place
            store.state_meta.set(key, "updated")
        holder = raw_holder(store)
        matched = 0
        for prefix in prefixes:
            expected = _like_scan(holder, prefix)
            assert holder.list_meta_prefix(prefix) == expected, repr(prefix)
            matched += len(expected)
        assert matched > 500  # the fuzz exercised real matches, not only empty reads


def test_reads_insertion_order_not_key_order(tmp_path):
    with open_persistence(profile_scope(home=tmp_path)) as store:
        for key in ("loop:c", "LOOP:a", "loop:b"):
            store.state_meta.set(key, key)
        store.state_meta.set("loop:c", "again")
        assert raw_holder(store).list_meta_prefix("loop:") == [("loop:c", "again"), ("LOOP:a", "LOOP:a"),
                                                               ("loop:b", "loop:b")]


@pytest.mark.parametrize("prefix", ["loop:", "heartbeat:", "goal:", "k_%"])
def test_plan_seeks_the_primary_key(tmp_path, prefix):
    with open_persistence(profile_scope(home=tmp_path)) as store:
        store.state_meta.set("loop:s1", "1")
        holder = raw_holder(store)
        statements = []
        real_read_all = holder._read_all

        def spy(sql, params=()):
            statements.append((sql, params))
            return real_read_all(sql, params)

        holder._read_all = spy
        holder.list_meta_prefix(prefix)
        del holder._read_all
        (sql, params), = statements
        plan = [row[-1] for row in holder._read_all("EXPLAIN QUERY PLAN " + sql, params)]
        steps = [step for step in plan if "state_meta" in step]
        assert len(steps) == len(_meta_prefix_ranges(prefix)), plan
        assert all(step.startswith("SEARCH state_meta USING INDEX") for step in steps), plan


def test_ranges_cover_case_variants_of_at_most_four_letters():
    assert len(_meta_prefix_ranges("heartbeat:")) == 16
    assert _meta_prefix_ranges("::") == [("::", ":;")]
    assert sorted(_meta_prefix_ranges("l:")) == [("L:", "L;"), ("l:", "l;")]
    assert _next_text("\U0010ffff") is None
    assert _next_text("a\U0010ffff") == "b"
    assert _next_text("\ud7ff") == "\ue000"
