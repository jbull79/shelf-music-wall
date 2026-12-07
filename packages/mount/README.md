# @shelf/mount

The privileged half of storage: it mounts SMB shares and does nothing else.

## Why it is a separate package

Mounting needs `CAP_SYS_ADMIN`. The process that serves a web page to the house must never
have that, so the capability is confined to a container that has one job, no network listener,
and a Unix socket as its entire interface.

## It does not run on the development Mac

It is deliberately absent from `compose.yml` and `compose.dev.yml`. colima's VM has no `cifs`
kernel module, and granting `SYS_ADMIN` to a container on a laptop to exercise a feature is a
bad trade. It is wired up in `docker/compose.pi.yml`, which is where the requirements are
written down.

**The consequence, so nobody is surprised:** on the Mac, shares cannot be added.
`GET /api/storage/sources` returns `canAddShares: false`, and the settings panel says so rather
than offering a button that cannot work. The local source is unaffected — that music arrives
through an ordinary bind mount.

## What is tested without it

Everything except the actual `mount(2)`: argument construction, share validation, credential
handling and lifetime, the mount/unmount/test/status API, and the client. 31 tests. What is
*not* proved until it runs on real hardware is that CIFS mounts succeed and that mount
propagation reaches the other containers — `rshared`/`rslave` is the part that most often
silently does not work, and its symptom is an empty directory rather than an error.

## Passwords

They pass through and are never kept. Not stored, not logged, and never on a command line —
mount options are visible in `/proc/mounts` and in any process listing, so credentials go in a
0600 file with a random name that exists for the length of one call.
