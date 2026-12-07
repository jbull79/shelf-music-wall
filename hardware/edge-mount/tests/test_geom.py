import pytest

from edgemount import params as P
from edgemount.geom import box, cyl_x, cyl_y, cyl_z, hex_x, mirror_x, prism_z, tilt


def extents(shape):
    b = shape.val().BoundingBox()
    return tuple(round(v, 3) for v in (b.xmin, b.xmax, b.ymin, b.ymax, b.zmin, b.zmax))


def test_box_spans_its_extents():
    assert extents(box(1, 2, 3, 5, -4, 6)) == (1, 2, 3, 5, -4, 6)


@pytest.mark.parametrize("make, expected", [
    (lambda: cyl_x(4, 10, 20, 3, 5), (10, 20, 1, 5, 3, 7)),
    (lambda: cyl_y(4, 10, 20, 3, 5), (1, 5, 10, 20, 3, 7)),
    (lambda: cyl_z(4, 10, 20, 3, 5), (1, 5, 3, 7, 10, 20)),
])
def test_cylinders_run_along_their_axis(make, expected):
    assert extents(make()) == expected


def test_hex_pocket_is_across_flats_in_z():
    e = extents(hex_x(10, 0, 5, 0, 0))
    assert e[4:] == (-5, 5)


def test_prism_extrudes_a_triangle():
    assert extents(prism_z([(0, 0), (10, 0), (0, 5)], 1, 3)) == (0, 10, 0, 5, 1, 3)


def test_mirror_x_flips_left_right():
    assert extents(mirror_x(box(1, 2, 0, 1, 0, 1)))[:2] == (-2, -1)


def test_positive_tilt_brings_the_top_towards_the_viewer():
    top = box(-1, 1, P.PIVOT_Y - 1, P.PIVOT_Y + 1, 49, 51)
    assert extents(tilt(top, 10))[2] < P.PIVOT_Y - 1
