//! Times shown in the computer's time zone, as the TS UI's `toLocale*String` calls show them.
//! The browser formats them itself (`Intl.DateTimeFormat` with the page's locale); desktop has
//! no locale database and shows 24-hour "HH:MM" and "Mon D" in the local time zone.

use noop_client::host::{iso_from_ms, now_ms};

/// `toLocaleTimeString([], { hour, minute: '2-digit' })` (`hour` is "2-digit" or "numeric").
pub fn time_text(ms: i64, hour: &str) -> String {
    #[cfg(target_family = "wasm")]
    {
        intl(ms, &[("hour", hour), ("minute", "2-digit")])
    }
    #[cfg(not(target_family = "wasm"))]
    {
        let _ = hour;
        local_iso(ms)[11..16].to_string()
    }
}

/// `toLocaleDateString([], { month: 'short', day: 'numeric' })`.
pub fn short_date_text(ms: i64) -> String {
    #[cfg(target_family = "wasm")]
    {
        intl(ms, &[("month", "short"), ("day", "numeric")])
    }
    #[cfg(not(target_family = "wasm"))]
    {
        const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        let iso = local_iso(ms);
        let month: usize = iso[5..7].parse().unwrap_or(1);
        let day: u32 = iso[8..10].parse().unwrap_or(1);
        format!("{} {day}", MONTHS[month.clamp(1, 12) - 1])
    }
}

/// Whether `ms` falls on today's local date (`toDateString() === new Date().toDateString()`).
pub fn is_today(ms: i64) -> bool {
    local_iso(ms)[..10] == local_iso(now_ms())[..10]
}

#[cfg(target_family = "wasm")]
fn intl(ms: i64, options: &[(&str, &str)]) -> String {
    let object = js_sys::Object::new();
    for (key, value) in options {
        let _ = js_sys::Reflect::set(&object, &(*key).into(), &(*value).into());
    }
    let format = js_sys::Intl::DateTimeFormat::new(&js_sys::Array::new(), &object).format();
    let date = js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(ms as f64));
    format.call1(&wasm_bindgen::JsValue::NULL, &date).ok().and_then(|v| v.as_string()).unwrap_or_default()
}

/// The ISO text of `ms` in the computer's time zone (as `iso_from_ms`, without the zone).
pub fn local_iso(ms: i64) -> String {
    iso_from_ms(ms + local_offset_ms(ms))
}

/// The local time zone's offset from UTC at `ms`.
#[cfg(all(unix, not(target_family = "wasm")))]
fn local_offset_ms(ms: i64) -> i64 {
    let seconds = ms.div_euclid(1000) as libc::time_t;
    // SAFETY: `localtime_r` writes only into `tm`, which outlives the call.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let ok = unsafe { !libc::localtime_r(&seconds, &mut tm).is_null() };
    if ok { tm.tm_gmtoff as i64 * 1000 } else { 0 }
}

/// In the browser `Intl` applies the zone; elsewhere without `localtime_r`, UTC.
#[cfg(not(all(unix, not(target_family = "wasm"))))]
fn local_offset_ms(_ms: i64) -> i64 {
    0
}

/// `toLocaleTimeString([], { hour12: false })`: "HH:MM:SS".
pub fn time_text_seconds(ms: i64) -> String {
    #[cfg(target_family = "wasm")]
    {
        let date = js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(ms as f64));
        let options = js_sys::Object::new();
        let _ = js_sys::Reflect::set(&options, &"hour12".into(), &false.into());
        date.to_locale_time_string_with_options("default", &options).into()
    }
    #[cfg(not(target_family = "wasm"))]
    {
        local_iso(ms)[11..19].to_string()
    }
}

/// `toLocaleDateString()`; desktop writes "M/D/YYYY".
pub fn date_text(ms: i64) -> String {
    #[cfg(target_family = "wasm")]
    {
        js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(ms as f64)).to_locale_date_string("default", &wasm_bindgen::JsValue::UNDEFINED).into()
    }
    #[cfg(not(target_family = "wasm"))]
    {
        let iso = local_iso(ms);
        let (y, m, d): (u32, u32, u32) = (iso[0..4].parse().unwrap_or(0), iso[5..7].parse().unwrap_or(0), iso[8..10].parse().unwrap_or(0));
        format!("{m}/{d}/{y}")
    }
}

/// `Intl.DateTimeFormat().resolvedOptions().timeZone`; desktop reads `TZ` or `/etc/localtime`.
pub fn time_zone_name() -> String {
    #[cfg(target_family = "wasm")]
    {
        let options = js_sys::Intl::DateTimeFormat::new(&js_sys::Array::new(), &js_sys::Object::new()).resolved_options();
        js_sys::Reflect::get(&options, &"timeZone".into()).ok().and_then(|v| v.as_string()).unwrap_or_default()
    }
    #[cfg(not(target_family = "wasm"))]
    {
        if let Some(tz) = std::env::var("TZ").ok().filter(|v| !v.is_empty()) {
            return tz.trim_start_matches(':').to_string();
        }
        std::fs::read_link("/etc/localtime")
            .ok()
            .and_then(|p| p.to_str().and_then(|s| s.split("zoneinfo/").nth(1)).map(str::to_string))
            .unwrap_or_else(|| "UTC".into())
    }
}

/// `localDateTime`: an instant as the `datetime-local` field shows it ("YYYY-MM-DDTHH:MM:SS").
pub fn naive_local_text(ms: i64) -> String {
    local_iso(ms)[..19].to_string()
}

/// `new Date(value).toISOString()` of a `datetime-local` value (local "YYYY-MM-DDTHH:MM[:SS]").
pub fn local_text_to_utc_iso(value: &str) -> Option<String> {
    let value = value.trim();
    let full = if value.len() == 16 { format!("{value}:00") } else { value.to_string() };
    if full.len() != 19 {
        return None;
    }
    #[cfg(target_family = "wasm")]
    {
        let date = js_sys::Date::new(&wasm_bindgen::JsValue::from_str(&full));
        let ms = date.get_time();
        (!ms.is_nan()).then(|| iso_from_ms(ms as i64))
    }
    #[cfg(not(target_family = "wasm"))]
    {
        let naive = noop_client::host::parse_iso_ms(&format!("{full}.000Z"))?;
        let guess = naive - local_offset_ms(naive);
        Some(iso_from_ms(naive - local_offset_ms(guess)))
    }
}
