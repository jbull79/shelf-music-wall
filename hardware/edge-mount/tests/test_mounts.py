import pytest

from edgemount import params as P
from edgemount.geom import box, cyl_z
from edgemount.parts import brace, cleat, foot, surround
from tests.conftest import overlap


def test_hook_rests_on_the_wall_cleat():
    """Clear of the cleat as modelled, but 1 mm lower it would bite: the hook sits on
    the cleat rather than hovering above it or missing it."""
    hook, wall = brace.make_full(), cleat.make()
    assert overlap(hook, wall) < 1e-3
    assert overlap(hook.translate((0, 0, -1.0)), wall) > 1e-3


def test_hook_cannot_pull_straight_off_the_wall():
    """Pulled 3 mm away from the wall without lifting, the hook's lip catches the cleat;
    a flat-bottomed block sitting on top of the cleat would slide straight off."""
    hook, wall = brace.make_full(), cleat.make()
    assert overlap(hook.translate((0, -3.0, 0)), wall) > 1e-3
    flat_z0 = P.CLEAT_HOOK_Z + P.CLEAT_T
    plain = box(-P.CHEEK_IN_X, P.CHEEK_IN_X, P.BRACE_Y0, P.WALL_Y, flat_z0, P.RAIL_OUT_Z)
    assert overlap(plain.translate((0, -3.0, 0)), wall) < 1e-3


def test_frame_bottom_rests_on_the_wall():
    """Hung on the cleat, the cheeks' lower back must reach the wall or the frame leans."""
    low = surround.make_right().intersect(box(-1000, 1000, -1000, 1000, -1000, -40))
    assert low.val().BoundingBox().ymax == pytest.approx(P.WALL_Y)


def test_foot_bolts_line_up_with_the_cheek_inserts():
    xc = (P.CHEEK_IN_X + P.CHEEK_OUT_X) / 2
    for y in surround.FOOT_BOLTS_Y:
        shank = cyl_z(3.0, -P.RAIL_OUT_Z - P.FOOT_T, -P.RAIL_OUT_Z + 4, xc, y)
        assert overlap(shank, foot.make()) < 1e-3
        assert overlap(shank, surround.make_right()) < 1e-3


def test_feet_reach_behind_the_frame():
    bb = foot.make().val().BoundingBox()
    assert bb.ymax > P.SURROUND_BACK_Y + 30
    assert bb.ymin < P.RAIL_FRONT_Y
