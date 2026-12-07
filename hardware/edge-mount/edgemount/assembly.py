"""Puts the parts together. Moving parts tilt about the pivot; fixed parts don't."""
from edgemount import params as P
from edgemount.geom import cyl_x, mirror_x, tilt
from edgemount.parts import (brace, cleat, cradle, foot, knob, pod_pi4_poe, screen, spine,
                             surround, washer)


def m6_bolt_right():
    """Reference M6 pivot bolt shank: from the knob's seat to its tip."""
    seat = P.CHEEK_OUT_X + P.KNOB_FLOOR
    return cyl_x(6.0, seat - P.BOLT_M6_LEN, seat, P.PIVOT_Y, 0)


def moving(degrees: float = 0.0, pod=None) -> dict:
    """Everything that tilts with the screen. `pod` defaults to the pod envelope."""
    parts = {
        "screen": screen.make(),
        "cradle": cradle.make_full(),
        "spine": spine.make(),
        "pod": pod if pod is not None else spine.pod_envelope(),
    }
    return {name: tilt(shape, degrees) for name, shape in parts.items()}


def fixed(mode: str = "wall") -> dict:
    """The frame. mode 'wall' adds the wall cleat, 'shelf' adds the feet."""
    parts = {
        "surround_right": surround.make_right(),
        "surround_left": surround.make_left(),
        "brace": brace.make_full(),
        "knob_right": knob.make(),
        "knob_left": mirror_x(knob.make()),
    }
    if mode == "wall":
        parts["wall_cleat"] = cleat.make()
    elif mode == "shelf":
        parts["foot_right"] = foot.make()
        parts["foot_left"] = mirror_x(foot.make())
    else:
        raise ValueError(f"mode must be 'wall' or 'shelf', not {mode!r}")
    return parts


def all_parts(degrees: float = 0.0, mode: str = "wall") -> dict:
    """Moving + fixed, with the real Pi 4 pod and the friction washers, for previews."""
    parts = moving(degrees, pod=pod_pi4_poe.make())
    parts.update(fixed(mode))
    parts["washer_right"] = washer.make()
    parts["washer_left"] = mirror_x(washer.make())
    return parts
