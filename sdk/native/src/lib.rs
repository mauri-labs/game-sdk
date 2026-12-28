//! Native counterpart of embedded-session.mjs. The view adapter must authenticate
//! origin and frame, bind one random session per document, and gate user consent.
//! Accepted score values are for display only. No native actions are exposed.
use serde::{Deserialize, Deserializer};

pub const MAX_BYTES: usize = 2048;
const SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Event {
    Ready,
    Pause,
    Close,
    Score,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Message<'a> {
    version: u32,
    session: &'a str,
    seq: u64,
    #[serde(rename = "type")]
    event: Event,
    #[serde(default, deserialize_with = "score")]
    score: Option<u32>,
}

fn score<'de, D: Deserializer<'de>>(input: D) -> Result<Option<u32>, D::Error> {
    u32::deserialize(input).map(Some)
}

/// Stateless validator, so a host can serialize acceptance on its UI thread.
/// The host advances its counter once on success and invalidates it on close.
pub fn validate(session: &str, last: u64, packet: &[u8]) -> Option<(Event, Option<u32>)> {
    if !(1..=64).contains(&session.len())
        || !session
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || last >= SAFE_INTEGER
        || packet.len() > MAX_BYTES
    {
        return None;
    }
    let m: Message = serde_json::from_slice(packet).ok()?;
    if m.version != 1
        || m.session != session
        || m.seq != last + 1
        || (m.event == Event::Score) != m.score.is_some()
        || m.score.is_some_and(|n| n > 1_000_000_000)
    {
        return None;
    }
    Some((m.event, m.score))
}

/// Return 0 for invalid, 1 ready, 2 pause, 3 close, 4 display score.
/// No allocation is retained and neither buffer is ever modified.
///
/// # Safety
/// Each non-null pointer must be valid for its byte count until the call returns.
#[no_mangle]
pub unsafe extern "C" fn mauri_mini_event_v1(
    session: *const u8,
    session_len: u32,
    last: u64,
    packet: *const u8,
    length: u32,
) -> u32 {
    if session.is_null() || packet.is_null() || session_len > 64 || length > MAX_BYTES as u32 {
        return 0;
    }
    let Ok(id) =
        std::str::from_utf8(unsafe { std::slice::from_raw_parts(session, session_len as usize) })
    else {
        return 0;
    };
    let bytes = unsafe { std::slice::from_raw_parts(packet, length as usize) };
    match validate(id, last, bytes) {
        None => 0,
        Some((Event::Ready, _)) => 1,
        Some((Event::Pause, _)) => 2,
        Some((Event::Close, _)) => 3,
        Some((Event::Score, _)) => 4,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closed_schema_and_monotonic_session() {
        let good = r#"{"version":1,"session":"abc","seq":2,"type":"score","score":7}"#;
        assert_eq!(
            validate("abc", 1, good.as_bytes()),
            Some((Event::Score, Some(7)))
        );
        assert_eq!(validate("def", 1, good.as_bytes()), None);
        for last in [0, 2, u64::MAX] {
            assert_eq!(validate("abc", last, good.as_bytes()), None);
        }
        for field in [
            "null",
            "true",
            "7.1",
            "1000000001",
            "-1",
            "7,\"score\":9",
            "7,\"native\":true",
        ] {
            assert_eq!(
                validate(
                    "abc",
                    1,
                    good.replace(":7}", &format!(":{field}}}")).as_bytes()
                ),
                None
            );
        }
        assert_eq!(validate("abc", 1, &[0xff; 2050]), None);
        assert_eq!(
            unsafe { mauri_mini_event_v1(std::ptr::null(), 10, 0, std::ptr::null(), 20) },
            0
        );
    }
}

pub mod launch;
