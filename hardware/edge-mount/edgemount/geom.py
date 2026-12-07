"""Small geometry helpers shared by the parts."""
import cadquery as cq

from edgemount import params as P


def box(x0, x1, y0, y1, z0, z1) -> cq.Workplane:
    """Axis-aligned solid between the given extents."""
    return (
        cq.Workplane("XY")
        .box(x1 - x0, y1 - y0, z1 - z0, centered=False)
        .translate((x0, y0, z0))
    )


def cyl_x(d, x0, x1, y, z) -> cq.Workplane:
    """Cylinder along X from x0 to x1, centred on (y, z)."""
    return cq.Workplane("YZ").workplane(offset=x0).center(y, z).circle(d / 2).extrude(x1 - x0)


def cyl_y(d, y0, y1, x, z) -> cq.Workplane:
    """Cylinder along Y from y0 to y1, centred on (x, z)."""
    return (
        cq.Workplane("XZ", origin=(0, y0, 0)).center(x, z).circle(d / 2).extrude(-(y1 - y0))
    )


def cyl_z(d, z0, z1, x, y) -> cq.Workplane:
    """Cylinder along Z from z0 to z1, centred on (x, y)."""
    return cq.Workplane("XY").workplane(offset=z0).center(x, y).circle(d / 2).extrude(z1 - z0)


def hex_x(af, x0, x1, y, z) -> cq.Workplane:
    """Hex prism along X (a nut pocket), across-flats `af`."""
    return (
        cq.Workplane("YZ").workplane(offset=x0).center(y, z)
        .polygon(6, af / 0.8660254).extrude(x1 - x0)
    )


def tilt(shape: cq.Workplane, degrees: float) -> cq.Workplane:
    """Rotate about the pivot axis. Positive tips the top of the screen towards the viewer."""
    return shape.rotate((0, P.PIVOT_Y, 0), (1, P.PIVOT_Y, 0), degrees)


def mirror_x(shape: cq.Workplane) -> cq.Workplane:
    """Left-hand copy of a right-hand part."""
    return shape.mirror("YZ")


def prism_z(points, z0, z1) -> cq.Workplane:
    """Polygon given in X-Y, extruded from z0 to z1."""
    return cq.Workplane("XY").workplane(offset=z0).polyline(points).close().extrude(z1 - z0)
