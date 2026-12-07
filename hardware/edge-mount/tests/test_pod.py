from edgemount import params as P
from edgemount.geom import box, cyl_y
from edgemount.parts import pod_pi4_poe, spine
from tests.conftest import overlap


def test_pod_stays_inside_the_envelope():
    outside = pod_pi4_poe.make().cut(spine.pod_envelope())
    assert sum(s.Volume() for s in outside.vals()) < 1e-3


def test_pod_bolt_holes_line_up_with_the_spine_inserts():
    pod, sp = pod_pi4_poe.make(), spine.make()
    for x, z in P.POD_BOLTS:
        shank = cyl_y(3.0, P.SPINE_Y1 - 3, P.SPINE_Y1 + pod_pi4_poe.FLOOR_T, x, z)
        assert overlap(shank, pod) < 1e-3, f"pod hole missing at {x}, {z}"
        assert overlap(shank, sp) < 1e-3, f"spine insert hole missing at {x}, {z}"


def test_pi_board_fits_between_the_walls():
    w = P.POD_ENVELOPE_W - 2 * pod_pi4_poe.POD_WALL
    h = P.POD_ENVELOPE_H - 2 * pod_pi4_poe.POD_WALL
    assert pod_pi4_poe.BOARD_W < w and pod_pi4_poe.BOARD_H < h


def test_pi_and_hat_fit_under_the_open_back():
    """Pi 4 + official PoE HAT stack is ~24 mm above the PCB top, fan included."""
    pcb_top = P.SPINE_Y1 + pod_pi4_poe.FLOOR_T + pod_pi4_poe.STANDOFF_H + pod_pi4_poe.PCB_T
    assert pcb_top + pod_pi4_poe.STACK_ABOVE_PCB <= P.POD_Y1


def test_screen_bolt_heads_clear_the_pod():
    """The two 1/4-20 heads sit on the spine's back face, under the pod floor."""
    head_d, head_h = 11.0, 4.5
    pod = pod_pi4_poe.make()
    for z in (P.THREAD_Z_MID + P.THREAD_Z, P.THREAD_Z_MID - P.THREAD_Z):
        head = cyl_y(head_d, P.SPINE_Y1, P.SPINE_Y1 + head_h, 0, z)
        assert overlap(head, pod) < 1e-3, f"pod floor sits on the bolt head at z={z}"


def test_pi_holes_follow_the_pi4_drawing_seen_from_the_component_side():
    """Components face the wall (+Y). Seen from there, model +X is on the viewer's left, so
    the drawing's x runs along model -X; its y (GPIO edge up) runs along model +Z."""
    drawing = [(3.5, 3.5), (61.5, 3.5), (3.5, 52.5), (61.5, 52.5)]
    expected = {(-(x - 42.5), y - 28.0) for x, y in drawing}
    assert set(pod_pi4_poe.PI_HOLES) == expected


def test_network_end_of_the_board_faces_an_open_wall():
    """Ethernet and USB-A sit at the drawing's x = 85 end, which is model -X."""
    x0 = -P.POD_ENVELOPE_W / 2
    pcb_y = P.SPINE_Y1 + pod_pi4_poe.FLOOR_T + pod_pi4_poe.STANDOFF_H
    probe = box(x0 - 1, x0 + pod_pi4_poe.POD_WALL + 1, pcb_y + 2, pcb_y + 14, -20, 20)
    assert overlap(probe, pod_pi4_poe.make()) < 1e-3


def test_pod_bolt_heads_clear_the_pod_walls():
    head_d = 5.5
    floor_y = P.SPINE_Y1 + pod_pi4_poe.FLOOR_T
    pod = pod_pi4_poe.make()
    for x, z in P.POD_BOLTS:
        assert overlap(cyl_y(head_d, floor_y, floor_y + 3, x, z), pod) < 1e-3
