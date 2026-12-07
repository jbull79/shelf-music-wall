-- The two readings that answer "was it the heat, or was it the power?".
--
-- Added after the first deploy of the health panel to real hardware reported null for exactly
-- the figures that mattered. The container cannot run `vcgencmd` (no binary, no /dev/vcio) and
-- cannot read /dev/kmsg, so throttling and link flaps both came back blank -- the two questions
-- the panel exists to settle.
--
-- Both of these come from sysfs instead, which the container can already read:
--
--   under_voltage   the `rpi_volt` hwmon alarm: 1 while the supply is below critical. A live
--                   alarm rather than a since-boot flag, which is why it is sampled -- the
--                   record of *when* it went high is what survives a reboot, and that is the
--                   same evidence vcgencmd's sticky bit would have given.
--   poe_current_ma  the `rpi_poe` HAT's supply current. A supply that is sagging under load
--                   shows here before it shows anywhere else.
--
-- links_json holds carrier changes per interface. Per interface on purpose: on shelf eth0
-- read 82 and wlan0 read 2, which says the cable is failing and the wireless is fine. A single
-- combined number would only have said "something is flapping".
ALTER TABLE system_samples ADD COLUMN under_voltage INTEGER;
ALTER TABLE system_samples ADD COLUMN poe_current_ma INTEGER;
ALTER TABLE system_samples ADD COLUMN links_json TEXT;
