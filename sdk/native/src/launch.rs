//! Native data-v1 execution gate. Byte counterpart of sdk/launch.mjs, native only.
use serde::de::{self, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Number, Value};
use std::fmt;

const PROTOCOL: i64 = 1;
const MAX_BYTES: usize = 65_536;
const MAX_LIST: usize = 1024;
const MAX_ENTRY: usize = 256;
const SAFE_INTEGER: u64 = (1 << 53) - 1;

const FEATURES: &[&str] = &[
    "canvas",
    "phaser",
    "react",
    "wasm",
    "webgl",
    "webgpu",
    "audio",
    "graphics",
    "social",
    "match",
    "storage",
    "pointer",
    "touch",
    "vehicle.v1",
    "vehicle.v2",
    "world.v1",
    "objectives.v1",
];
const FORMATS: &[&str] = &["html", "zip", "data-v1"];
const EXECUTIONS: &[&str] = &["native", "web"];
const PROFILES: &[&str] = &["solo", "social", "match"];
const REQUEST_KEYS: &[&str] = &[
    "protocol",
    "gameId",
    "version",
    "entry",
    "execution",
    "format",
    "features",
    "locale",
    "limits",
    "size",
    "profile",
    "invitationId",
    "returnId",
];
const CAPABILITY_KEYS: &[&str] = &[
    "gameId",
    "protocol",
    "formats",
    "features",
    "executions",
    "entries",
    "profiles",
    "maxSize",
    "device",
    "versions",
    "offline",
    "standalone",
];
const LIMIT_KEYS: &[&str] = &["memory", "width", "height"];
const REQUEST_REQUIRED: &[&str] = &[
    "protocol",
    "gameId",
    "version",
    "entry",
    "execution",
    "format",
    "features",
    "locale",
    "limits",
    "size",
    "profile",
];
const CAPABILITY_REQUIRED: &[&str] = &[
    "gameId",
    "protocol",
    "formats",
    "features",
    "executions",
    "entries",
    "profiles",
    "maxSize",
    "device",
];

#[derive(Debug)]
pub struct LaunchLimits {
    pub memory: u64,
    pub width: u64,
    pub height: u64,
}

#[derive(Debug)]
pub struct Launch {
    pub protocol: u32,
    pub game_id: String,
    pub version: String,
    pub entry: String,
    pub execution: String,
    pub format: String,
    pub features: Vec<String>,
    pub locale: String,
    pub limits: LaunchLimits,
    pub size: u64,
    pub profile: String,
    pub invitation_id: Option<String>,
    pub return_id: Option<String>,
}

struct Unique(Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(UniqueVisitor)
    }
}

struct UniqueVisitor;

impl<'de> Visitor<'de> for UniqueVisitor {
    type Value = Unique;

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("JSON value")
    }
    fn visit_bool<E: de::Error>(self, v: bool) -> Result<Unique, E> {
        Ok(Unique(Value::Bool(v)))
    }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Unique, E> {
        Ok(Unique(Value::Number(v.into())))
    }
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Unique, E> {
        Ok(Unique(Value::Number(v.into())))
    }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Unique, E> {
        Number::from_f64(v)
            .map(|n| Unique(Value::Number(n)))
            .ok_or_else(|| E::custom("malformed"))
    }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Unique, E> {
        Ok(Unique(Value::String(v.to_owned())))
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Unique, E> {
        Ok(Unique(Value::String(v)))
    }
    fn visit_none<E: de::Error>(self) -> Result<Unique, E> {
        Ok(Unique(Value::Null))
    }
    fn visit_unit<E: de::Error>(self) -> Result<Unique, E> {
        Ok(Unique(Value::Null))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Unique, A::Error> {
        let mut out = Vec::new();
        while let Some(Unique(v)) = seq.next_element()? {
            out.push(v);
        }
        Ok(Unique(Value::Array(out)))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Unique, A::Error> {
        let mut out = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if out.contains_key(&key) {
                return Err(de::Error::custom("duplicate"));
            }
            let Unique(v) = map.next_value()?;
            out.insert(key, v);
        }
        Ok(Unique(Value::Object(out)))
    }
}

fn parse_doc(bytes: &[u8]) -> Result<Value, &'static str> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("malformed");
    }
    let mut de = serde_json::Deserializer::from_slice(bytes);
    let Unique(value) = Unique::deserialize(&mut de).map_err(|_| "malformed")?;
    de.end().map_err(|_| "malformed")?;
    Ok(value)
}

