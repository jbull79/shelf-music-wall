"""Shelf foot: bolts under a cheek, runs back past the frame so it can't tip when tilted back.
Print two (the same part fits either side)."""
from edgemount import params as P
from edgemount.geom import box, cyl_z
from edgemount.parts.surround import FOOT_BOLTS_Y

HEAD_D = 6.5
HEAD_DEPTH = 4.0


def make():
    """Right-hand foot in assembly position."""
    xc = (P.CHEEK_IN_X + P.CHEEK_OUT_X) / 2
    z1 = -P.RAIL_OUT_Z
    z0 = z1 - P.FOOT_T
    f = box(xc - P.FOOT_W / 2, xc + P.FOOT_W / 2, P.FOOT_Y0, P.FOOT_Y1, z0, z1)
    for y in FOOT_BOLTS_Y:
        f = f.cut(cyl_z(P.M3_CLEAR_D, z0 - 1, z1 + 1, xc, y))
        f = f.cut(cyl_z(HEAD_D, z0 - 1, z0 + HEAD_DEPTH, xc, y))
    return f
