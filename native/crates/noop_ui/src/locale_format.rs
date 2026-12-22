//! Dates and times as the TS UI's `Date.prototype.toLocale*String` calls print them: the
//! system locale (the first preferred language, as Chromium's default locale) and the local time
//! zone. macOS asks Core Foundation for the locale's pattern of the same ICU skeleton V8 uses;
//! the browser calls `Intl.DateTimeFormat`; elsewhere it falls back to en-US.

/// One `toLocale*String` call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Style {
    /// `toLocaleString()`: "12/22/2026, 9:05:03 AM".
    DateTime,
    /// `toLocaleDateString()`: "12/22/2026".
    Date,
    /// `toLocaleTimeString()`: "9:05:03 AM".
    Time,
    /// `toLocaleTimeString([], { hour12: false })`: "09:05:03".
    Time24,
    /// `toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })`: "9:05 AM".
    HourMinute,
    /// `toLocaleDateString([], { month: 'short', day: 'numeric' })`: "Dec 22".
    MonthDay,
}

impl Style {
    /// The ICU skeleton `Intl.DateTimeFormat` builds from the options.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn skeleton(self) -> &'static str {
        match self {
            Style::DateTime => "yMdjms",
            Style::Date => "yMd",
            Style::Time => "jms",
            Style::Time24 => "Hms",
            Style::HourMinute => "jm",
            Style::MonthDay => "MMMd",
        }
    }
}

/// `new Date(ms).toLocale*String(...)` for `style`.
pub fn format(ms: i64, style: Style) -> String {
    imp::format(ms, style)
}

/// `toLocaleString()`.
pub fn date_time(ms: i64) -> String {
    format(ms, Style::DateTime)
}

/// `toLocaleDateString()`.
pub fn date(ms: i64) -> String {
    format(ms, Style::Date)
}

/// `toLocaleTimeString()`.
pub fn time(ms: i64) -> String {
    format(ms, Style::Time)
}

#[cfg(target_os = "macos")]
mod imp {
    use super::Style;
    use std::{cell::RefCell, collections::HashMap, ffi::c_void};

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFIndex = isize;

    const UTF8: u32 = 0x0800_0100;
    /// Seconds between 1970-01-01 and Core Foundation's 2001-01-01 epoch.
    const CF_EPOCH: f64 = 978_307_200.;

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFLocaleCopyPreferredLanguages() -> CFTypeRef;
        fn CFArrayGetCount(array: CFTypeRef) -> CFIndex;
        fn CFArrayGetValueAtIndex(array: CFTypeRef, index: CFIndex) -> CFTypeRef;
        fn CFLocaleCreate(alloc: CFTypeRef, identifier: CFStringRef) -> CFTypeRef;
        fn CFLocaleCopyCurrent() -> CFTypeRef;
        fn CFDateFormatterCreateDateFormatFromTemplate(alloc: CFTypeRef, template: CFStringRef, options: usize, locale: CFTypeRef) -> CFStringRef;
        fn CFDateFormatterCreate(alloc: CFTypeRef, locale: CFTypeRef, date_style: CFIndex, time_style: CFIndex) -> CFTypeRef;
        fn CFDateFormatterSetFormat(formatter: CFTypeRef, format: CFStringRef);
        fn CFDateFormatterCreateStringWithAbsoluteTime(alloc: CFTypeRef, formatter: CFTypeRef, at: f64) -> CFStringRef;
        fn CFStringCreateWithBytes(alloc: CFTypeRef, bytes: *const u8, len: CFIndex, encoding: u32, external: u8) -> CFStringRef;
        fn CFStringGetLength(s: CFStringRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(len: CFIndex, encoding: u32) -> CFIndex;
        fn CFStringGetCString(s: CFStringRef, buffer: *mut u8, size: CFIndex, encoding: u32) -> u8;
        fn CFRelease(value: CFTypeRef);
    }

    fn cf_string(text: &str) -> CFStringRef {
        // SAFETY: the bytes are valid UTF-8 for the call's duration.
        unsafe { CFStringCreateWithBytes(std::ptr::null(), text.as_ptr(), text.len() as CFIndex, UTF8, 0) }
    }

