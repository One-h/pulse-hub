fn is_token_boundary(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '"' | '\''
                | '('
                | ')'
                | '['
                | ']'
                | '{'
                | '}'
                | '<'
                | '>'
                | '，'
                | '。'
                | '；'
                | '：'
                | '！'
                | '？'
                | ','
        )
}

fn is_cjk_unified(ch: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&ch)
}

fn is_natural_break_before(ch: char) -> bool {
    ch.is_whitespace()
        || ch == '\n'
        || is_cjk_unified(ch)
        || ch.is_ascii_digit()
        || matches!(
            ch,
            '.' | ','
                | ';'
                | ':'
                | '!'
                | '?'
                | '。'
                | '，'
                | '；'
                | '：'
                | '！'
                | '？'
                | '、'
                | ')'
                | '）'
                | '】'
                | '」'
                | '』'
                | '>'
                | '*'
                | '-'
                | '"'
                | '\''
                | '`'
        )
}

fn is_natural_break_after(ch: char) -> bool {
    ch.is_whitespace()
        || ch == '\n'
        || is_cjk_unified(ch)
        || ch.is_ascii_uppercase()
        || ch.is_ascii_digit()
        || matches!(
            ch,
            '(' | '['
                | '（'
                | '【'
                | '「'
                | '『'
                | '"'
                | '\''
                | '#'
                | '*'
                | '+'
                | '-'
                | '>'
                | '•'
                | '·'
        )
}

fn is_ext_filename(s: &str, allow_dot_in_stem: bool) -> bool {
    let Some((stem, ext)) = s.split_once('.') else {
        return false;
    };
    if stem.is_empty() || ext.is_empty() || !ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return false;
    }
    stem.bytes().all(|b| {
        b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || (allow_dot_in_stem && b == b'.')
    })
}

fn is_drive_prefix(before_token: &str) -> bool {
    let bytes = before_token.as_bytes();
    if bytes.len() < 2 || bytes[bytes.len() - 1] != b':' {
        return false;
    }
    let drive = bytes[bytes.len() - 2];
    if !drive.is_ascii_alphabetic() {
        return false;
    }
    if bytes.len() == 2 {
        return true;
    }
    let prev = bytes[bytes.len() - 3];
    !(prev.is_ascii_alphanumeric() || prev == b'_')
}

fn is_windows_path_newline_context(raw: &str, backslash_byte_idx: usize) -> bool {
    let before = &raw[..backslash_byte_idx];
    let mut start = backslash_byte_idx;
    for (idx, ch) in before.char_indices().rev() {
        if is_token_boundary(ch) {
            break;
        }
        if ch == 'n' && idx > 0 && before.as_bytes()[idx - 1] == b'\\' {
            break;
        }
        start = idx;
    }
    let before_token = &raw[start..backslash_byte_idx];

    let after = &raw[backslash_byte_idx + 2..];
    let mut end_rel = after.len();
    for (idx, ch) in after.char_indices() {
        if is_token_boundary(ch) {
            end_rel = idx;
            break;
        }
        if ch == '\\' && after[idx..].starts_with("\\n") {
            end_rel = idx;
            break;
        }
    }
    let after_token = &after[..end_rel];

    if before_token.contains('\\') || after_token.contains('\\') {
        return true;
    }
    if is_drive_prefix(before_token)
        && (after_token
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c == '_')
            || is_ext_filename(after_token, true))
    {
        return true;
    }
    if before_token
        .bytes()
        .last()
        .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && is_ext_filename(after_token, false)
    {
        return true;
    }
    false
}

fn find_closing_backticks_run(input: &str, search_from: usize, tick_len: usize) -> Option<usize> {
    let bytes = input.as_bytes();
    let mut idx = search_from;
    while idx < bytes.len() {
        let rel = input[idx..].find('`')?;
        let pos = idx + rel;
        let mut run = 0;
        while pos + run < bytes.len() && bytes[pos + run] == b'`' {
            run += 1;
        }
        if run == tick_len {
            return Some(pos);
        }
        idx = pos + run;
    }
    None
}

/// Safely restore double-escaped literal `\n` sequences (two-character backslash + `n`) into real
/// newlines for natural prose and list breaks while protecting backtick code spans and Windows paths.
pub(crate) fn unescape_double_escaped_newlines(raw: &str) -> String {
    if !raw.contains("\\n") {
        return raw.to_string();
    }

    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut tick_len = 0;
            while i + tick_len < bytes.len() && bytes[i + tick_len] == b'`' {
                tick_len += 1;
            }
            if let Some(close_tick) = find_closing_backticks_run(raw, i + tick_len, tick_len) {
                out.push_str(&raw[i..close_tick + tick_len]);
                i = close_tick + tick_len;
            } else {
                out.push_str(&raw[i..i + tick_len]);
                i += tick_len;
            }
            continue;
        }

        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            let next = bytes[i + 1];
            if next == b'\\' {
                out.push_str("\\\\");
                i += 2;
                continue;
            }
            if next == b'n' {
                let is_win_path = is_windows_path_newline_context(raw, i);
                let prev_is_natural =
                    i == 0 || out.chars().last().is_some_and(is_natural_break_before);
                let after_slice = &raw[i + 2..];
                let next_is_natural = after_slice.is_empty()
                    || after_slice.starts_with("\\n")
                    || after_slice
                        .chars()
                        .next()
                        .is_some_and(is_natural_break_after);

                if !is_win_path && (prev_is_natural || next_is_natural) {
                    out.push('\n');
                } else {
                    out.push_str("\\n");
                }
                i += 2;
                continue;
            }
        }

        let ch = raw[i..].chars().next().expect("valid utf-8 boundary");
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unescapes_prose_while_protecting_backticks_and_windows_paths() {
        assert_eq!(
            unescape_double_escaped_newlines("第一点。\\n2. 第二点。\\n\\n- 第三点"),
            "第一点。\n2. 第二点。\n\n- 第三点"
        );
        assert_eq!(
            unescape_double_escaped_newlines("Check. \\n2. Next"),
            "Check. \n2. Next"
        );
        assert_eq!(
            unescape_double_escaped_newlines("使用 `\\n` 换行。\\n2. 下一步"),
            "使用 `\\n` 换行。\n2. 下一步"
        );
        assert_eq!(
            unescape_double_escaped_newlines("示例 ``1.\\n2.`` 不变"),
            "示例 ``1.\\n2.`` 不变"
        );
        assert_eq!(
            unescape_double_escaped_newlines("路径 C:\\new\\file\\readme.md 保留"),
            "路径 C:\\new\\file\\readme.md 保留"
        );
        assert_eq!(
            unescape_double_escaped_newlines("目录 C:\\new 不被误改"),
            "目录 C:\\new 不被误改"
        );
        assert_eq!(
            unescape_double_escaped_newlines("文件 src\\new.ts 不被误改"),
            "文件 src\\new.ts 不被误改"
        );
    }
}
