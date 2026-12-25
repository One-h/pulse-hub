use crate::error::BusError;
use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, FixedOffset, Local, LocalResult, NaiveDate,
    NaiveDateTime, NaiveTime, TimeZone, Timelike, Utc,
};
use hub_contracts::notifications::parse_hhmm_minutes;
use hub_contracts::schedules::{
    validate_schedule_timezone, ScheduleKind, ScheduledTrigger, MIN_SCHEDULE_INTERVAL_SEC,
};

pub const MIN_SCHEDULE_INTERVAL_MS: i64 = (MIN_SCHEDULE_INTERVAL_SEC as i64) * 1000;

const MAX_CRON_SEARCH_YEARS: i32 = 4;

const MONTH_NAMES: &[(&str, u32)] = &[
    ("JAN", 1),
    ("FEB", 2),
    ("MAR", 3),
    ("APR", 4),
    ("MAY", 5),
    ("JUN", 6),
    ("JUL", 7),
    ("AUG", 8),
    ("SEP", 9),
    ("OCT", 10),
    ("NOV", 11),
    ("DEC", 12),
];

const DOW_NAMES: &[(&str, u32)] = &[
    ("SUN", 0),
    ("MON", 1),
    ("TUE", 2),
    ("WED", 3),
    ("THU", 4),
    ("FRI", 5),
    ("SAT", 6),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScheduleTimezone {
    Local,
    Fixed(FixedOffset),
}

pub fn parse_schedule_timezone(raw: &str) -> Result<ScheduleTimezone, BusError> {
    let norm = validate_schedule_timezone(raw)?;
    if norm == "local" {
        return Ok(ScheduleTimezone::Local);
    }
    if norm == "UTC" {
        let utc = FixedOffset::east_opt(0)
            .ok_or_else(|| BusError::InvalidInput("failed to construct UTC offset".into()))?;
        return Ok(ScheduleTimezone::Fixed(utc));
    }
    let sign = if norm.starts_with('-') { -1 } else { 1 };
    let rest = &norm[1..];
    let (hh, mm) = rest
        .split_once(':')
        .ok_or_else(|| BusError::InvalidInput(format!("invalid timezone offset '{raw}'")))?;
    let hour: i32 = hh
        .parse()
        .map_err(|_| BusError::InvalidInput(format!("invalid timezone hour '{raw}'")))?;
    let min: i32 = mm
        .parse()
        .map_err(|_| BusError::InvalidInput(format!("invalid timezone minute '{raw}'")))?;
    let total_secs = sign * (hour * 3600 + min * 60);
    let offset = FixedOffset::east_opt(total_secs)
        .ok_or_else(|| BusError::InvalidInput(format!("timezone offset out of range: '{raw}'")))?;
    Ok(ScheduleTimezone::Fixed(offset))
}

fn epoch_ms_to_naive_local(epoch_ms: i64, tz: ScheduleTimezone) -> NaiveDateTime {
    let dt_utc = DateTime::<Utc>::from_timestamp_millis(epoch_ms).unwrap_or(DateTime::UNIX_EPOCH);
    match tz {
        ScheduleTimezone::Local => dt_utc.with_timezone(&Local).naive_local(),
        ScheduleTimezone::Fixed(offset) => dt_utc.with_timezone(&offset).naive_local(),
    }
}

fn naive_local_to_epoch_ms_after(
    naive: NaiveDateTime,
    after_ms: i64,
    tz: ScheduleTimezone,
) -> Option<i64> {
    match tz {
        ScheduleTimezone::Fixed(offset) => match offset.from_local_datetime(&naive) {
            LocalResult::Single(dt) => {
                let ms = dt.timestamp_millis();
                (ms > after_ms).then_some(ms)
            }
            LocalResult::Ambiguous(first, second) => {
                let f = first.timestamp_millis();
                let s = second.timestamp_millis();
                if f > after_ms {
                    Some(f)
                } else if s > after_ms {
                    Some(s)
                } else {
                    None
                }
            }
            LocalResult::None => None,
        },
        ScheduleTimezone::Local => match Local.from_local_datetime(&naive) {
            LocalResult::Single(dt) => {
                let ms = dt.timestamp_millis();
                (ms > after_ms).then_some(ms)
            }
            LocalResult::Ambiguous(first, second) => {
                let f = first.timestamp_millis();
                let s = second.timestamp_millis();
                if f > after_ms {
                    Some(f)
                } else if s > after_ms {
                    Some(s)
                } else {
                    None
                }
            }
            LocalResult::None => None,
        },
    }
}

fn resolve_hhmm_or_skip_dst(
    date: NaiveDate,
    hour: u32,
    minute: u32,
    after_ms: i64,
    tz: ScheduleTimezone,
) -> Option<i64> {
    let time = NaiveTime::from_hms_opt(hour, minute, 0)?;
    let mut naive = date.and_time(time);
    // If local clock skipped forward over this exact time (DST spring-forward gap),
    // advance by minute up to 2 hours to find the first valid instant.
    for _ in 0..120 {
        if let Some(ms) = naive_local_to_epoch_ms_after(naive, after_ms, tz) {
            return Some(ms);
        }
        let valid_now = match tz {
            ScheduleTimezone::Fixed(offset) => {
                !matches!(offset.from_local_datetime(&naive), LocalResult::None)
            }
            ScheduleTimezone::Local => {
                !matches!(Local.from_local_datetime(&naive), LocalResult::None)
            }
        };
        if valid_now {
            // The wall-clock slot exists, it just isn't strictly after `after_ms`.
            return None;
        }
        naive += ChronoDuration::minutes(1);
    }
    None
}

pub fn is_same_local_date(a_ms: i64, b_ms: i64, tz: ScheduleTimezone) -> bool {
    epoch_ms_to_naive_local(a_ms, tz).date() == epoch_ms_to_naive_local(b_ms, tz).date()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CronField {
    mask: u64,
    is_wildcard: bool,
}

impl CronField {
    fn contains(self, val: u32) -> bool {
        val < 64 && (self.mask & (1u64 << val)) != 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CronSpec {
    minute: CronField,
    hour: CronField,
    dom: CronField,
    month: CronField,
    dow: CronField,
}

fn parse_cron_field(
    raw: &str,
    min: u32,
    max: u32,
    names: &[(&str, u32)],
    is_dow: bool,
    field_name: &str,
) -> Result<CronField, BusError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(BusError::InvalidInput(format!(
            "empty cron {field_name} field"
        )));
    }
    let is_wildcard = trimmed == "*";
    let mut mask = 0u64;

    let parse_val = |tok: &str| -> Result<u32, BusError> {
        let t = tok.trim();
        let upper = t.to_ascii_uppercase();
        if let Some((_, v)) = names.iter().find(|(k, _)| *k == upper) {
            return Ok(*v);
        }
        let n: u32 = t.parse().map_err(|_| {
            BusError::InvalidInput(format!("invalid cron value '{t}' in {field_name} field"))
        })?;
        if n < min || n > max {
            return Err(BusError::InvalidInput(format!(
                "cron value '{n}' out of range ({min}..={max}) in {field_name} field"
            )));
        }
        Ok(n)
    };

    for atom in trimmed.split(',') {
        let atom = atom.trim();
        let (base, step) = match atom.split_once('/') {
            Some((b, s)) => {
                let parsed_step: u32 = s.trim().parse().map_err(|_| {
                    BusError::InvalidInput(format!("invalid cron step '{s}' in {field_name} field"))
                })?;
                if parsed_step == 0 {
                    return Err(BusError::InvalidInput(format!(
                        "cron step must be >= 1 in {field_name} field"
                    )));
                }
                (b.trim(), parsed_step)
            }
            None => (atom, 1),
        };

        let (start, end) = if base == "*" {
            (min, max)
        } else if let Some((s_raw, e_raw)) = base.split_once('-') {
            let s = parse_val(s_raw)?;
            let e = parse_val(e_raw)?;
            if s > e {
                return Err(BusError::InvalidInput(format!(
                    "invalid cron range '{base}' in {field_name} field"
                )));
            }
            (s, e)
        } else {
            let single = parse_val(base)?;
            let end = if atom.contains('/') { max } else { single };
            (single, end)
        };

        let mut v = start;
        while v <= end {
            let bit = if is_dow && v == 7 { 0 } else { v };
            if bit < 64 {
                mask |= 1u64 << bit;
            }
            match v.checked_add(step) {
                Some(next) => v = next,
                None => break,
            }
        }
    }

    if mask == 0 {
        return Err(BusError::InvalidInput(format!(
            "cron {field_name} field matches no values"
        )));
    }
    Ok(CronField { mask, is_wildcard })
}

pub fn parse_cron(expr: &str) -> Result<CronSpec, BusError> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(BusError::InvalidInput(format!(
            "cron expression '{expr}' must contain exactly 5 fields"
        )));
    }
    Ok(CronSpec {
        minute: parse_cron_field(parts[0], 0, 59, &[], false, "minute")?,
        hour: parse_cron_field(parts[1], 0, 23, &[], false, "hour")?,
        dom: parse_cron_field(parts[2], 1, 31, &[], false, "day-of-month")?,
        month: parse_cron_field(parts[3], 1, 12, MONTH_NAMES, false, "month")?,
        dow: parse_cron_field(parts[4], 0, 7, DOW_NAMES, true, "day-of-week")?,
    })
}

