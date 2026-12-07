"""Rear brace between the cheeks, behind the pod's swing, with the French-cleat hook on its
back. Printed as two pieces joined by a half-lap at BRACE_SPLIT_X (offset from the
surround's centre joint)."""
import cadquery as cq

from edgemount import params as P
from edgemount.geom import box, cyl_x, cyl_z
from edgemount.parts.surround import brace_bolt_z

LAP_BOLTS_DX = (-5.0, 5.0)
END_X = P.CHEEK_IN_X - P.BRACE_END_CLEAR    # brace ends, clear of the cheeks


def _hook():
    """French-cleat hook: profile in the Y-Z plane, extruded along X between the cheeks.
    Its bevel faces down towards the wall and drops over the wall cleat."""
    y0, t = P.SURROUND_BACK_Y, P.CLEAT_T
    zh, top = P.CLEAT_HOOK_Z, P.RAIL_OUT_Z
    pts = [(y0, top), (y0 + 2 * t, top), (y0 + 2 * t, zh), (y0 + t, zh + t), (y0, zh + t)]
    return (
        cq.Workplane("YZ").workplane(offset=-END_X)
        .polyline(pts).close().extrude(2 * END_X)
    )


def make_full():
    """The whole brace, for the assembly."""
    b = box(-END_X, END_X, P.BRACE_Y0, P.SURROUND_BACK_Y, P.BRACE_Z0, P.RAIL_OUT_Z)
    b = b.union(_hook())
    # Heat-set inserts in each end for the bolts coming through the cheeks.
    yc = P.BRACE_Y0 + P.BRACE_DEPTH / 2
    for z in brace_bolt_z():
        b = b.cut(cyl_x(P.M3_INSERT_D, END_X - P.M3_INSERT_DEPTH, END_X + 1, yc, z))
        b = b.cut(cyl_x(P.M3_INSERT_D, -END_X - 1, -END_X + P.M3_INSERT_DEPTH, yc, z))
    # Lap bolts, vertical through both pieces.
    for dx in LAP_BOLTS_DX:
        b = b.cut(cyl_z(P.M3_CLEAR_D, P.BRACE_Z0 - 1, P.RAIL_OUT_Z + 1, P.BRACE_SPLIT_X + dx, yc))
    return b


def _lap_z():
    return (P.BRACE_Z0 + P.RAIL_OUT_Z) / 2


def make_left():
    """Long piece: from the left cheek to past the split, lower half of the lap."""
    big = 1000
    s, lap = P.BRACE_SPLIT_X, P.BRACE_LAP / 2
    keep = box(-big, s - lap, -big, big, -big, big)
    keep = keep.union(box(s - lap, s + lap, -big, P.SURROUND_BACK_Y, -big, _lap_z()))
    return make_full().intersect(keep)


def make_right():
    """Short piece: upper half of the lap to the right cheek. The hook splits at s - lap."""
    big = 1000
    s, lap = P.BRACE_SPLIT_X, P.BRACE_LAP / 2
    keep = box(s + lap, big, -big, big, -big, big)
    keep = keep.union(box(s - lap, s + lap, -big, P.SURROUND_BACK_Y, _lap_z(), big))
    keep = keep.union(box(s - lap, s + lap, P.SURROUND_BACK_Y, big, -big, big))
    return make_full().intersect(keep)
