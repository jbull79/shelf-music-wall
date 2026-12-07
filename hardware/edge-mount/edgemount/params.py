"""Every dimension for the mount, in millimetres.

Coordinates (used by every part and the assembly):
  X  along the screen's width, 0 at the centre, + to the right seen from the front
  Y  depth, 0 at the screen's front face, + towards the wall
  Z  height, 0 at the screen's vertical centre, + up
"""

# --- Screen: Corsair Xeneon Edge, magnetic backing ON (The owner's calipers) ---
SCREEN_W = 373.0
SCREEN_H = 119.6
SCREEN_D = 20.8
# Two 1/4-20 threads in the backing, on the vertical centreline.
# Centres 50 mm apart (the owner, 2026-10-09), taken as symmetric about the middle.
THREAD_Z = 25.0          # each thread is THREAD_Z above / below the pair's centre
THREAD_Z_MID = 0.0       # pair centre; move it if the test strip shows the pair off mid-height
THREAD_HEAD_D = 14.0     # keep-out round each 1/4-20 head on the spine's back (pods clear it)
THREAD_CLEAR_D = 6.8     # clearance hole for a 1/4-20 bolt

# --- Printer: Elegoo Centauri Carbon 2 ---
BED = 256.0
BED_MARGIN = 5.0
MAX_PRINT_Z = 250.0

# --- Cradle (tilting tray the screen sits in) ---
FIT = 0.4                # gap between screen and cradle on every side
LIP = 3.0                # how far the front lip overlaps the screen (set from bezel width)
LIP_T = 2.0              # lip thickness, in front of the screen
WALL = 3.0               # bottom wall
END_WALL = 6.0           # end walls carry the pivot nut
BACK_T = 6.5             # back plate (M3 insert 5 deep + 1.5 floor)
# Boxes cut from the cradle for the Edge's connectors: (x0, x1, y0, y1, z0, z1).
# Empty until the owner confirms which edge the ports are on (the top is open anyway).
PORT_CUTOUTS: list[tuple[float, float, float, float, float, float]] = []

# --- Pivot ---
PIVOT_Y = 13.0           # axis depth: estimated centre of mass of screen + pod
TILT_MAX = 20.0          # degrees each way
BOSS_D = 16.0
BOSS_HOLE_CLEAR = 0.4    # cheek hole = BOSS_D + this
FRICTION_GAP = 1.6       # compressed friction washer between cradle end and cheek
WASHER_T = 2.0           # printed TPU washer, uncompressed
WASHER_OD = 30.0
M6_CLEAR_D = 6.6
M6_NUT_AF = 10.0         # across flats
M6_NUT_T = 5.0
NUT_CLEAR = 0.2          # added across flats so printed hex pockets take the nut
STOP_PIN_D = 5.0
STOP_PIN_R = 30.0        # pin's distance from the axis, straight up at 0 tilt
STOP_PIN_INTO_CHEEK = 3.0
STOP_SLOT_CLEAR = 0.3

# --- Surround (fixed outer frame, two halves) ---
CHEEK_T = 8.0
RAIL_CLEAR = 3.0         # gap between the cradle's swing circle and the rails
RAIL_H = 20.0            # rail front face height
RAIL_T = 3.0             # channel wall thickness
RAIL_FRONT_Y = -4.0      # rail front face, a little proud of the lip
RAIL_RETURN_Y = 30.0     # how far the channel returns run back
SURROUND_BACK_Y = 86.0   # cheek back edge = brace back face
JOINT_FLANGE_T = 6.0
WALL_PAD_H = 20.0        # pads on the cheeks' lower back that rest on the wall
GUSSET = 40.0

# --- Rear brace ---
BRACE_DEPTH = 10.0       # along Y
BRACE_Z0 = 66.0          # bottom of brace (top of brace = rail top)
BRACE_SPLIT_X = 60.0     # well away from the surround's centre joint
BRACE_LAP = 20.0
BRACE_END_CLEAR = 0.2    # gap between each brace end and its cheek

# --- French cleat ---
CLEAT_T = 10.0           # thickness of each cleat leaf along Y
CLEAT_HOOK_Z = 60.0      # lowest point of the frame's hook (at the wall)
CLEAT_CLEAR = 0.5
WALL_CLEAT_LEN = 120.0
WALL_CLEAT_BOTTOM_Z = 30.0

# --- Spine plate + pod interface ---
SPINE_T = 6.0
SPINE_W = 110.0
SPINE_H = 100.0
SPINE_CRADLE_BOLTS = [(-30.0, 42.0), (30.0, 42.0), (-30.0, -42.0), (30.0, -42.0)]
POD_BOLTS = [(-44.0, 15.0), (44.0, 15.0), (-44.0, -15.0), (44.0, -15.0)]  # never change once printed
POD_ENVELOPE_W = 100.0   # X
POD_ENVELOPE_H = 70.0    # Z
POD_ENVELOPE_D = 42.0    # Y, behind the spine

# --- Hardware holes ---
M3_CLEAR_D = 3.4
M3_INSERT_D = 4.0        # hole for an M3 heat-set insert
M3_INSERT_DEPTH = 5.0
M3_NUT_AF = 5.5

# --- Knob ---
KNOB_D = 36.0
KNOB_H = 14.0
KNOB_FLOOR = 5.0         # plastic between the bolt head and the cheek
M6_HEAD_AF = 10.0
BOLT_M6_LEN = 20.0

# --- Foot ---
FOOT_W = 24.0
FOOT_T = 12.0
FOOT_Y0 = -10.0
FOOT_Y1 = 130.0

# --- Derived (don't edit) ---
CRADLE_IN_X = SCREEN_W / 2 + FIT                    # inner face of end wall
CRADLE_OUT_X = CRADLE_IN_X + END_WALL                # outer face of end wall
CRADLE_Y0 = -LIP_T
CRADLE_BACK_Y = SCREEN_D + FIT + BACK_T              # back face of the cradle
CRADLE_TOP_Z = SCREEN_H / 2 + FIT
CRADLE_BOTTOM_Z = -(SCREEN_H / 2 + FIT + WALL)
CHEEK_IN_X = CRADLE_OUT_X + FRICTION_GAP
CHEEK_OUT_X = CHEEK_IN_X + CHEEK_T
SPINE_Y0 = CRADLE_BACK_Y
SPINE_Y1 = SPINE_Y0 + SPINE_T
POD_Y1 = SPINE_Y1 + POD_ENVELOPE_D
BRACE_Y0 = SURROUND_BACK_Y - BRACE_DEPTH
WALL_Y = SURROUND_BACK_Y + 2 * CLEAT_T               # where the wall is when hung
_SWING_R = max(                                       # farthest cradle corner from the axis
    ((y - PIVOT_Y) ** 2 + z ** 2) ** 0.5
    for y in (CRADLE_Y0, CRADLE_BACK_Y)
    for z in (CRADLE_TOP_Z, CRADLE_BOTTOM_Z)
)
RAIL_IN_Z = _SWING_R + RAIL_CLEAR                    # rails start outside the cradle's swing
RAIL_OUT_Z = RAIL_IN_Z + RAIL_H
