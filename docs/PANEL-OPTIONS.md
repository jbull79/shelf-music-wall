# Panel options for the wall

**Status:** open as of 2026-10-04. Nothing ordered. Touch is a hard requirement.

## What the wall needs

- **Active area about 699 x 131mm or taller**, 1920 columns.
- **Touch, mandatory.** Capacitive, 10-point if possible, enumerating as a plain USB HID digitizer
  so the Pi needs no driver.
- **HDMI input**, selectable as a source. Not an Android media player with HDMI out.
- Driven by the Pi 5. No vendor software, no CMS.

## The market, after searching Alibaba, eBay, Amazon and the trade suppliers

**Bar-format capacitive touch stops at 24".** Above that, nothing off the shelf has touch at any
resolution. Every higher-resolution bar panel that *does* have touch (1920x720, 1920x515, 2560x666,
2880x864) is 10-13" -- automotive dash and PC-case parts, 230-300mm wide.

So at this width, touch means either a custom sensor or a 24" compromise.

## Pixel pitch, which matters for layout

| Panel | Active area | Resolution | Pitch | Square? |
|---|---|---|---|---|
| BOE DV280FBM-NB1, 28" | 698.4 x 130.9mm | 1920x360 | **0.364mm** | yes |
| XSY294HD001, 29.4" | 698.4 x 262mm | 1920x720 | **0.364mm** | yes |
| BOE DV240FBM-NB0, 24" | 579.9 x 121.1mm | 1920x360 | 0.302 x 0.336mm | **no** (1.11:1) |
| Corsair Xeneon Edge, 14.5" | 354.6 x 99.7mm | 2560x720 | **0.139mm** | yes |

The 28" and 29.4" are pixel-identical -- same square 0.364mm pitch, differing only in row count.
A 46px spine is 16.7mm on both, and 6.4mm on the Xeneon Edge.

## Route 2 -- 29.4" panel plus a custom sensor

The best panel found. **Xiamen Xinsenyue XSY294HD001**, model listed on Alibaba at **GBP 229.32**
(1-49 units), plus about GBP 20 shipping.

- 698.4 x 262mm active, **1920x720**, 0.364mm square pitch
- 500 nits, 3000:1, 178/178, 8ms, 100,000h
- Interface: usb / hdmi / wifi / Android(RJ45) -- HDMI is there, but confirm it is an *input*
- DC 9-30V, 50W. Metal case plus toughened glass. 25kg gross (crate included)
- Supplier: 11 years, 5.0/5 from 118 reviews, 100% on-time dispatch, 66% reorder rate,
  USD 300,000+ online revenue, response under 10h
- Offers custom logo and **custom size** from MOQ 20

**Why it is interesting beyond the price.** The width matches the 28" target to within 0.6mm and the
pitch is identical, so a spine keeps exactly the same physical width. The extra 360 rows are free
vertical space: a real 12" LP spine is 314mm tall, so 262mm reads at 83% of life size against the
28" panel's 42%.

**What is unresolved:** no touch option offered, the metal case and its own toughened glass fight an
etched-glass-in-aluminium enclosure, and the sensor has to come from somewhere else.

Sensor candidates, both unquoted:

- **Promptcontrol Technology** (Sichuan, 10 years, manufacturer, "private mold: yes") sell a
  standalone flexible PCAP glass touch screen at MOQ 1, GBP 45-61, in 6/12/15".
