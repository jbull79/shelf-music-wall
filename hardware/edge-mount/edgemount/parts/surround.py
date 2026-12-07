"""Fixed outer frame. Two halves screwed together at x = 0; each carries one pivot cheek.
Rails are C-channels (front face + top and bottom returns) running between the cheeks."""
import math

import cadquery as cq

from edgemount import params as P
from edgemount.geom import box, cyl_x, cyl_z, mirror_x, prism_z

FLANGE_BOLTS_Y = (8.0, 22.0)
FOOT_BOLTS_Y = (10.0, 70.0)


def brace_bolt_z():
    """Heights of the two M3 bolts through each cheek into the brace ends."""
    return (P.BRACE_Z0 + 5.0, P.RAIL_OUT_Z - 5.0)


def _rail(z_in, z_out):
    """Right half of one rail, from x = 0 to the cheek. z_in is the edge nearest the screen."""
    lo, hi = sorted((z_in, z_out))
    x1, t = P.CHEEK_IN_X, P.RAIL_T
    r = box(0, x1, P.RAIL_FRONT_Y, P.RAIL_FRONT_Y + t, lo, hi)                    # face
    r = r.union(box(0, x1, P.RAIL_FRONT_Y, P.RAIL_RETURN_Y, lo, lo + t))           # return
    r = r.union(box(0, x1, P.RAIL_FRONT_Y, P.RAIL_RETURN_Y, hi - t, hi))           # return
    # Joint flange at x = 0 filling the channel; two M3 bolts along X with nuts.
    r = r.union(box(0, P.JOINT_FLANGE_T, P.RAIL_FRONT_Y + t, P.RAIL_RETURN_Y, lo + t, hi - t))
    zc = (lo + hi) / 2
    for y in FLANGE_BOLTS_Y:
        r = r.cut(cyl_x(P.M3_CLEAR_D, -1, P.JOINT_FLANGE_T + 1, y, zc))
    # Gusset on the outer return, tying the rail to the cheek back towards the brace.
    g_z0, g_z1 = (hi - t, hi) if z_in > 0 else (lo, lo + t)
    gusset = prism_z(
        [(x1 - P.GUSSET, P.RAIL_RETURN_Y), (x1, P.RAIL_RETURN_Y), (x1, P.BRACE_Y0)], g_z0, g_z1
    )
    return r.union(gusset)


def _stop_slot():
    """Blind arc slot in the cheek's inner face; the cradle's stop pin rides in it."""
    r_in = P.STOP_PIN_R - P.STOP_PIN_D / 2 - P.STOP_SLOT_CLEAR
    r_out = P.STOP_PIN_R + P.STOP_PIN_D / 2 + P.STOP_SLOT_CLEAR
    half = math.radians(
        P.TILT_MAX
        + math.degrees(math.asin((P.STOP_PIN_D / 2 + P.STOP_SLOT_CLEAR) / P.STOP_PIN_R))
    )
    depth = P.STOP_PIN_INTO_CHEEK + 0.5
    ring = (
        cq.Workplane("YZ").workplane(offset=P.CHEEK_IN_X - 1).center(P.PIVOT_Y, 0)
        .circle(r_out).circle(r_in).extrude(depth + 1)
    )
    big, y = 200.0, P.PIVOT_Y
    wedge = (
        cq.Workplane("YZ").workplane(offset=P.CHEEK_IN_X - 2)
        .polyline([
            (y, 0),
            (y - big * math.sin(half), big * math.cos(half)),
            (y, big),
            (y + big * math.sin(half), big * math.cos(half)),
        ]).close().extrude(depth + 3)
    )
    return ring.intersect(wedge)


def _cheek():
    """Right cheek: pivot hole, stop slot, brace bolt holes, foot inserts, wall pad."""
    x0, x1, zt = P.CHEEK_IN_X, P.CHEEK_OUT_X, P.RAIL_OUT_Z
    c = box(x0, x1, P.RAIL_FRONT_Y, P.SURROUND_BACK_Y, -zt, zt)
    # Pad on the lower back: rests on the wall so the frame hangs flat from the cleat.
    c = c.union(box(x0, x1, P.SURROUND_BACK_Y - 0.01, P.WALL_Y, -zt, -zt + P.WALL_PAD_H))
    c = c.cut(cyl_x(P.BOSS_D + P.BOSS_HOLE_CLEAR, x0 - 1, x1 + 1, P.PIVOT_Y, 0))
    c = c.cut(_stop_slot())
    for z in brace_bolt_z():
        c = c.cut(cyl_x(P.M3_CLEAR_D, x0 - 1, x1 + 1, P.BRACE_Y0 + P.BRACE_DEPTH / 2, z))
    xc = (x0 + x1) / 2
    for y in FOOT_BOLTS_Y:
        c = c.cut(cyl_z(P.M3_INSERT_D, -zt - 1, -zt + P.M3_INSERT_DEPTH, xc, y))
    return c


def make_right():
    h = _rail(P.RAIL_IN_Z, P.RAIL_OUT_Z).union(_rail(-P.RAIL_IN_Z, -P.RAIL_OUT_Z))
    return h.union(_cheek())


def make_left():
    return mirror_x(make_right())