    fn rust_string(s: CFStringRef) -> String {
        if s.is_null() {
            return String::new();
        }
        // SAFETY: `s` is a live CFString; the buffer is sized for its UTF-8 form plus NUL.
        unsafe {
            let size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(s), UTF8) + 1;
            let mut buffer = vec![0u8; size as usize];
            if CFStringGetCString(s, buffer.as_mut_ptr(), size, UTF8) == 0 {
                return String::new();
            }
            let end = buffer.iter().position(|b| *b == 0).unwrap_or(buffer.len());
            String::from_utf8_lossy(&buffer[..end]).into_owned()
        }
    }

    /// The first preferred language as a locale, without the user's format overrides
    /// (Chromium formats by the language alone, ignoring System Settings' 24-hour switch).
    fn locale() -> CFTypeRef {
        // SAFETY: Core Foundation "Copy"/"Create" results are owned here; the array is released
        // after its first item has been used to create the locale.
        unsafe {
            let languages = CFLocaleCopyPreferredLanguages();
            if !languages.is_null() {
                let locale = if CFArrayGetCount(languages) > 0 { CFLocaleCreate(std::ptr::null(), CFArrayGetValueAtIndex(languages, 0)) } else { std::ptr::null() };
                CFRelease(languages);
                if !locale.is_null() {
                    return locale;
                }
            }
            CFLocaleCopyCurrent()
        }
    }

    struct Formatter(CFTypeRef);

    thread_local! {
        /// One formatter per style, made on first use and kept (they are costly to create).
        static FORMATTERS: RefCell<HashMap<Style, Formatter>> = RefCell::new(HashMap::new());
    }

    fn formatter(style: Style) -> CFTypeRef {
        FORMATTERS.with(|cache| {
            cache
                .borrow_mut()
                .entry(style)
                .or_insert_with(|| {
                    // SAFETY: every object created here is released, except the formatter, which
                    // the cache keeps for the thread's lifetime.
                    unsafe {
                        let locale = locale();
                        let template = cf_string(style.skeleton());
                        let pattern = CFDateFormatterCreateDateFormatFromTemplate(std::ptr::null(), template, 0, locale);
                        let formatter = CFDateFormatterCreate(std::ptr::null(), locale, 0, 0);
                        if !pattern.is_null() {
                            CFDateFormatterSetFormat(formatter, pattern);
                            CFRelease(pattern);
                        }
                        CFRelease(template);
                        CFRelease(locale);
                        Formatter(formatter)
                    }
                })
                .0
        })
    }

    pub fn format(ms: i64, style: Style) -> String {
        let formatter = formatter(style);
        // SAFETY: `formatter` lives in the cache; the result string is released after copying.
        let text = unsafe {
            let s = CFDateFormatterCreateStringWithAbsoluteTime(std::ptr::null(), formatter, ms as f64 / 1000. - CF_EPOCH);
            let text = rust_string(s);
            if !s.is_null() {
                CFRelease(s);
            }
            text
        };
        // Chromium's ICU keeps a plain space before AM/PM where newer ICU writes U+202F.
        text.replace('\u{202F}', " ")
    }
}

#[cfg(target_family = "wasm")]
mod imp {
    use super::Style;

    pub fn format(ms: i64, style: Style) -> String {
        let object = js_sys::Object::new();
        let set = |key: &str, value: wasm_bindgen::JsValue| {
            let _ = js_sys::Reflect::set(&object, &key.into(), &value);
        };
        let date_parts = || {
            set("year", "numeric".into());
            set("month", "numeric".into());
            set("day", "numeric".into());
        };
        let time_parts = || {
            set("hour", "numeric".into());
            set("minute", "numeric".into());
            set("second", "numeric".into());
        };
        match style {
            Style::DateTime => {
                date_parts();
                time_parts();
            }
            Style::Date => date_parts(),
            Style::Time => time_parts(),
            Style::Time24 => {
                time_parts();
                set("hour12", false.into());
            }
            Style::HourMinute => {
                set("hour", "numeric".into());
                set("minute", "2-digit".into());
            }
            Style::MonthDay => {
                set("month", "short".into());
                set("day", "numeric".into());
            }
        }
        let format = js_sys::Intl::DateTimeFormat::new(&js_sys::Array::new(), &object).format();
        let date = js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(ms as f64));
        format.call1(&wasm_bindgen::JsValue::NULL, &date).ok().and_then(|v| v.as_string()).unwrap_or_default()
    }
}

#[cfg(not(any(target_os = "macos", target_family = "wasm")))]
mod imp {
    use super::Style;

    /// en-US, the locale Chromium falls back to.
    pub fn format(ms: i64, style: Style) -> String {
        const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        let iso = crate::local_time::local_iso(ms);
        let n = |range: std::ops::Range<usize>| iso[range].parse::<u32>().unwrap_or(0);
        let (y, mo, d, h, mi, s) = (n(0..4), n(5..7), n(8..10), n(11..13), n(14..16), n(17..19));
        let (h12, ampm) = (if h % 12 == 0 { 12 } else { h % 12 }, if h < 12 { "AM" } else { "PM" });
        let date = format!("{mo}/{d}/{y}");
        let time = format!("{h12}:{mi:02}:{s:02} {ampm}");
        match style {
            Style::DateTime => format!("{date}, {time}"),
            Style::Date => date,
            Style::Time => time,
            Style::Time24 => format!("{h:02}:{mi:02}:{s:02}"),
            Style::HourMinute => format!("{h12}:{mi:02} {ampm}"),
            Style::MonthDay => format!("{} {d}", MONTHS[(mo.clamp(1, 12) - 1) as usize]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Every style prints something with the instant's digits in it (the exact text follows the
    // machine's locale, as in TS).
    #[test]
    fn styles_print_the_instant() {
        let ms = noop_client::host::parse_iso_ms("2026-12-22T09:05:03.000Z").unwrap();
        for style in [Style::DateTime, Style::Date, Style::Time, Style::Time24, Style::HourMinute, Style::MonthDay] {
            let text = format(ms, style);
            assert!(text.chars().any(|c| c.is_ascii_digit()), "{style:?}: {text}");
            assert!(!text.contains('\u{202F}'), "{style:?}: {text}");
        }
        assert!(date(ms).contains("2026"));
        assert!(format(ms, Style::Time24).contains(":03"));
    }
}