- **DongGuan Ever Glory Photoelectric** (5 years, #13 on the manufacturer leaderboard) make an 8.8"
  bar-format PCAP at GBP 42-65, MOQ 2, 99 sold, and custom USB 10-point PCAP modules at MOQ 20.

## Route 3 -- Promptcontrol build the whole thing at 28" or 29.4"

**PCT01-24T-Edge** is the only finished product found that meets every requirement, just too small:

- 24", **1920x360**, 16:3, projected-capacitive
- **Interface: DVI, USB, VGA, HDMI**
- 300 cd/m2, 1200:1, 5ms, 89 degrees all round, 50,000h backlight
- GBP 412.76-458.63, MOQ 2, **but a single sample is offered at GBP 458.63**
- 10kg, 1-year warranty, free spare parts, return and replacement
- Manufacturer, Sichuan, 10 years, 280 store reviews, 100% on-time dispatch, response under 4h

They already tool bar-format PCAP ("1/3 cut bar type" is a product line) and advertise private
mould, so the ask is whether they will build the same design on a 28" or 29.4" panel.

**What is unresolved:** price and feasibility at 28"/29.4", and the addressable RGB LED frame -- it
is an arcade product, and the light-up bezel needs omitting or disabling.

## Route 4 -- Corsair Xeneon Edge

**On order, arriving to test.** 14.5", 2560x720, 5-point capacitive, HDMI 2.0 plus USB-C. See
XENEON-EDGE.md for cabling and the kiosk setup.

Half the target width at 2.6x the pixel density, so it is not the finished object. It is a real
touch bar screen to develop against, and it has other uses if the wall goes another way, so the
money is not at risk.

## Route 5 -- two screens joined

The owner's idea, untested: dismantle the Xeneon Edge and see whether two panels can be butted together
into one wider surface.

Open questions: the bezel and the panel's own border set the minimum seam, the two halves need
driving as one surface (two HDMI inputs and an X/Wayland span, or one controller board that will not
exist for this panel), and the touch digitisers would report in two coordinate spaces needing
stitching. Worth an hour with the screen in hand before it is ruled in or out.

## Dead ends, so they are not researched again

- **Touch foil** (Displax, VisualPlanet, Zytronic). Not cuttable -- every electrode routes to one
  tail -- so 699 x 131mm means a bespoke pattern and tooling. Lower NRE than glass PCAP, but still
  NRE, with an MOQ, and the aspect may be under a vendor minimum.
- **Home-made IR bar.** About 276 emitter/receiver pairs at 6mm pitch, or 116 for a single axis.
  Killed by beam alignment over 700mm and the 400mm cheap-PCB limit forcing tiled, aligned boards.
- **Home-made capacitive strip** (MPR121 pads behind the glass). X only, no Y, so the expanded album
  view cannot be driven by touch. Viable as a fallback that depends on nobody else.
- **IR overlay frame.** Stands 5-12mm proud and 10-20mm wide, triggers before contact, blinded by
  sunlight, and 5-8mm beam pitch gives only 16-26 beams over 131mm.
- **BOE DV280FBM-NB1 with touch.** The datasheet says WLED backlight, no backlight driver, **no
  touch screen**. No 28" touch sensor overlay exists on any platform.
- **The Android bar units** (DNR Digital 28.6", Rextouch UWDS2800, Shenzhen Ystouch
  YS-AD231T/24T/29T/37T). All media players: USB, SD, LAN, TF card, cloud CMS. No HDMI input, so
  the Pi has nothing to plug into.
- **43" stretched bar** (ITD-Tech ITD43SDN101, Obeytouch OB430PTK5). 1920x360, 1073.8 x 201.3mm,
  real HDMI/DVI/VGA inputs -- but touch is listed as "PCAP (Customized)", i.e. a quote.

## Useful facts picked up on the way

- A VSDISPLAY buyer reports their 15" USB capacitive panel is "plug and play from Windows 7 up to
  11" and that they got it working **"through 4mm of glass at its limit"**. So their USB touch
  panels are genuine HID, and 4mm is the ceiling for sense-through. **Design for 3mm.**
- PCAP controllers want a real earth. A Pi on a two-pin supply floats, and floating installs jitter.
- A touch sensor sitting over a switching LCD needs a shield layer or a specified standoff, or it
  phantom-triggers. This is the standard integration failure.
- The 24" VSDISPLAY touch kit is **GBP 309 plus GBP 25** on eBay UK (not the USD 88 the vslcd.com
  page shows, which is shipping).
- The 28" 1920x360 panel with an HDMI/USB board, no touch, is GBP 323.99 plus GBP 22.66 from
  vsdisplaytechnology on eBay UK -- more than the bigger, higher-resolution Xinsenyue unit.

## The enquiry to send

Routes 2 and 3 need the same email. The questions that decide it:

1. Is the HDMI port a video **input**, selectable as a source, driven from an external Linux SBC?
2. Can it be supplied **without** the Android board and CMS -- panel, backlight driver and HDMI LVDS
   board only, open frame, no case?
3. Is there a capacitive touch option? How many points, and does the controller enumerate as a
   standard **USB HID digitizer**?
4. Front glass thickness, and is the sensor bonded to it?
5. Panel make and model number, and the active area in mm.
6. Separately: quote a **bare PCAP sensor, USB HID, 10-point, at 698 x 131mm and at 698 x 262mm**,
   including NRE and minimum quantity.
7. Can the addressable LED frame be omitted or disabled? (Promptcontrol only.)
8. Unit price at quantity 1 and 10, lead time, and shipping to the United Kingdom.
