-- A record of how the machine has been bearing up, kept over time.
--
-- Instantaneous readings answer "what is it now", which is not the question worth asking of a
-- wall that disappears intermittently: whether the CPU is creeping up, whether memory is
-- leaking, whether it runs hotter this week than last. Only a series answers that.
--
-- Written to the database rather than held in memory precisely because the interesting event
-- is the one that takes the process down with it. History in memory would be erased by the
-- very reboot it was recording.
--
-- Two things here are not readings and are worth explaining:
--
--   uptime_s   lets a reboot be *seen*. It climbs steadily and then resets, and that reset is
--              the only in-band evidence of a restart. Without it a gap in the samples could
--              equally be a stopped container.
--   at_ms      is wall-clock, so gaps are legible as time rather than as missing rows. A gap
--              IS the evidence of an outage -- the sampler stops when the machine does -- so
--              the absence of rows carries meaning and must not be filled in.
--
-- Nullable throughout: these come from kernel interfaces that may be absent on other hardware
-- or inside a container, and a missing figure must not stop the rest being recorded.
CREATE TABLE system_samples (
  at_ms           INTEGER NOT NULL PRIMARY KEY,
  cpu_busy        REAL,
  mem_used_bytes  INTEGER,
  mem_total_bytes INTEGER,
  temperature_c   REAL,
  uptime_s        INTEGER,
  -- The Pi's throttling word as written, e.g. "0x50000". Kept raw so a bit that turns out to
  -- matter later can be read out of history rather than only from the moment it happened.
  throttled       TEXT,
  link_flaps      INTEGER,
  -- Per-disk usage as JSON: the set of disks is configuration, not schema, and adding an NVMe
  -- should not need a migration.
  disks_json      TEXT
);

-- Every read is "the last N hours, oldest first", and every prune is "everything before X".
CREATE INDEX idx_system_samples_at ON system_samples (at_ms);
