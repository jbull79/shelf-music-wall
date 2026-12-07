import math

import pytest

from edgemount import catalog
from edgemount import params as P


def fits_bed(dims) -> bool:
    """Lay the part on its thinnest side; the footprint must fit the bed square,
    straight or turned 45 degrees."""
    h, b, a = sorted(dims)
    s = P.BED - 2 * P.BED_MARGIN
    straight = a <= s and b <= s
    diagonal = (a + b) / math.sqrt(2) <= s
    return h <= P.MAX_PRINT_Z and (straight or diagonal)


def test_fits_bed_accepts_and_rejects():
    assert fits_bed((200, 200, 10))
    assert fits_bed((300, 30, 20))          # only fits turned 45 degrees
    assert not fits_bed((380, 30, 20))      # the whole cradle would not
    assert not fits_bed((250, 250, 10))     # inside the bed but not the margin


@pytest.mark.parametrize("name", sorted(catalog.PRINTED))
def test_every_printed_part_fits_the_bed(name):
    make, _, _ = catalog.PRINTED[name]
    bb = make().val().BoundingBox()
    assert fits_bed((bb.xlen, bb.ylen, bb.zlen)), f"{name}: {bb.xlen:.0f} x {bb.ylen:.0f} x {bb.zlen:.0f}"


@pytest.mark.parametrize("name", sorted(catalog.PRINTED))
def test_every_printed_part_is_one_valid_solid(name):
    make, _, _ = catalog.PRINTED[name]
    shape = make()
    assert len(shape.solids().vals()) == 1
    assert shape.val().isValid()
