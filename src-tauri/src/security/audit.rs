//! Bitácora append-only encadenada por hash.
//! entry_hash = HMAC-SHA256(prev_hash + timestamp + actor_id + payload, device_key).
