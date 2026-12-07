"""20 mm slice of the cradle's centre: bolt it to the real screen before printing anything big."""
from edgemount.geom import box
from edgemount.parts import cradle

STRIP_W = 20.0


def make():
    big = 1000
    return cradle.make_full().intersect(box(-STRIP_W / 2, STRIP_W / 2, -big, big, -big, big))