impl CronSpec {
    fn day_matches(&self, date: NaiveDate) -> bool {
        let dom_match = self.dom.contains(date.day());
        let dow_num = date.weekday().num_days_from_sunday(); // Sun=0..Sat=6
        let dow_match = self.dow.contains(dow_num);
        if self.dom.is_wildcard && self.dow.is_wildcard {
            true
        } else if self.dom.is_wildcard {
            dow_match
        } else if self.dow.is_wildcard {
            dom_match
        } else {
            // Standard Vixie cron semantics: union when both dom and dow are constrained.
            dom_match || dow_match
        }
    }

    pub fn next_after_ms(&self, from_ms: i64, tz: ScheduleTimezone) -> Option<i64> {
        let start_local = epoch_ms_to_naive_local(from_ms, tz);
        let max_year = start_local.year().saturating_add(MAX_CRON_SEARCH_YEARS);

        let truncated =
            start_local
                .date()
                .and_hms_opt(start_local.hour(), start_local.minute(), 0)?;
        let mut cursor = truncated + ChronoDuration::minutes(1);

        while cursor.year() <= max_year {
            if !self.month.contains(cursor.month()) {
                let (next_year, next_month) = if cursor.month() == 12 {
                    (cursor.year().saturating_add(1), 1)
                } else {
                    (cursor.year(), cursor.month() + 1)
                };
                cursor = NaiveDate::from_ymd_opt(next_year, next_month, 1)?.and_hms_opt(0, 0, 0)?;
                continue;
            }
            if !self.day_matches(cursor.date()) {
                let next_date = cursor.date().succ_opt()?;
                cursor = next_date.and_hms_opt(0, 0, 0)?;
                continue;
            }
            if !self.hour.contains(cursor.hour()) {
                if cursor.hour() == 23 {
                    let next_date = cursor.date().succ_opt()?;
                    cursor = next_date.and_hms_opt(0, 0, 0)?;
                } else {
                    cursor = cursor.date().and_hms_opt(cursor.hour() + 1, 0, 0)?;
                }
                continue;
            }
            if !self.minute.contains(cursor.minute()) {
                cursor += ChronoDuration::minutes(1);
                continue;
            }

            if let Some(candidate_ms) = naive_local_to_epoch_ms_after(cursor, from_ms, tz) {
                return Some(candidate_ms);
            }
            cursor += ChronoDuration::minutes(1);
        }
        None
    }
}

