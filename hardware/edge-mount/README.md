# Edge mount

3D-printed frame for the Corsair Xeneon Edge with the Pi behind it. Hangs on a wall
(French cleat) or stands on a shelf (bolt-on feet); the screen tilts ±20° on two friction
knobs. Design: `docs/superpowers/specs/2026-10-09-edge-pi-mount-design.md`.

Geometry is code (CadQuery). Every dimension is in `edgemount/params.py`: change a number,
rebuild, re-run the checks.

## Use

```bash
cd hardware/edge-mount
uv run pytest                                  # fit checks: bed size, tilt sweep, bolt alignment
uv run python -m edgemount.build               # out/step, out/stl, out/png
uv run python -m edgemount.build test_strip    # one part only
```

`out/step/*.step` opens in Onshape (Import, then drag in). `assembly_wall.step` and
`assembly_shelf.step` hold every part in place. STLs come out in assembly position: lay
each one flat in the slicer as the Print table says.

## Before anything big: the test strip

Print `test_strip` (a 20 mm slice of the cradle centre). Bolt it to the Edge with the two
1/4-20 bolts, magnetic backing on. Check:

1. Both bolts go in without forcing. If the spacing is off, change `THREAD_Z` (half the
   distance between the hole centres, now 25). If the spacing is right but the strip sits
   too high or low on the screen, change `THREAD_Z_MID` (the pair's centre; + is up).
2. The bottom lip meets the screen's bottom edge and covers bezel, not picture: `LIP`.
3. The screen sits flat against the back plate: `SCREEN_D`, `FIT`.

Then fill in `LIP` from the bezel width, and `PORT_CUTOUTS` once you know which edge the
Edge's connectors are on.

## Print

All PETG except the washers (TPU). 0.2 mm layers, 4 walls, 25 % gyroid.

| Part | Qty | Lay it on | Supports |
|---|---|---|---|
| test_strip | 1 | its back | no |
| cradle_left / cradle_right | 1 + 1 | the back plate | yes: the pivot boss and stop pin stick out sideways |
| spine | 1 | its back | no |
| pod_pi4_poe | 1 | its floor | no |
| surround_left / surround_right | 1 + 1 | the cheek's outer face | no |
| brace_left / brace_right | 1 + 1 | the front face; brace_left goes corner to corner | no (the hook is a 45° bevel) |
| knob | 2 | its floor | no |
| washer | 2 | flat, TPU | no |
| wall_cleat | 2 | the wall face | no |
| foot | 2 | its bottom | no |

## Buy

Stainless (A2) where you can: the backing's 14 magnets grab steel.

| What | Qty | Where |
|---|---|---|
| 1/4-20 button-head bolt, ~3/4" (spine 6 + cradle back 6.5 + gap 0.4 + thread depth in the backing; measure the depth first) | 2 | spine → screen |
| M6 × 20 bolt + M6 nut | 2 + 2 | pivots |
| M3 heat-set insert, 4 mm hole, 5 mm long | 16 | cradle back 4, spine 4, brace ends 4, cheek bottoms 4 |
| M3 × 10 | 4 | spine → cradle |
| M3 × 8 | 4 | pod → spine |
| M3 × 12 | 8 | cheeks → brace (4), feet → cheeks (4) |
| M3 × 16 + nut | 4 | surround centre joint |
| M3 × 25 + nut | 2 | brace lap joint |
| M2.5 × 6 self-tapping | 4 | Pi → pod standoffs |
| 4.5 mm countersunk wall screw + plug | 4 | wall cleats |

## Assemble

The cradle's bosses reach further out than the gap between the cheeks, and the top rail
sits over the cradle's open top, so the screen goes into the cradle first and the frame is
built around it.

1. Heat-set inserts: cradle back (4), spine back (4), brace ends (4), cheek bottoms (4).
2. Drop an M6 nut into each cradle end's hex pocket.
3. Bolt the cradle halves to the spine (4 × M3 × 10). Slide the Edge into the cradle from
   the top, then the two 1/4-20 bolts through spine and cradle into the backing.
4. Pod onto the spine (4 × M3 × 8; the bolt heads are easier to reach before the Pi is in),
   then the Pi onto the pod (M2.5). Micro-HDMI and USB-C to the Edge.
5. A washer over each boss.
6. Slide each surround half on from its side: boss into the cheek hole, stop pin into the
   arc slot.
7. Bolt the rail flanges together at the centre (4 × M3 × 16 + nuts), reaching in from
   behind the channels while the brace is still off.
8. Drop in the brace: left piece, then the right piece onto the lap; lap bolts
   (2 × M3 × 25 + nuts).
9. Bolt each cheek to the brace end (4 × M3 × 12).
10. M6 bolt through each knob into the nut. Snug the knobs until the screen holds its angle.
11. Wall: screw the two cleats level and spaced apart behind the brace, then hook the brace
    over them; the pads on the cheeks' lower back rest on the wall. Shelf: bolt the feet
    under the cheeks (4 × M3 × 12).