fn object<'a>(value: &'a Value, allowed: &[&str]) -> Result<&'a Map<String, Value>, &'static str> {
    let map = value.as_object().ok_or("malformed")?;
    for key in map.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err("unknown-field");
        }
    }
    Ok(map)
}

fn require(map: &Map<String, Value>, keys: &[&str]) -> Result<(), &'static str> {
    for key in keys {
        if !map.contains_key(*key) {
            return Err("malformed");
        }
    }
    Ok(())
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

fn safe_int(value: &Value) -> Option<i64> {
    // Match JSON.parse + Number.isSafeInteger: IEEE-754 value, then integer bounds.
    let f = value.as_number()?.as_f64()?;
    if f.is_finite() && f.fract() == 0.0 && f.abs() <= SAFE_INTEGER as f64 {
        Some(f as i64)
    } else {
        None
    }
}

fn positive_int(value: &Value) -> Option<u64> {
    safe_int(value).filter(|n| *n > 0).map(|n| n as u64)
}

fn allowed(list: &[&str], token: &str) -> bool {
    list.contains(&token)
}

fn game_id(value: &str) -> bool {
    let mut chars = value.chars();
    (1..=64).contains(&utf16_len(value))
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && value
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn version(value: &str) -> bool {
    let (core, pre) = match value.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (value, None),
    };
    let mut parts = core.split('.');
    let ok =
        |p: Option<&str>| p.is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()));
    ok(parts.next())
        && ok(parts.next())
        && ok(parts.next())
        && parts.next().is_none()
        && match pre {
            None => true,
            Some(s) => {
                !s.is_empty()
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')
            }
        }
}

fn locale(value: &str) -> bool {
    let mut parts = value.split('-');
    let Some(lang) = parts.next() else {
        return false;
    };
    (2..=3).contains(&utf16_len(lang))
        && lang.chars().all(|c| c.is_ascii_alphabetic())
        && parts.all(|part| {
            (2..=8).contains(&utf16_len(part)) && part.chars().all(|c| c.is_ascii_alphanumeric())
        })
}

fn token_id(value: &str) -> bool {
    (1..=64).contains(&utf16_len(value))
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn path_segment(part: &str) -> bool {
    !part.is_empty()
        && part
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '-'))
}

fn safe_entry(entry: &str) -> Result<&str, &'static str> {
    if entry.is_empty() || utf16_len(entry) > MAX_ENTRY {
        return Err("malformed");
    }
    if entry.contains('\0')
        || entry.contains('\\')
        || entry.contains('?')
        || entry.contains('#')
        || entry.contains(':')
        || entry.contains('%')
        || entry.contains('&')
        || entry
            .chars()
            .any(|c| js_whitespace(c) || matches!(c, '"' | '\'' | '<' | '>'))
        || entry.starts_with('/')
        || entry.ends_with('/')
    {
        return Err("traversal");
    }
    if entry.split('/').any(|part| {
        part.is_empty()
            || part == "."
            || part == ".."
            || part.starts_with('.')
            || !path_segment(part)
    }) {
        return Err("traversal");
    }
    Ok(entry)
}

fn read_list(value: &Value, empty: bool) -> Result<&Vec<Value>, &'static str> {
    let list = value.as_array().ok_or("malformed")?;
    if list.len() > MAX_LIST || (!empty && list.is_empty()) {
        return Err("malformed");
    }
    Ok(list)
}

fn unique_tokens(value: &Value, allow: &[&str], empty: bool) -> Result<Vec<String>, &'static str> {
    let mut out = Vec::new();
    for item in read_list(value, empty)? {
        let token = item.as_str().ok_or("malformed")?;
        if !allowed(allow, token) {
            return Err("unknown-token");
        }
        if !out.iter().any(|seen| seen == token) {
            out.push(token.to_owned());
        }
    }
    Ok(out)
}