/// Compute the next fire timestamp (epoch ms, strictly `> from_ms`) for `trigger`.
/// Returns `Ok(None)` when `trigger.enabled == false`.
pub fn next_fire_at_ms(trigger: &ScheduledTrigger, from_ms: i64) -> Result<Option<i64>, BusError> {
    if !trigger.enabled {
        return Ok(None);
    }
    let tz = parse_schedule_timezone(&trigger.timezone)?;
    match trigger.schedule_kind {
        ScheduleKind::DailyTime => {
            let (_, minutes) = parse_hhmm_minutes(&trigger.schedule_expr)?;
            let hh = u32::from(minutes / 60);
            let mm = u32::from(minutes % 60);
            let start_date = epoch_ms_to_naive_local(from_ms, tz).date();
            for offset in 0..8 {
                let Some(date) = start_date.checked_add_signed(ChronoDuration::days(offset)) else {
                    break;
                };
                if let Some(ms) = resolve_hhmm_or_skip_dst(date, hh, mm, from_ms, tz) {
                    return Ok(Some(ms));
                }
            }
            Ok(None)
        }
        ScheduleKind::WeekdaysTime => {
            let (_, minutes) = parse_hhmm_minutes(&trigger.schedule_expr)?;
            let hh = u32::from(minutes / 60);
            let mm = u32::from(minutes % 60);
            let start_date = epoch_ms_to_naive_local(from_ms, tz).date();
            for offset in 0..14 {
                let Some(date) = start_date.checked_add_signed(ChronoDuration::days(offset)) else {
                    break;
                };
                let weekday_num = date.weekday().num_days_from_monday();
                if weekday_num >= 5 {
                    continue;
                }
                if let Some(ms) = resolve_hhmm_or_skip_dst(date, hh, mm, from_ms, tz) {
                    return Ok(Some(ms));
                }
            }
            Ok(None)
        }
        ScheduleKind::OnWakeOnceDaily => {
            let expr = if trigger.schedule_expr.trim().is_empty() {
                "00:00"
            } else {
                trigger.schedule_expr.as_str()
            };
            let (_, minutes) = parse_hhmm_minutes(expr)?;
            let hh = u32::from(minutes / 60);
            let mm = u32::from(minutes % 60);
            let start_date = epoch_ms_to_naive_local(from_ms, tz).date();
            let already_fired_today = trigger
                .last_fired_at
                .is_some_and(|last_ms| is_same_local_date(last_ms, from_ms, tz));
            let first_offset = if already_fired_today { 1 } else { 0 };
            for offset in first_offset..8 {
                let Some(date) = start_date.checked_add_signed(ChronoDuration::days(offset)) else {
                    break;
                };
                if let Some(ms) = resolve_hhmm_or_skip_dst(date, hh, mm, from_ms, tz) {
                    return Ok(Some(ms));
                }
            }
            Ok(None)
        }
        ScheduleKind::Cron => {
            let spec = parse_cron(&trigger.schedule_expr)?;
            Ok(spec.next_after_ms(from_ms, tz))
        }
    }
}

/// Compute the next fire timestamp after a real trigger execution, guaranteeing at least
/// `MIN_SCHEDULE_INTERVAL_MS` (>= 60s) spacing between consecutive automatic fires.
pub fn next_fire_after_fire_ms(
    trigger: &ScheduledTrigger,
    fired_at_ms: i64,
) -> Result<Option<i64>, BusError> {
    let min_after_ms = fired_at_ms.saturating_add(MIN_SCHEDULE_INTERVAL_MS - 1);
    next_fire_at_ms(trigger, min_after_ms)
}
