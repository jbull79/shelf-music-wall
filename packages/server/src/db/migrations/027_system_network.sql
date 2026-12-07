-- Network throughput per interface, as JSON: [{ name, rxBytesPerS, txBytesPerS }].
--
-- A rate, not the kernel's running byte counters: the counters reset at every reboot, so a
-- stored counter would need its neighbours to mean anything. The rate is worked out at sampling
-- time from the previous reading and stands on its own. JSON for the same reason as disks_json:
-- which interfaces exist is the machine's business, not the schema's.
ALTER TABLE system_samples ADD COLUMN net_json TEXT;
