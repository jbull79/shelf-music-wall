"""Wall cleat: screwed to the wall, bevel up; the brace's hook drops over it. Print two."""
import cadquery as cq

from edgemount import params as P
from edgemount.geom import cyl_y

SCREW_D = 4.5
SCREW_HEAD_D = 9.0
SCREW_X = (-40.0, 40.0)


def make():
    t, wall = P.CLEAT_T, P.WALL_Y
    zh = P.CLEAT_HOOK_Z - P.CLEAT_CLEAR
    pts = [(wall - t, zh + t), (wall, zh), (wall, P.WALL_CLEAT_BOTTOM_Z), (wall - t, P.WALL_CLEAT_BOTTOM_Z)]
    half = P.WALL_CLEAT_LEN / 2
    c = cq.Workplane("YZ").workplane(offset=-half).polyline(pts).close().extrude(P.WALL_CLEAT_LEN)
    zc = P.WALL_CLEAT_BOTTOM_Z + 12.0
    for x in SCREW_X:
        c = c.cut(cyl_y(SCREW_D, wall - t - 1, wall + 1, x, zc))
        # Countersink from the room side.
        c = c.cut(
            cq.Workplane("XZ", origin=(0, wall - t - 0.01, 0)).center(x, zc)
            .circle(SCREW_HEAD_D / 2).workplane(offset=-(SCREW_HEAD_D - SCREW_D) / 2)
            .circle(SCREW_D / 2).loft()
        )
    return c
