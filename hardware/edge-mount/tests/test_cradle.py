import pytest

from edgemount import params as P
from edgemount.geom import cyl_y
from edgemount.parts import cradle, screen, spine, test_strip
from tests.conftest import overlap


def test_screen_fits_the_cradle():
    assert overlap(screen.make(), cradle.make_full()) < 1e-3


def test_cradle_holds_the_screen_from_the_front_and_below():
    """Pushed 1 mm forward or down, the screen must hit the lips / bottom wall."""
    s, c = screen.make(), cradle.make_full()
    assert overlap(s.translate((0, -1.0, 0)), c) > 1e-3
    assert overlap(s.translate((0, 0, -1.0)), c) > 1e-3


def test_top_is_open_so_the_screen_drops_in():
    s, c = screen.make(), cradle.make_full()
    assert overlap(s.translate((0, 0, 200.0)), c) < 1e-3
    path = s.translate((0, 0, 1.0))
    assert overlap(path, c) < 1e-3


def test_thread_bolts_pass_through_spine_and_cradle():
    for z in (P.THREAD_Z, -P.THREAD_Z):
        bolt = cyl_y(6.0, P.SCREEN_D - 5, P.SPINE_Y1, 0, z)
        assert overlap(bolt, cradle.make_full()) < 1e-3
        assert overlap(bolt, spine.make()) < 1e-3


def test_spine_bolts_land_in_cradle_inserts():
    for x, z in P.SPINE_CRADLE_BOLTS:
        shank = cyl_y(3.0, P.CRADLE_BACK_Y - 4, P.SPINE_Y1, x, z)
        assert overlap(shank, cradle.make_full()) < 1e-3
        assert overlap(shank, spine.make()) < 1e-3


def test_halves_split_at_the_centre_and_add_up_to_the_whole():
    left, right = cradle.make_left(), cradle.make_right()
    assert right.val().BoundingBox().xmin == pytest.approx(0.0, abs=1e-6)
    assert left.val().BoundingBox().xmax == pytest.approx(0.0, abs=1e-6)
    whole = cradle.make_full().val().Volume()
    assert abs(left.val().Volume() + right.val().Volume() - whole) < 1e-3


def test_test_strip_has_both_thread_holes_and_the_bottom_lip():
    strip = test_strip.make()
    for z in (P.THREAD_Z, -P.THREAD_Z):
        assert overlap(cyl_y(6.0, P.SCREEN_D + 1, P.CRADLE_BACK_Y, 0, z), strip) < 1e-3
    bb = strip.val().BoundingBox()
    assert bb.xlen == pytest.approx(test_strip.STRIP_W)
    assert bb.ymin == pytest.approx(P.CRADLE_Y0)
    assert bb.zmin < -P.SCREEN_H / 2


def test_spine_inserts_leave_a_floor_behind_them():
    """Insert holes are blind: at least 1 mm of plastic stays between them and the screen."""
    c = cradle.make_full()
    y0 = P.SCREEN_D + P.FIT
    for x, z in P.SPINE_CRADLE_BOLTS:
        floor = cyl_y(P.M3_INSERT_D, y0, y0 + 1.0, x, z)
        assert overlap(floor, c) == pytest.approx(floor.val().Volume(), rel=1e-3)


def test_thread_holes_follow_the_pair_centre(monkeypatch):
    """The pair may sit off mid-height; THREAD_Z_MID moves both holes."""
    monkeypatch.setattr(P, "THREAD_Z_MID", 1.0)
    for z in (1.0 + P.THREAD_Z, 1.0 - P.THREAD_Z):
        bolt = cyl_y(6.0, P.SCREEN_D - 5, P.SPINE_Y1, 0, z)
        assert overlap(bolt, cradle.make_full()) < 1e-3
        assert overlap(bolt, spine.make()) < 1e-3


def test_nut_pocket_has_room_round_the_nut():
    from edgemount.geom import hex_x
    nut = hex_x(P.M6_NUT_AF + 0.1, P.CRADLE_IN_X + 0.4, P.CRADLE_IN_X + 0.4 + P.M6_NUT_T, P.PIVOT_Y, 0)
    assert overlap(nut, cradle.make_full()) < 1e-3
