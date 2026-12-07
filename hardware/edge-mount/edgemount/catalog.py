"""Every printed part: name -> (make function, how many to print, material)."""
from edgemount.parts import (brace, cleat, cradle, foot, knob, pod_pi4_poe, spine, surround, test_strip, washer)

PRINTED = {
    "test_strip": (test_strip.make, 1, "PETG"),
    "cradle_left": (cradle.make_left, 1, "PETG"),
    "cradle_right": (cradle.make_right, 1, "PETG"),
    "spine": (spine.make, 1, "PETG"),
    "pod_pi4_poe": (pod_pi4_poe.make, 1, "PETG"),
    "surround_left": (surround.make_left, 1, "PETG"),
    "surround_right": (surround.make_right, 1, "PETG"),
    "brace_left": (brace.make_left, 1, "PETG"),
    "brace_right": (brace.make_right, 1, "PETG"),
    "wall_cleat": (cleat.make, 2, "PETG"),
    "foot": (foot.make, 2, "PETG"),
    "knob": (knob.make, 2, "PETG"),
    "washer": (washer.make, 2, "TPU"),
}
