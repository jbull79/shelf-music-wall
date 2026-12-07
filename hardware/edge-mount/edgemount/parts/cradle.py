"""Tilting tray the screen drops into from the top. Printed as two halves split at x = 0."""
from edgemount import params as P
from edgemount.geom import box, cyl_x, cyl_y, hex_x, mirror_x

BOSS_LEN = P.FRICTION_GAP + P.CHEEK_T - 1.0      # stops 1 mm short of the knob
PIN_LEN = P.FRICTION_GAP + P.STOP_PIN_INTO_CHEEK


def make_full():
    """Whole cradle as one solid, both halves together (for the assembly and checks)."""
    x_in, x_out = P.CRADLE_IN_X, P.CRADLE_OUT_X
    y0, y_back = P.CRADLE_Y0, P.CRADLE_BACK_Y
    z_bot, z_top = P.CRADLE_BOTTOM_Z, P.CRADLE_TOP_Z
    y_screen_back = P.SCREEN_D + P.FIT

    c = box(-x_out, x_out, y_screen_back, y_back, z_bot, z_top)            # back plate
    c = c.union(box(-x_out, x_out, y0, y_back, z_bot, z_bot + P.WALL))      # bottom wall
    for sx0, sx1 in ((x_in, x_out), (-x_out, -x_in)):                        # end walls
        c = c.union(box(sx0, sx1, y0, y_back, z_bot, z_top))
    # Front lips on the bottom and both ends; the top stays open so the screen drops in.
    c = c.union(box(-x_out, x_out, y0, 0, z_bot, -P.SCREEN_H / 2 + P.LIP))
    lip_x = P.SCREEN_W / 2 - P.LIP
    c = c.union(box(lip_x, x_out, y0, 0, z_bot, z_top))
    c = c.union(box(-x_out, -lip_x, y0, 0, z_bot, z_top))

    add, remove = _pivot_right()
    c = c.union(add).union(mirror_x(add))
    c = c.cut(remove).cut(mirror_x(remove))

    # 1/4-20 bolts into the backing: the holes sit on the split line, half in each half.
    for z in (P.THREAD_Z_MID + P.THREAD_Z, P.THREAD_Z_MID - P.THREAD_Z):
        c = c.cut(cyl_y(P.THREAD_CLEAR_D, y_screen_back - 1, y_back + 1, 0, z))
    # Heat-set inserts for the spine plate's M3 bolts, from the back face.
    for x, z in P.SPINE_CRADLE_BOLTS:
        c = c.cut(cyl_y(P.M3_INSERT_D, y_back - P.M3_INSERT_DEPTH, y_back + 1, x, z))
    for bx0, bx1, by0, by1, bz0, bz1 in P.PORT_CUTOUTS:
        c = c.cut(box(bx0, bx1, by0, by1, bz0, bz1))
    return c


def _pivot_right():
    """(material to add, material to remove) at the right-hand end."""
    x_out = P.CRADLE_OUT_X
    boss = cyl_x(P.BOSS_D, x_out - 0.01, x_out + BOSS_LEN, P.PIVOT_Y, 0)
    pin = stop_pin_right()
    bolt = cyl_x(P.M6_CLEAR_D, P.CRADLE_IN_X - 1, x_out + BOSS_LEN + 1, P.PIVOT_Y, 0)
    nut = hex_x(P.M6_NUT_AF + P.NUT_CLEAR, P.CRADLE_IN_X - 1, P.CRADLE_IN_X + P.M6_NUT_T + 0.4, P.PIVOT_Y, 0)
    return boss.union(pin), bolt.union(nut)


def stop_pin_right():
    """The pin that rides in the cheek's arc slot and stops the tilt."""
    x_out = P.CRADLE_OUT_X
    return cyl_x(P.STOP_PIN_D, x_out - 0.01, x_out + PIN_LEN, P.PIVOT_Y, P.STOP_PIN_R)


def make_right():
    """Printed part: right half (x >= 0)."""
    big = 1000
    return make_full().intersect(box(0, big, -big, big, -big, big))


def make_left():
    """Printed part: left half (x <= 0)."""
    big = 1000
    return make_full().intersect(box(-big, 0, -big, big, -big, big))
