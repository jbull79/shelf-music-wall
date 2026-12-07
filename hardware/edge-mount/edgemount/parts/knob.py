"""Thumb knob: an M6 bolt head presses into the hex socket; the knob's floor bears on the
cheek. Assembly position: right side."""
import cadquery as cq

from edgemount import params as P
from edgemount.geom import cyl_x, hex_x

GRIP_RIBS = 12


def make():
    x0 = P.CHEEK_OUT_X
    k = cyl_x(P.KNOB_D, x0, x0 + P.KNOB_H, P.PIVOT_Y, 0)
    # Finger ribs: notches around the rim.
    for i in range(GRIP_RIBS):
        k = k.cut(
            cyl_x(5.0, x0 + 3, x0 + P.KNOB_H + 1, P.PIVOT_Y, P.KNOB_D / 2 + 1)
            .rotate((0, P.PIVOT_Y, 0), (1, P.PIVOT_Y, 0), i * 360 / GRIP_RIBS)
        )
    k = k.cut(cyl_x(P.M6_CLEAR_D, x0 - 1, x0 + P.KNOB_H + 1, P.PIVOT_Y, 0))
    k = k.cut(hex_x(P.M6_HEAD_AF + 0.2, x0 + P.KNOB_FLOOR, x0 + P.KNOB_H + 1, P.PIVOT_Y, 0))
    return k
