import pytest

from edgemount import assembly
from edgemount import params as P
from edgemount.geom import tilt
from edgemount.parts import cradle, screen, surround
from tests.conftest import overlap

ANGLES = [-P.TILT_MAX, -P.TILT_MAX / 2, 0.0, P.TILT_MAX / 2, P.TILT_MAX]


@pytest.mark.parametrize("mode", ["wall", "shelf"])
@pytest.mark.parametrize("degrees", ANGLES)
def test_moving_parts_clear_the_frame(degrees, mode):
    fixed = assembly.fixed(mode)
    for m_name, m in assembly.moving(degrees).items():
        for f_name, f in fixed.items():
            assert overlap(m, f) < 1e-3, f"{m_name} hits {f_name} at {degrees} deg ({mode})"


@pytest.mark.parametrize("over", [3, 15])
@pytest.mark.parametrize("sign", [1, -1])
def test_stop_pin_hits_the_cheek_past_the_limit(sign, over):
    """Past the limit the pin must run into solid cheek, not out of the slot's open end."""
    degrees = sign * (P.TILT_MAX + over)
    pin = tilt(cradle.stop_pin_right(), degrees)
    assert overlap(pin, surround.make_right()) > 1e-3


def test_pivot_bolt_reaches_the_nut_but_not_the_screen():
    bolt = assembly.m6_bolt_right()
    assert overlap(bolt, screen.make()) < 1e-3
    tip = bolt.val().BoundingBox().xmin
    nut_inner = P.CRADLE_IN_X + 0.4       # nut seated at the bottom of its pocket
    assert tip <= nut_inner + 1.0, "bolt too short to engage the nut"


def test_knob_floor_bears_on_the_cheek_not_the_boss():
    """The boss stops short of the cheek's outer face so the knob clamps the cheek."""
    boss_end = P.CRADLE_OUT_X + cradle.BOSS_LEN
    assert boss_end < P.CHEEK_OUT_X


def test_washer_is_thicker_than_the_gap_it_is_squeezed_into():
    from edgemount.parts import washer
    assert washer.make().val().BoundingBox().xlen == pytest.approx(P.WASHER_T)
    assert P.WASHER_T > P.FRICTION_GAP
