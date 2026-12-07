import pytest

from edgemount import params as P
from edgemount.geom import cyl_x
from edgemount.parts import brace, surround
from tests.conftest import overlap


def test_surround_halves_meet_at_the_centre_joint():
    right, left = surround.make_right(), surround.make_left()
    assert overlap(right, left) < 1e-3
    assert right.val().BoundingBox().xmin == pytest.approx(0.0, abs=1e-6)
    assert left.val().BoundingBox().xmax == pytest.approx(0.0, abs=1e-6)


def test_brace_pieces_lap_without_overlapping():
    left, right = brace.make_left(), brace.make_right()
    assert overlap(left, right) < 1e-3
    whole = brace.make_full().val().Volume()
    assert abs(left.val().Volume() + right.val().Volume() - whole) < 1e-3


def test_joints_are_staggered():
    assert abs(P.BRACE_SPLIT_X) - P.BRACE_LAP / 2 >= 50.0


def test_brace_bolts_pass_through_the_cheek_into_the_brace_inserts():
    s, b = surround.make_right(), brace.make_full()
    yc = P.BRACE_Y0 + P.BRACE_DEPTH / 2
    for z in surround.brace_bolt_z():
        shank = cyl_x(3.0, P.CHEEK_IN_X - 4, P.CHEEK_OUT_X, yc, z)
        assert overlap(shank, s) < 1e-3, f"cheek hole missing at z={z}"
        assert overlap(shank, b) < 1e-3, f"brace insert hole missing at z={z}"


def test_brace_sits_between_the_cheeks():
    assert overlap(brace.make_full(), surround.make_right()) < 1e-3
    assert overlap(brace.make_full(), surround.make_left()) < 1e-3


def test_brace_has_clearance_at_both_cheeks():
    bb = brace.make_full().val().BoundingBox()
    assert bb.xmax <= P.CHEEK_IN_X - 0.2 + 1e-6
    assert bb.xmin >= -P.CHEEK_IN_X + 0.2 - 1e-6
