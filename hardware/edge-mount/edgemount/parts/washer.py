"""Friction washer between the cradle end and the cheek, around the boss. Print in TPU
(or cut from 2 mm rubber sheet). Printed WASHER_T thick so the knob squeezes it into
FRICTION_GAP. Assembly position: right side."""
from edgemount import params as P
from edgemount.geom import cyl_x


def make():
    x0 = P.CRADLE_OUT_X
    w = cyl_x(P.WASHER_OD, x0, x0 + P.WASHER_T, P.PIVOT_Y, 0)
    return w.cut(cyl_x(P.BOSS_D + 0.5, x0 - 1, x0 + P.WASHER_T + 1, P.PIVOT_Y, 0))
