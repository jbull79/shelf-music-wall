"""Pod 1: Raspberry Pi 4 + official PoE HAT, components facing the wall, back open for the
HAT fan. Bolts to the spine's pod interface."""
from edgemount import params as P
from edgemount.geom import box, cyl_y

FLOOR_T = 3.0
POD_WALL = 2.5
STANDOFF_H = 5.0
STANDOFF_D = 6.0
# Pi 4 mounting holes relative to the board centre (board 85 x 56, holes 58 x 49).
BOARD_W, BOARD_H = 85.0, 56.0
# Components face the wall, so seen from there the Pi 4 drawing (GPIO edge up) runs with its
# x along model -X: the Ethernet/USB-A end is at -X and the USB-C/HDMI edge is at the bottom.
PI_HOLES = [(39.0, -24.5), (-19.0, -24.5), (39.0, 24.5), (-19.0, 24.5)]
PCB_T = 1.4
STACK_ABOVE_PCB = 24.0     # Pi 4 + official PoE HAT with its fan


def make():
    w, h = P.POD_ENVELOPE_W, P.POD_ENVELOPE_H
    y0, y1 = P.SPINE_Y1, P.POD_Y1
    x0, x1, z0, z1 = -w / 2, w / 2, -h / 2, h / 2

    pod = box(x0, x1, y0, y1, z0, z1).cut(
        box(x0 + POD_WALL, x1 - POD_WALL, y0 + FLOOR_T, y1 + 1, z0 + POD_WALL, z1 - POD_WALL)
    )
    floor_y = y0 + FLOOR_T
    pcb_y = floor_y + STANDOFF_H
    for x, z in PI_HOLES:
        pod = pod.union(cyl_y(STANDOFF_D, floor_y - 0.01, pcb_y, x, z))
        pod = pod.cut(cyl_y(2.5, floor_y - 2, pcb_y + 1, x, z))       # M2.5 self-tap
    for x, z in P.POD_BOLTS:
        pod = pod.cut(cyl_y(P.M3_CLEAR_D, y0 - 1, floor_y + 1, x, z))
    # USB-C, 2x micro-HDMI, audio along the bottom long edge.
    pod = pod.cut(box(-BOARD_W / 2, BOARD_W / 2, pcb_y - 2, pcb_y + 14, z0 - 1, z0 + POD_WALL + 1))
    # Ethernet + USB-A on the left short edge (seen from the front).
    pod = pod.cut(box(x0 - 1, x0 + POD_WALL + 1, pcb_y - 2, y1 + 1, -BOARD_H / 2, BOARD_H / 2))
    # Room for the two 1/4-20 heads on the spine under the floor.
    for z in (P.THREAD_Z_MID + P.THREAD_Z, P.THREAD_Z_MID - P.THREAD_Z):
        pod = pod.cut(cyl_y(P.THREAD_HEAD_D, y0 - 1, floor_y + 0.01, 0, z))
    # Vent slots in the top wall.
    for i in range(7):
        sx = x0 + 15 + i * 11
        pod = pod.cut(box(sx, sx + 5, floor_y + 4, y1 - 4, z1 - POD_WALL - 1, z1 + 1))
    return pod
