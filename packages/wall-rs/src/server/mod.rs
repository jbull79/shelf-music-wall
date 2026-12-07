//! Talking to the Shelf server, as the current wall does: HTTP for the shelf and pictures, the
//! `/api/ws` socket for live state, and the heartbeat the host's watchdog listens for.

pub mod http;
pub mod model;
pub mod ws;
