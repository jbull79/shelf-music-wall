"""Plate across the cradle joint: two 1/4-20 bolts into the screen, four M3 into the cradle,
and the pod interface (four M3 heat-set inserts)."""
from edgemount import params as P
from edgemount.geom import box, cyl_y


def make():
    y0, y1 = P.SPINE_Y0, P.SPINE_Y1
    s = box(-P.SPINE_W / 2, P.SPINE_W / 2, y0, y1, -P.SPINE_H / 2, P.SPINE_H / 2)
    for z in (P.THREAD_Z_MID + P.THREAD_Z, P.THREAD_Z_MID - P.THREAD_Z):
        s = s.cut(cyl_y(P.THREAD_CLEAR_D, y0 - 1, y1 + 1, 0, z))
    for x, z in P.SPINE_CRADLE_BOLTS:
        s = s.cut(cyl_y(P.M3_CLEAR_D, y0 - 1, y1 + 1, x, z))
    for x, z in P.POD_BOLTS:
        s = s.cut(cyl_y(P.M3_INSERT_D, y1 - P.M3_INSERT_DEPTH, y1 + 1, x, z))
    return s


def pod_envelope():
    """The box every pod must stay inside (checked at every tilt)."""
    w, h = P.POD_ENVELOPE_W, P.POD_ENVELOPE_H
    return box(-w / 2, w / 2, P.SPINE_Y1, P.POD_Y1, -h / 2, h / 2)
