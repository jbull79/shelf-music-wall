"""Reference block for the Xeneon Edge (backing on). Not printed."""
from edgemount import params as P
from edgemount.geom import box


def make():
    return box(-P.SCREEN_W / 2, P.SCREEN_W / 2, 0, P.SCREEN_D, -P.SCREEN_H / 2, P.SCREEN_H / 2)
