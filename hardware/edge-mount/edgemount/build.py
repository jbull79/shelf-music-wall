"""Write STEP (for Onshape), STL (for the slicer) and PNG previews into out/.

    uv run python -m edgemount.build            # everything
    uv run python -m edgemount.build test_strip # one part
"""
import sys
from pathlib import Path

import cadquery as cq

from edgemount import assembly, catalog

OUT = Path(__file__).resolve().parent.parent / "out"

COLOURS = {
    "screen": "gray20", "cradle": "orange", "spine": "orange", "pod": "green",
    "surround": "steelblue", "brace": "steelblue", "knob": "gold", "washer": "black",
    "wall_cleat": "burlywood", "foot": "burlywood",
}


def colour(name: str) -> cq.Color:
    for prefix, c in COLOURS.items():
        if name.startswith(prefix):
            return cq.Color(c)
    return cq.Color("gray")


def export_part(name: str) -> None:
    make, _, _ = catalog.PRINTED[name]
    shape = make()
    (OUT / "step").mkdir(parents=True, exist_ok=True)
    (OUT / "stl").mkdir(parents=True, exist_ok=True)
    cq.exporters.export(shape, str(OUT / "step" / f"{name}.step"))
    cq.exporters.export(shape, str(OUT / "stl" / f"{name}.stl"), tolerance=0.05, angularTolerance=0.1)


def build_assembly(degrees: float, mode: str) -> cq.Assembly:
    a = cq.Assembly(name=f"mount_{mode}_{degrees:+.0f}")
    for name, shape in assembly.all_parts(degrees, mode).items():
        a.add(shape, name=name, color=colour(name))
    return a


def export_assemblies() -> None:
    (OUT / "step").mkdir(parents=True, exist_ok=True)
    for mode in ("wall", "shelf"):
        build_assembly(0, mode).export(str(OUT / "step" / f"assembly_{mode}.step"))


def export_previews() -> None:
    from cadquery.vis import show
    (OUT / "png").mkdir(parents=True, exist_ok=True)
    # Camera positions in mount coordinates (Y is towards the wall, Z up).
    views = {
        "front": (0, -1200, 0),
        "three_quarter": (700, -900, 500),
        "side": (1200, 40, 0),
        "back": (-600, 1000, 400),
    }
    for mode, degrees in (("wall", 0), ("wall", 20), ("shelf", -20)):
        a = build_assembly(degrees, mode)
        for view, position in views.items():
            show(a, interact=False, screenshot=str(OUT / "png" / f"{mode}_{degrees:+.0f}_{view}.png"),
                 width=1600, height=900, position=position, focus=(0, 40, 0), viewup=(0, 0, 1),
                 roll=0, elevation=0, azimuth=0, trihedron=False)


def main(names: list[str]) -> None:
    for name in names or sorted(catalog.PRINTED):
        export_part(name)
        print("exported", name)
    if not names:
        export_assemblies()
        print("exported assemblies")
        export_previews()
        print("rendered previews")


if __name__ == "__main__":
    main(sys.argv[1:])
