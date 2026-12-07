def overlap(a, b) -> float:
    """Volume (mm^3) shared by two shapes; 0 when they don't touch."""
    return sum(s.Volume() for s in a.intersect(b).vals())