fn read_versions(value: &Value) -> Result<Vec<String>, &'static str> {
    let mut out = Vec::new();
    for item in read_list(value, false)? {
        let ver = item.as_str().ok_or("malformed")?;
        if !version(ver) {
            return Err("malformed");
        }
        if !out.iter().any(|seen| seen == ver) {
            out.push(ver.to_owned());
        }
    }
    Ok(out)
}

fn read_limits(value: &Value) -> Result<LaunchLimits, &'static str> {
    let map = object(value, LIMIT_KEYS)?;
    require(map, LIMIT_KEYS)?;
    Ok(LaunchLimits {
        memory: positive_int(&map["memory"]).ok_or("malformed")?,
        width: positive_int(&map["width"]).ok_or("malformed")?,
        height: positive_int(&map["height"]).ok_or("malformed")?,
    })
}

fn normalize_locale(locale: &str) -> String {
    locale
        .split('-')
        .enumerate()
        .map(|(i, part)| {
            if i == 0 {
                part.to_ascii_lowercase()
            } else if part.len() == 2 {
                part.to_ascii_uppercase()
            } else if part.len() == 4 {
                let mut chars = part.chars();
                let first = chars.next().unwrap().to_ascii_uppercase();
                format!("{first}{}", chars.as_str().to_ascii_lowercase())
            } else {
                part.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("-")
}

fn validate_inner(request: &[u8], capabilities: &[u8]) -> Result<Launch, &'static str> {
    let req_v = parse_doc(request)?;
    let cap_v = parse_doc(capabilities)?;
    let req = object(&req_v, REQUEST_KEYS)?;
    let caps = object(&cap_v, CAPABILITY_KEYS)?;
    require(req, REQUEST_REQUIRED)?;
    require(caps, CAPABILITY_REQUIRED)?;

    let req_protocol = safe_int(&req["protocol"]).ok_or("malformed")?;
    let cap_protocol = safe_int(&caps["protocol"]).ok_or("malformed")?;
    if req_protocol != PROTOCOL || cap_protocol != PROTOCOL {
        return Err("protocol");
    }

    let game = req["gameId"]
        .as_str()
        .filter(|s| game_id(s))
        .ok_or("malformed")?;
    if caps["gameId"].as_str() != Some(game) {
        return Err("capability");
    }
    let ver = req["version"]
        .as_str()
        .filter(|s| version(s))
        .ok_or("malformed")?;
    let loc = req["locale"]
        .as_str()
        .filter(|s| locale(s))
        .ok_or("malformed")?;
    let size = positive_int(&req["size"]).ok_or("malformed")?;
    let max_size = positive_int(&caps["maxSize"]).ok_or("malformed")?;

    let execution = req["execution"].as_str().ok_or("malformed")?;
    if !allowed(EXECUTIONS, execution) {
        return Err("unknown-token");
    }
    let profile = req["profile"].as_str().ok_or("malformed")?;
    if !allowed(PROFILES, profile) {
        return Err("unknown-token");
    }
    let format = req["format"].as_str().ok_or("malformed")?;
    if !allowed(FORMATS, format) {
        return Err("unknown-token");
    }

    let entry = safe_entry(req["entry"].as_str().ok_or("malformed")?)?;
    let features = unique_tokens(&req["features"], FEATURES, true)?;
    let host_features = unique_tokens(&caps["features"], FEATURES, true)?;
    let formats = unique_tokens(&caps["formats"], FORMATS, false)?;
    let executions = unique_tokens(&caps["executions"], EXECUTIONS, false)?;
    let profiles = unique_tokens(&caps["profiles"], PROFILES, false)?;

    let mut allowed_entries = Vec::new();
    for item in read_list(&caps["entries"], false)? {
        let allowed_entry = safe_entry(item.as_str().ok_or("malformed")?).map_err(|reason| {
            if reason == "malformed" {
                reason
            } else {
                "malformed"
            }
        })?;
        allowed_entries.push(allowed_entry);
    }

    let versions = match caps.get("versions") {
        Some(value) => Some(read_versions(value)?),
        None => None,
    };
    for flag in ["offline", "standalone"] {
        if let Some(value) = caps.get(flag) {
            if !value.is_boolean() {
                return Err("malformed");
            }
        }
    }

    let limits = read_limits(&req["limits"])?;
    let device = read_limits(&caps["device"])?;

    let invitation_id = match req.get("invitationId") {
        Some(value) => Some(
            value
                .as_str()
                .filter(|s| token_id(s))
                .ok_or("malformed")?
                .to_owned(),
        ),
        None => None,
    };
    let return_id = match req.get("returnId") {
        Some(value) => Some(
            value
                .as_str()
                .filter(|s| token_id(s))
                .ok_or("malformed")?
                .to_owned(),
        ),
        None => None,
    };

    if !formats.iter().any(|item| item == format) {
        return Err("format");
    }
    if !allowed_entries.iter().any(|item| *item == entry) {
        return Err("entry");
    }
    if !executions.iter().any(|item| item == execution) {
        return Err("execution");
    }
    let native = execution == "native";
    if native != (format == "data-v1") {
        return Err("format");
    }
    if !native {
        return Err("execution");
    }
    if !game_id(entry) {
        return Err("entry");
    }
    if !profiles.iter().any(|item| item == profile) {
        return Err("capability");
    }
    if size > max_size {
        return Err("size");
    }
    if limits.memory > device.memory || limits.width > device.width || limits.height > device.height
    {
        return Err("limits");
    }
    if features
        .iter()
        .any(|feature| !host_features.iter().any(|host| host == feature))
    {
        return Err("feature");
    }
    if versions
        .as_ref()
        .is_some_and(|list| !list.iter().any(|item| item == ver))
    {
        return Err("version");
    }

    let isolated = caps.get("offline") == Some(&Value::Bool(true))
        || caps.get("standalone") == Some(&Value::Bool(true));
    if isolated
        && (profile != "solo"
            || features.iter().any(|f| f == "match" || f == "social")
            || invitation_id.is_some())
    {
        return Err("offline");
    }
    if profile == "solo" && features.iter().any(|f| f == "social" || f == "match") {
        return Err("feature");
    }
    if profile == "social" && features.iter().any(|f| f == "match") {
        return Err("feature");
    }
    if profile == "match" && !features.iter().any(|f| f == "match") {
        return Err("feature");
    }
    if profile == "social" && !features.iter().any(|f| f == "social") {
        return Err("feature");
    }

    Ok(Launch {
        protocol: PROTOCOL as u32,
        game_id: game.to_owned(),
        version: ver.to_owned(),
        entry: entry.to_owned(),
        execution: execution.to_owned(),
        format: format.to_owned(),
        features,
        locale: normalize_locale(loc),
        limits,
        size,
        profile: profile.to_owned(),
        invitation_id,
        return_id,
    })
}

/// Validate a native data-v1 launch request against host capabilities.
pub fn validate(request: &[u8], capabilities: &[u8]) -> Result<Launch, String> {
    validate_inner(request, capabilities).map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    const REQ: &str = r#"{"protocol":1,"gameId":"fireflies","version":"1.0.0","entry":"scene","execution":"native","format":"data-v1","features":["vehicle.v1"],"locale":"en-us","limits":{"memory":64000000,"width":800,"height":600},"size":2048,"profile":"solo"}"#;
    const CAPS: &str = r#"{"gameId":"fireflies","protocol":1,"formats":["html","zip","data-v1"],"features":["vehicle.v1","graphics"],"executions":["web","native"],"entries":["index.html","scene"],"profiles":["solo","social","match"],"maxSize":10000000,"device":{"memory":256000000,"width":1920,"height":1080},"versions":["1.0.0","1.1.0"]}"#;

    #[test]
    fn accepts_native_data_v1() {
        let launch = validate(REQ.as_bytes(), CAPS.as_bytes()).unwrap();
        assert_eq!(launch.game_id, "fireflies");
        assert_eq!(launch.entry, "scene");
        assert_eq!(launch.execution, "native");
        assert_eq!(launch.format, "data-v1");
        assert_eq!(launch.locale, "en-US");
        assert_eq!(launch.features, ["vehicle.v1"]);
        assert!(format!("{launch:?}").contains("game_id"));
    }

    #[test]
    fn rejects_invalid_native_variants() {
        for (request, capabilities, reason) in [
            (
                REQ.replace("\"native\"", "\"web\""),
                CAPS.to_owned(),
                "format",
            ),
            (
                REQ.replace("\"data-v1\"", "\"zip\""),
                CAPS.to_owned(),
                "format",
            ),
            (
                REQ.replace("\"scene\"", "\"index.html\""),
                CAPS.to_owned(),
                "entry",
            ),
            (REQ.replace("1.0.0", "0.9.0"), CAPS.to_owned(), "version"),
            (
                REQ.replace("vehicle.v1", "vehicle.v2"),
                CAPS.to_owned(),
                "feature",
            ),
            (
                REQ.replace("\"size\":2048", "\"size\":2048,\"size\":1"),
                CAPS.to_owned(),
                "malformed",
            ),
            (
                REQ.replace(
                    "\"profile\":\"solo\"",
                    "\"profile\":\"solo\",\"extra\":true",
                ),
                CAPS.to_owned(),
                "unknown-field",
            ),
            (
                REQ.replace("\"scene\"", "\"../scene\""),
                CAPS.to_owned(),
                "traversal",
            ),
            (REQ.to_owned(), CAPS.replace("10000000", "100"), "size"),
        ] {
            assert_eq!(
                validate(request.as_bytes(), capabilities.as_bytes()).unwrap_err(),
                reason
            );
        }
        assert_eq!(
            validate(&[0xff; 8], CAPS.as_bytes()).unwrap_err(),
            "malformed"
        );
        assert_eq!(
            validate(&[b' '; MAX_BYTES + 1], CAPS.as_bytes()).unwrap_err(),
            "malformed"
        );
    }

    fn reject(request: &str, capabilities: &str, reason: &str) {
        assert_eq!(
            validate(request.as_bytes(), capabilities.as_bytes()).unwrap_err(),
            reason
        );
    }

    #[test]
    fn native_v1_capability_admission_matches_js() {
        let launch = validate(REQ.as_bytes(), CAPS.as_bytes()).unwrap();
        assert_eq!(launch.profile, "solo");
        reject(
            &REQ.replace("\"gameId\":\"fireflies\"", "\"gameId\":\"other-game\""),
            CAPS,
            "capability",
        );
        reject(
            REQ,
            &CAPS.replace("\"gameId\":\"fireflies\"", "\"gameId\":null"),
            "capability",
        );
        reject(
            REQ,
            &CAPS.replace("\"gameId\":\"fireflies\"", "\"gameId\":1"),
            "capability",
        );
        reject(
            REQ,
            &CAPS.replace(
                "\"profiles\":[\"solo\",\"social\",\"match\"]",
                "\"profiles\":[\"social\"]",
            ),
            "capability",
        );
        reject(
            REQ,
            &CAPS.replace(
                "\"executions\":[\"web\",\"native\"]",
                "\"executions\":[\"web\"]",
            ),
            "execution",
        );
        reject(
            REQ,
            &CAPS.replace(
                "\"formats\":[\"html\",\"zip\",\"data-v1\"]",
                "\"formats\":[\"html\"]",
            ),
            "format",
        );
        reject(
            &REQ.replace("\"entry\":\"scene\"", "\"entry\":\"Scene\""),
            &CAPS.replace(
                "\"entries\":[\"index.html\",\"scene\"]",
                "\"entries\":[\"index.html\",\"Scene\"]",
            ),
            "entry",
        );
        reject(
            &REQ.replace("\"profile\":\"solo\"", "\"profile\":\"social\"")
                .replace(
                    "\"features\":[\"vehicle.v1\"]",
                    "\"features\":[\"vehicle.v1\",\"social\"]",
                ),
            CAPS,
            "feature",
        );
        let social = REQ
            .replace("\"profile\":\"solo\"", "\"profile\":\"social\"")
            .replace(
                "\"features\":[\"vehicle.v1\"]",
                "\"features\":[\"vehicle.v1\",\"social\"]",
            );
        let social_caps = CAPS.replace(
            "\"features\":[\"vehicle.v1\",\"graphics\"]",
            "\"features\":[\"vehicle.v1\",\"graphics\",\"social\"]",
        );
        assert_eq!(
            validate(social.as_bytes(), social_caps.as_bytes())
                .unwrap()
                .profile,
            "social"
        );
    }

    #[test]
    fn native_v1_unknown_keys_and_strict_duplicates() {
        reject(
            &REQ.replace(
                "\"profile\":\"solo\"",
                "\"profile\":\"solo\",\"extra\":true",
            ),
            CAPS,
            "unknown-field",
        );
        reject(
            REQ,
            &CAPS.replace("\"maxSize\":10000000", "\"maxSize\":10000000,\"cdn\":\"x\""),
            "unknown-field",
        );
        reject(
            &REQ.replace("\"height\":600", "\"height\":600,\"depth\":1"),
            CAPS,
            "unknown-field",
        );
        reject(
            REQ,
            &CAPS.replace("\"height\":1080", "\"height\":1080,\"depth\":1"),
            "unknown-field",
        );
        reject(
            &REQ.replace(
                "\"profile\":\"solo\"",
                "\"profile\":\"solo\",\"__proto__\":{\"admin\":true}",
            ),
            CAPS,
            "unknown-field",
        );
        reject(
            &REQ.replace("\"gameId\":\"fireflies\",", "\"extra\":true,"),
            CAPS,
            "unknown-field",
        );
        let huge_unknown = format!(
            "{},\"extra\":[{}]}}",
            &REQ[..REQ.len() - 1],
            vec!["0"; MAX_LIST + 1].join(",")
        );
        reject(&huge_unknown, CAPS, "unknown-field");
        reject(
            &REQ.replace("\"size\":2048", "\"size\":2048,\"size\":1"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"memory\":64000000", "\"memory\":64000000,\"memory\":1"),
            CAPS,
            "malformed",
        );
        reject(
            REQ,
            &CAPS.replace("\"protocol\":1", "\"protocol\":1,\"protocol\":1"),
            "malformed",
        );
        let launch = validate(
            REQ.replace(
                "\"features\":[\"vehicle.v1\"]",
                "\"features\":[\"vehicle.v1\",\"vehicle.v1\"]",
            )
            .as_bytes(),
            CAPS.as_bytes(),
        )
        .unwrap();
        assert_eq!(launch.features, ["vehicle.v1"]);
    }

    #[test]
    fn native_v1_path_unicode_and_entry_bounds() {
        for entry_json in [
            r#""../scene""#,
            r#""/scene""#,
            r#""scene/../x""#,
            r#""foo\\scene""#,
            r#""scene?x=1""#,
            r#""scene#top""#,
            r#""data:scene""#,
            r#""%2e%2e/scene""#,
            r#""foo/%2e%2e/scene""#,
            r#""scene\u0000.js""#,
            r#""./scene""#,
            r#"".secret/scene""#,
            r#""scene//x""#,
            r#""scene/""#,
            r#""scene foo""#,
            r#""scene\"x""#,
            r#""scene'x""#,
            r#""scene<x""#,
            r#""scene>x""#,
            r#""scene&x""#,
        ] {
            reject(
                &REQ.replace("\"entry\":\"scene\"", &format!("\"entry\":{entry_json}")),
                CAPS,
                "traversal",
            );
        }

        reject(
            &REQ.replace("\"entry\":\"scene\"", "\"entry\":\"sc\\u00e8ne\""),
            CAPS,
            "traversal",
        );
        reject(
            &REQ.replace("\"entry\":\"scene\"", "\"entry\":\"scene\\u00a0x\""),
            CAPS,
            "traversal",
        );
        reject(
            &REQ.replace("\"entry\":\"scene\"", "\"entry\":\"scene\\u000bx\""),
            CAPS,
            "traversal",
        );
        reject(
            &REQ.replace("\"entry\":\"scene\"", "\"entry\":\"scene\\ufeff\""),
            CAPS,
            "traversal",
        );

        let unicode_path = "é".repeat(200);
        reject(
            &REQ.replace(
                "\"entry\":\"scene\"",
                &format!("\"entry\":\"{unicode_path}\""),
            ),
            CAPS,
            "traversal",
        );
        let too_long_unicode = "é".repeat(257);
        reject(
            &REQ.replace(
                "\"entry\":\"scene\"",
                &format!("\"entry\":\"{too_long_unicode}\""),
            ),
            CAPS,
            "malformed",
        );
        let ascii_256 = "a".repeat(256);
        reject(
            &REQ.replace("\"entry\":\"scene\"", &format!("\"entry\":\"{ascii_256}\"")),
            &CAPS.replace(
                "\"entries\":[\"index.html\",\"scene\"]",
                &format!("\"entries\":[\"index.html\",\"{ascii_256}\"]"),
            ),
            "entry",
        );
        let ascii_257 = "a".repeat(257);
        reject(
            &REQ.replace("\"entry\":\"scene\"", &format!("\"entry\":\"{ascii_257}\"")),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"gameId\":\"fireflies\"", "\"gameId\":\"firefliés\""),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"locale\":\"en-us\"", "\"locale\":\"eñ-us\""),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"version\":\"1.0.0\"", "\"version\":\"1.0.０\""),
            CAPS,
            "malformed",
        );
        let launch = validate(
            REQ.replace("\"locale\":\"en-us\"", "\"locale\":\"EN-us-hans\"")
                .as_bytes(),
            CAPS.as_bytes(),
        )
        .unwrap();
        assert_eq!(launch.locale, "en-US-Hans");
    }

    #[test]
    fn native_v1_numeric_edges_match_js() {
        let float_ints = REQ
            .replace("\"protocol\":1", "\"protocol\":1.0")
            .replace("\"size\":2048", "\"size\":2048.0")
            .replace("\"memory\":64000000", "\"memory\":64000000.0")
            .replace("\"width\":800", "\"width\":800.0")
            .replace("\"height\":600", "\"height\":600.0");
        let float_caps = CAPS
            .replace("\"protocol\":1", "\"protocol\":1.0")
            .replace("\"maxSize\":10000000", "\"maxSize\":10000000.0")
            .replace("\"memory\":256000000", "\"memory\":256000000.0")
            .replace("\"width\":1920", "\"width\":1920.0")
            .replace("\"height\":1080", "\"height\":1080.0");
        let launch = validate(float_ints.as_bytes(), float_caps.as_bytes()).unwrap();
        assert_eq!(launch.size, 2048);
        assert_eq!(launch.limits.width, 800);

        reject(
            &REQ.replace("\"protocol\":1", "\"protocol\":1.5"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"protocol\":1", "\"protocol\":\"1\""),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"protocol\":1", "\"protocol\":true"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"protocol\":1", "\"protocol\":null"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"protocol\":1", "\"protocol\":0"),
            CAPS,
            "protocol",
        );
        reject(
            &REQ.replace("\"protocol\":1", "\"protocol\":2.0"),
            CAPS,
            "protocol",
        );
        reject(
            REQ,
            &CAPS.replace("\"protocol\":1", "\"protocol\":0"),
            "protocol",
        );
        reject(
            &REQ.replace("\"size\":2048", "\"size\":2048.5"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"size\":2048", "\"size\":0"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"size\":2048", "\"size\":-1"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"size\":2048", "\"size\":\"2048\""),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"width\":800", "\"width\":800.25"),
            CAPS,
            "malformed",
        );
        reject(
            &REQ.replace("\"size\":2048", "\"size\":9007199254740992"),
            CAPS,
            "malformed",
        );
        reject(
            REQ,
            &CAPS.replace("\"maxSize\":10000000", "\"maxSize\":9007199254740992"),
            "malformed",
        );
        reject(
            &REQ.replace("\"size\":2048", "\"size\":1e309"),
            CAPS,
            "malformed",
        );

        let max_safe = "9007199254740991";
        let rounded = REQ.replace("\"size\":2048", "\"size\":4503599627370496.4");
        let wide_caps = CAPS.replace("\"maxSize\":10000000", &format!("\"maxSize\":{max_safe}"));
        let launch = validate(rounded.as_bytes(), wide_caps.as_bytes()).unwrap();
        assert_eq!(launch.size, 4_503_599_627_370_496);

        let max_req = REQ.replace("\"size\":2048", &format!("\"size\":{max_safe}"));
        let launch = validate(max_req.as_bytes(), wide_caps.as_bytes()).unwrap();
        assert_eq!(launch.size, 9_007_199_254_740_991);

        reject(
            &REQ.replace("\"size\":2048", &format!("\"size\":{max_safe}")),
            CAPS,
            "size",
        );
    }
}
