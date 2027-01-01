//! Files shared with say.sh and hear.sh. Each message has a date and physical line number.
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use regex::Regex;
#[cfg(unix)]
use rustix::fs::{Mode, OFlags, mkdirat, openat};
#[cfg(target_os = "linux")]
use rustix::fs::{ResolveFlags, openat2};
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    borrow::Cow,
    fs::File,
    io::{self, BufRead, BufReader, Write},
    ops::Range,
    path::Path,
    sync::LazyLock,
    time::SystemTime,
};

pub const KINDS: &[&str] = &[
    "STATUS",
    "ASK",
    "BLOCKED",
    "DONE",
    "CLAIM",
    "REVIEW-REQ",
    "REVIEW-RESULT",
    "HANDOFF",
    "ANSWER",
];
// Each rule carries an initial literal that is held back while streaming.
// Keep the expression and its conservative prefix together when adding rules.
const PRIVATE_RULES: &[(&str, &[u8])] = &[
    (r"eyJ[A-Za-z0-9_-]{20,}", b"eyj"),
    (r"bearer\s+[A-Za-z0-9._-]{20,}", b"bearer"),
    (r#"client_secret[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"client_secret"),
    (r#"api[_-]?key[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"api"),
    (r#"password[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"password"),
    (r#"passwd[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"passwd"),
    (r#"refresh_token[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"refresh_token"),
    (r#"access_token[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"access_token"),
    (r#"secret[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}"#, b"secret"),
    (r"xox[bpa]-", b"xox"),
    (r"gh[pousr]_", b"gh"),
    (r"github_pat_", b"github_pat_"),
    (r"sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}", b"sk-"),
    (r"AKIA[0-9A-Z]{16}", b"akia"),
    (r"AIza[0-9A-Za-z_-]{30,}", b"aiza"),
    (r"GOCSPX-", b"gocspx-"),
    (r"ya29\.", b"ya29."),
    (r"1//0[A-Za-z0-9_-]{20,}", b"1//0"),
    (r"-----BEGIN", b"-----begin"),
    (r"ATATT3", b"atatt3"),
];
static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
    let rules = PRIVATE_RULES.iter().map(|(rule, _)| *rule).collect::<Vec<_>>().join("|");
    Regex::new(&format!("(?i)(?:{rules})")).unwrap()
});
static UNICODE_ASCII_LETTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^[a-z]$").unwrap());
static BEARER_CONTINUATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)bearer\s*$").unwrap());
static PRIVATE_KEY_BEGIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)-----BEGIN.*PRIVATE KEY-----").unwrap());
static PRIVATE_KEY_END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)-----END.*PRIVATE KEY-----").unwrap());

/// Prefix that cannot begin a known credential, even if more bytes arrive.
/// Percent escapes, incomplete UTF-8 and Unicode that can fold to an ASCII
/// letter are held for the complete-line detector.
pub fn private_safe_prefix(bytes: &[u8]) -> usize {
    // An escape or Unicode character can complete a partial ASCII marker.
    // Scan only the preceding bytes so that marker suffixes remain buffered.
    let valid = match std::str::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => std::str::from_utf8(&bytes[..error.valid_up_to()]).expect("valid prefix"),
    };
    let cutoff = valid.char_indices().find_map(|(index, character)| {
        let folds_to_ascii = if character.is_ascii() {
            false
        } else {
            let mut encoded = [0; 4];
            UNICODE_ASCII_LETTER.is_match(character.encode_utf8(&mut encoded))
        };
        (character == '%' || folds_to_ascii).then_some(index)
    }).unwrap_or(valid.len());
    let plain = &bytes[..cutoff];
    for start in 0..plain.len() {
        let tail = &plain[start..];
        for (_, marker) in PRIVATE_RULES {
            let compared = tail.len().min(marker.len());
            if tail[..compared].eq_ignore_ascii_case(&marker[..compared]) {
                return start;
            }
        }
    }
    cutoff
}

/// A bearer label can be separated from its credential by line breaks.
pub fn private_may_continue(text: &str) -> bool {
    readings(text).any(|reading| BEARER_CONTINUATION.is_match(&reading))
}

/// Detect private-key block boundaries in plain or percent-encoded output.
pub fn private_key_boundaries(text: &str) -> (bool, bool) {
    let mut begin = false;
    let mut end = false;
    for reading in readings(text) {
        begin |= PRIVATE_KEY_BEGIN.is_match(&reading);
        end |= PRIVATE_KEY_END.is_match(&reading);
    }
    // If escape nesting exceeds the detector's limit, the hidden text could
    // be a private-key header. Keep following lines hidden rather than guess.
    begin |= !undecoded(text).is_empty();
    (begin, end)
}

#[cfg(test)]
mod streaming_private_tests {
    use super::*;

    #[test]
    fn every_secret_rule_stays_buffered_at_every_chunk_boundary() {
        let examples = [
            "eyJabcdefghijklmnopqrst", "Bearer abcdefghijklmnopqrst",
            "client_secret=abcdefgh", "api_key=abcdefgh", "password=abcdefgh",
            "passwd=abcdefgh", "refresh_token=abcdefgh", "access_token=abcdefgh",
            "secret=abcdefgh", "xoxb-", "ghp_", "github_pat_",
            "sk-abcdefghijklmnop", "AKIAABCDEFGHIJKLMNOP", "AIzaabcdefghijklmnopqrstuvwxyz1234",
            "GOCSPX-", "ya29.", "1//0abcdefghijklmnopqrst", "-----BEGIN", "ATATT3",
            "%73k-abcdefghijklmnop", "%2573k-abcdefghijklmnop", "s%6b-abcdefghijklmnop", "b%65arer abcdefghijklmnopqrst",
            "ſk-abcdefghijklmnop", "sK-abcdefghijklmnop",
        ];
        for secret in examples {
            assert!(private(secret), "fixture must be detected: {secret}");
            let input = format!("ordinary {secret}");
            let start = "ordinary ".len();
            for split in 1..=input.len() {
                let first = &input.as_bytes()[..split];
                let emitted = private_safe_prefix(first);
                assert!(emitted <= start, "released sensitive bytes at split {split}");
                let remaining = &input.as_bytes()[emitted..];
                assert!(private_safe_prefix(remaining) <= start - emitted);
            }
            // Exercise a process that writes one byte at a time, not just one split.
            let mut buffered = Vec::new();
            let mut released = Vec::new();
            for byte in input.bytes() {
                buffered.push(byte);
                let count = private_safe_prefix(&buffered);
                released.extend(buffered.drain(..count));
            }
            assert!(released.len() <= start, "released part of a secret: {secret}");
        }
    }

    #[test]
    fn ordinary_partial_output_can_stream_without_a_newline() {
        assert_eq!(private_safe_prefix(b"Working..."), b"Working...".len());
        assert_eq!(private_safe_prefix("Working…".as_bytes()), "Working…".len());
        assert_eq!(private_safe_prefix(b"working s"), b"working ".len());
        assert_eq!(private_safe_prefix(b"working %"), b"working ".len());
    }

    #[test]
    fn holds_multiline_bearer_and_detects_encoded_key_boundaries() {
        assert!(private_may_continue("Bearer \n\n"));
        assert!(private_may_continue("B%65arer\n"));
        assert!(!private_may_continue("Bearer hello\n"));
        assert_eq!(private_key_boundaries("-----BEGIN%20PRIVATE%20KEY-----"), (true, false));
        assert_eq!(private_key_boundaries("-----END%20PRIVATE%20KEY-----"), (false, true));
        let mut nested = "%2D".to_owned();
        for _ in 0..9 { nested = nested.replace('%', "%25"); }
        assert!(private_key_boundaries(&nested).0);
    }

    #[test]
    fn split_rules_preserve_the_previous_detector() {
        let previous = Regex::new(r#"(?i)eyJ[A-Za-z0-9_-]{20,}|bearer\s+[A-Za-z0-9._-]{20,}|(client_secret|api[_-]?key|password|passwd|refresh_token|access_token|secret)[" ]*[:=][" ]*[A-Za-z0-9/+._-]{8,}|xox[bpa]-|gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|GOCSPX-|ya29\.|1//0[A-Za-z0-9_-]{20,}|-----BEGIN|ATATT3"#).unwrap();
        let labels = ["client_secret", "api_key", "api-key", "apikey", "password", "passwd", "refresh_token", "access_token", "secret", "harmless"];
        for label in labels {
            for separator in ["=", ":", " = ", "\" : \""] {
                for value in ["", "short", "abcdefgh", "ABCdef123+/._-"] {
                    let sample = format!("{label}{separator}{value}");
                    assert_eq!(previous.is_match(&sample), PRIVATE.is_match(&sample), "{sample}");
                }
            }
        }
    }
}
/// Whether the text holds a credential of a known kind, as written or with %XX escapes, or holds escapes that are still
/// there after the last round of decoding.
pub fn private(text: &str) -> bool {
    let mut left = false;
    readings(text).any(|text| {
        left = escaped(&text);
        PRIVATE.is_match(&text)
    }) || left
}
/// Whether decoding the text once more would change it.
fn escaped(text: &str) -> bool {
    text.as_bytes()
        .windows(3)
        .any(|w| w[0] == b'%' && (b'0'..=b'7').contains(&w[1]) && w[2].is_ascii_hexdigit())
}
/// The text with its ASCII %XX escapes decoded once; `at` gets the place where each byte began. Other escapes only get
/// upper-case digits, so the result stays valid text. None when nothing changes.
fn unescape(text: &str, mut at: impl FnMut(usize)) -> Option<String> {
    let bytes = text.as_bytes();
    let digit = |i: usize| bytes.get(i).and_then(|b| (*b as char).to_digit(16));
    let (mut plain, mut i) = (Vec::with_capacity(bytes.len()), 0);
    while i < bytes.len() {
        match (bytes[i], digit(i + 1), digit(i + 2)) {
            (b'%', Some(high @ ..8), Some(low)) => {
                at(i);
                plain.push((high * 16 + low) as u8);
                i += 3;
            }
            (b'%', Some(_), Some(_)) => {
                for k in i..i + 3 {
                    at(k);
                    plain.push(bytes[k].to_ascii_uppercase());
                }
                i += 3;
            }
            (byte, ..) => {
                at(i);
                plain.push(byte);
                i += 1;
            }
        }
    }
    at(bytes.len());
    (plain != bytes).then(|| String::from_utf8(plain).expect("Only ASCII was decoded."))
}
/// How often escapes inside escapes are followed. Text that still holds escapes after that is treated as a secret.
const DEPTH: usize = 8;
/// The text as written, then with its %XX escapes decoded again and again, as far as that changes it and DEPTH allows.
pub fn readings(text: &str) -> impl Iterator<Item = Cow<'_, str>> {
    std::iter::successors(Some(Cow::Borrowed(text)), |text| {
        unescape(text, |_| ()).map(Cow::Owned)
    })
    .take(DEPTH + 1)
}
/// The decoded readings, each with the place in the text where every byte of it began.
pub fn decoded(text: &str) -> Vec<(String, Vec<usize>)> {
    let mut found: Vec<(String, Vec<usize>)> = Vec::new();
    while found.len() < DEPTH {
        let (last, before) = found
            .last()
            .map_or((text, None), |(text, at)| (text.as_str(), Some(at)));
        let mut at = Vec::new();
        let Some(plain) = unescape(last, |i| at.push(before.map_or(i, |before| before[i]))) else {
            break;
        };
        found.push((plain, at));
    }
    found
}
/// The words of the text that still hold escapes after the last round of decoding. Nothing more can be known about
/// them, so they are hidden whole.
pub fn undecoded(text: &str) -> Vec<Range<usize>> {
    undecoded_in(&decoded(text))
}
fn undecoded_in(layers: &[(String, Vec<usize>)]) -> Vec<Range<usize>> {
    let Some((last, at)) = layers.last().filter(|(last, _)| escaped(last)) else {
        return Vec::new();
    };
    let mut spans = Vec::new();
    let mut word = None;
    for (i, c) in last
        .char_indices()
        .chain(std::iter::once((last.len(), ' ')))
    {
        match (word, c.is_whitespace()) {
            (None, false) => word = Some(i),
            (Some(start), true) => {
                if escaped(&last[start..i]) {
                    spans.push(at[start]..at[i]);
                }
                word = None;
            }
            _ => (),
        }
    }
    spans
}
/// A password or key said in words or inside an address, and any long run of letters mixed with digits.
static SPOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:\b(?:password|passwort|passwd|passphrase|token|secret|(?:api|access)[ _-]?key)\b["']?\s*(?:is|ist|:|=)\s*["'`]?|://[^/\s:@]+:)(?P<value>[^\s"'`]{4,})|(?P<long>[a-z0-9]{20,}[a-z0-9_+=.~-]*)"#).unwrap()
});
/// The text with every secret it seems to hold replaced by "[hidden]", and the values taken out. Wider than `private`:
/// for text that is shown or sent on, where hiding a harmless word costs little. A secret written with %XX escapes is
/// given back in both forms.
pub fn conceal(text: &str) -> (String, Vec<String>) {
    let (mut spans, mut plain, layers) = (secrets(text), Vec::new(), decoded(text));
    for (reading, at) in &layers {
        for span in secrets(reading) {
            spans.push(at[span.start]..at[span.end]);
            plain.push(reading[span].to_owned());
        }
    }
    spans.extend(undecoded_in(&layers));
    spans.sort_by_key(|span| (span.start, span.end));
    let (mut shown, mut values, mut at) = (String::new(), Vec::new(), 0);
    for span in spans {
        if span.end <= at {
            continue;
        }
        let start = span.start.max(at);
        // A span that only continues the one before it is already covered by its mark.
        if span.start >= at {
            shown.push_str(&text[at..start]);
            shown.push_str("[hidden]");
        }
        values.push(text[start..span.end].to_owned());
        at = span.end;
    }
    shown.push_str(&text[at..]);
    for value in plain {
        if !values.contains(&value) {
            values.push(value);
        }
    }
    (shown, values)
}
/// Where the text seems to hold a secret, as written.
fn secrets(text: &str) -> Vec<Range<usize>> {
    let mut spans = Vec::new();
    for found in PRIVATE.find_iter(text) {
        let (mut start, mut end) = (found.start(), found.end());
        if found.as_str().starts_with("-----") {
            // A private key runs to its closing line, or to the end when that is missing.
            end = text[end..].find("-----END").map_or(text.len(), |at| {
                let close = end + at;
                text[close..]
                    .find('\n')
                    .map_or(text.len(), |line| close + line)
            });
        } else {
            // The label stays, the value goes, with the rest of its word.
            start += found
                .as_str()
                .rfind([':', '=', '"', ' '])
                .map_or(0, |at| at + 1);
            end += text[end..]
                .find(|c: char| c.is_whitespace() || "\"'`,;)}]".contains(c))
                .unwrap_or(text.len() - end);
        }
        spans.push(start..end);
    }
    for found in SPOKEN.captures_iter(text) {
        let digit = |value: &str| value.bytes().any(|b| b.is_ascii_digit());
        if let Some(value) = found
            .name("value")
            .filter(|v| digit(v.as_str()) || v.as_str().contains(['@', '#', '$', '%', '&']))
        {
            spans.push(
                value.start()
                    ..value.start()
                        + value
                            .as_str()
                            .trim_end_matches([';', ',', '.', ')', ']', '}'])
                            .len(),
            );
        } else if let Some(long) = found
            .name("long")
            .filter(|v| digit(v.as_str()) && v.as_str().bytes().any(|b| b.is_ascii_alphabetic()))
        {
            spans.push(long.start()..long.end());
        }
    }
    spans
}
fn agent(id: &str) -> bool {
    matches!(
        id,
        "MGR" | "CM" | "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "S7" | "S8"
    )
}
/// The person reading the channel. "ELROY" is an older alias that still reaches the same recipient.
pub const HUMAN: &str = "HUMAN";
fn recipient(to: &str) -> &str {
    if to == "ELROY" { HUMAN } else { to }
}
fn invalid(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg)
}
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Letter {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub ticket: String,
    pub text: String,
}
impl Letter {
    fn validate(&self) -> io::Result<()> {
        if !agent(&self.from) || !(agent(&self.to) || matches!(recipient(&self.to), "ALL" | HUMAN))
        {
            return Err(invalid("Unknown channel sender or recipient."));
        }
        if !KINDS.contains(&self.kind.as_str()) {
            return Err(invalid("Unknown message type."));
        }
        let ticket = &self.ticket;
        let slug = ticket
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            && ticket
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if ticket.len() > 128
            || !(ticket == "-"
                || slug
                || ticket
                    .strip_prefix("SD-")
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())))
        {
            return Err(invalid("Invalid ticket or repository name."));
        }
        if self.text.trim().is_empty()
            || self.text.chars().count() > 700
            || self.text.chars().any(char::is_control)
            || private(&self.text)
            || private(ticket)
        {
            return Err(invalid(
                "Use a single line of up to 700 characters without credentials.",
            ));
        }
        Ok(())
    }
}
#[derive(Serialize)]
pub struct Entry {
    pub id: String,
    pub time: String,
    #[serde(flatten)]
    pub letter: Letter,
}
pub struct Channel {
    #[cfg(unix)]
    dir: File,
    #[cfg(windows)]
    dir: cap_std::fs::Dir,
    pub relative_path: &'static str,
}

#[derive(Clone, Copy)]
enum FileMode {
    Read,
    Append,
    ReadWriteCreate,
    WriteCreate,
}

#[cfg(target_os = "linux")]
fn open_project_directory(root: &Path, flags: OFlags) -> io::Result<File> {
    Ok(openat2(
        rustix::fs::CWD,
        root,
        flags,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )?
    .into())
}

#[cfg(target_os = "linux")]
fn open_existing_channel(base: &File, path: &str, flags: OFlags) -> io::Result<File> {
    Ok(openat2(
        base,
        path,
        flags,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )?
    .into())
}

// macOS has openat but not Linux's openat2. Keep each directory open and
// reject a symlink at every component instead of resolving a joined path.
#[cfg(target_os = "macos")]
fn open_project_directory(root: &Path, flags: OFlags) -> io::Result<File> {
    use std::path::Component;
    let start = if root.is_absolute() { "/" } else { "." };
    let mut dir = File::from(openat(
        rustix::fs::CWD,
        start,
        flags | OFlags::NOFOLLOW,
        Mode::empty(),
    )?);
    for component in root.components() {
        let part = match component {
            Component::RootDir | Component::CurDir => continue,
            Component::ParentDir => std::ffi::OsStr::new(".."),
            Component::Normal(part) => part,
            Component::Prefix(_) => return Err(invalid("Invalid project path.")),
        };
        dir = openat(&dir, part, flags | OFlags::NOFOLLOW, Mode::empty())?.into();
    }
    Ok(dir)
}

#[cfg(target_os = "macos")]
fn open_existing_channel(base: &File, path: &str, flags: OFlags) -> io::Result<File> {
    use std::path::Component;
    let mut dir = base.try_clone()?;
    for component in Path::new(path).components() {
        let Component::Normal(part) = component else {
            return Err(invalid("Invalid channel path."));
        };
        dir = openat(&dir, part, flags | OFlags::NOFOLLOW, Mode::empty())?.into();
    }
    Ok(dir)
}

#[cfg(windows)]
fn open_windows_project(root: &Path) -> io::Result<cap_std::fs::Dir> {
    use cap_fs_ext::DirExt;
    use std::path::{Component, PathBuf};

    let mut components = root.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(invalid("Choose an absolute project folder."));
    };
    if !matches!(components.next(), Some(Component::RootDir)) {
        return Err(invalid("Choose an absolute project folder."));
    }
    let mut anchor = prefix.as_os_str().to_os_string();
    anchor.push("\\");
    let mut dir =
        cap_std::fs::Dir::open_ambient_dir(PathBuf::from(anchor), cap_std::ambient_authority())?;
    for component in components {
        match component {
            Component::Normal(part) => dir = dir.open_dir_nofollow(part)?,
            Component::CurDir => (),
            _ => return Err(invalid("Choose a canonical project folder.")),
        }
    }
    Ok(dir)
}

#[cfg(windows)]
fn windows_single_link(file: &File) -> io::Result<bool> {
    use std::{ffi::c_void, mem::MaybeUninit, os::windows::io::AsRawHandle};
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[repr(C)]
    struct FileInformation {
        attributes: u32,
        created: FileTime,
        accessed: FileTime,
        written: FileTime,
        volume: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(
            handle: *mut c_void,
            information: *mut FileInformation,
        ) -> i32;
    }
    let mut information = MaybeUninit::<FileInformation>::uninit();
    // SAFETY: the file owns a valid handle and information is writable storage
    // for the Win32 BY_HANDLE_FILE_INFORMATION structure.
    let okay =
        unsafe { GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) };
    if okay == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a successful call initialized the complete structure.
    let information = unsafe { information.assume_init() };
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    Ok(information.links == 1 && information.attributes & FILE_ATTRIBUTE_REPARSE_POINT == 0)
}

impl Channel {
    #[cfg(unix)]
    pub fn project(root: &Path, create: bool) -> io::Result<Self> {
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
        let base = open_project_directory(root, flags)?;
        let existing = "tasks/active/_SPRINT48-COMMS";
        match open_existing_channel(&base, existing, flags) {
            Ok(fd) => {
                return Ok(Self {
                    dir: fd,
                    relative_path: existing,
                });
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
        let mut parent = base;
        for name in [".tiller", "channel"] {
            if create {
                match mkdirat(&parent, name, Mode::RWXU) {
                    Ok(()) | Err(rustix::io::Errno::EXIST) => (),
                    Err(e) => return Err(e.into()),
                }
            }
            parent = openat(&parent, name, flags | OFlags::NOFOLLOW, Mode::empty())?.into();
        }
        Ok(Self {
            dir: parent,
            relative_path: ".tiller/channel",
        })
    }
    #[cfg(windows)]
    pub fn project(root: &Path, create: bool) -> io::Result<Self> {
        use cap_fs_ext::DirExt;
        let base = open_windows_project(root)?;
        let existing = "tasks/active/_SPRINT48-COMMS";
        let legacy = (|| {
            let mut dir = base.try_clone()?;
            for name in ["tasks", "active", "_SPRINT48-COMMS"] {
                dir = dir.open_dir_nofollow(name)?;
            }
            Ok::<_, io::Error>(dir)
        })();
        match legacy {
            Ok(dir) => {
                return Ok(Self {
                    dir,
                    relative_path: existing,
                });
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error),
        }
        let mut dir = base;
        for name in [".tiller", "channel"] {
            if create {
                match dir.create_dir(name) {
                    Ok(()) => (),
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
                    Err(error) => return Err(error),
                }
            }
            dir = dir.open_dir_nofollow(name)?;
        }
        Ok(Self {
            dir,
            relative_path: ".tiller/channel",
        })
    }
    #[cfg(unix)]
    fn file(&self, name: &str, mode: FileMode) -> io::Result<File> {
        let flags = match mode {
            FileMode::Read => OFlags::RDONLY,
            FileMode::Append => OFlags::WRONLY | OFlags::CREATE | OFlags::APPEND,
            FileMode::ReadWriteCreate => OFlags::RDWR | OFlags::CREATE,
            FileMode::WriteCreate => OFlags::WRONLY | OFlags::CREATE,
        };
        let file = File::from(openat(
            &self.dir,
            name,
            flags | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
            Mode::RUSR | Mode::WUSR,
        )?);
        let meta = file.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(invalid("Expected a regular channel file."));
        }
        Ok(file)
    }

    #[cfg(windows)]
    fn file(&self, name: &str, mode: FileMode) -> io::Result<File> {
        use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
        let mut options = cap_std::fs::OpenOptions::new();
        match mode {
            FileMode::Read => {
                options.read(true);
            }
            FileMode::Append => {
                options.write(true).append(true).create(true);
            }
            FileMode::ReadWriteCreate => {
                options.read(true).write(true).create(true);
            }
            FileMode::WriteCreate => {
                options.write(true).create(true);
            }
        }
        options.follow(FollowSymlinks::No);
        let file = self.dir.open_with(name, &options)?.into_std();
        if !file.metadata()?.is_file() || !windows_single_link(&file)? {
            return Err(invalid("Expected a regular channel file."));
        }
        Ok(file)
    }

    #[cfg(unix)]
    fn cursor_dir(&self) -> io::Result<Self> {
        match mkdirat(&self.dir, ".cursor", Mode::RWXU) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(e.into()),
        }
        Ok(Self {
            dir: openat(
                &self.dir,
                ".cursor",
                OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY,
                Mode::empty(),
            )?
            .into(),
            relative_path: ".cursor",
        })
    }

    #[cfg(windows)]
    fn cursor_dir(&self) -> io::Result<Self> {
        use cap_fs_ext::DirExt;
        match self.dir.create_dir(".cursor") {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
        Ok(Self {
            dir: self.dir.open_dir_nofollow(".cursor")?,
            relative_path: ".cursor",
        })
    }
    pub fn send(&self, msg: &Letter) -> io::Result<()> {
        msg.validate()?;
        #[cfg(unix)]
        let lock = self.file(".chat.lock", FileMode::Append)?;
        #[cfg(windows)]
        let lock = self.file(".chat.lock", FileMode::ReadWriteCreate)?;
        lock.try_lock()
            .map_err(|_| io::Error::other("The channel is busy. Retry the message."))?;
        let now: DateTime<Utc> = SystemTime::now().into();
        let mut out = self.file(&format!("chat-{}.md", now.date_naive()), FileMode::Append)?;
        let line = format!(
            "{} | {} -> {} | {} | {} | {}\n",
            now.format("%H:%M:%SZ"),
            msg.from,
            recipient(&msg.to),
            msg.kind,
            msg.ticket,
            msg.text.replace('|', "/")
        );
        out.write_all(line.as_bytes())?;
        out.sync_data()
    }
    pub fn inbox(&self, recipient: &str) -> io::Result<Vec<Entry>> {
        if !agent(recipient) {
            return Err(invalid("Unknown mailbox."));
        }
        let today = DateTime::<Utc>::from(SystemTime::now()).date_naive();
        let mut entries = std::collections::VecDeque::new();
        for day in [today.pred_opt().unwrap(), today] {
            let f = match self.file(&format!("chat-{day}.md"), FileMode::Read) {
                Ok(f) => f,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            };
            if f.metadata()?.len() > 32 * 1024 * 1024 {
                return Err(invalid("Daily channel file exceeds 32 MiB."));
            }
            for (i, line) in BufReader::new(f).lines().enumerate() {
                if let Some(entry) = parse(day, i + 1, &line?, recipient) {
                    if entries.len() == 500 {
                        entries.pop_front();
                    }
                    entries.push_back(entry);
                }
            }
        }
        Ok(entries.into_iter().collect())
    }
}
fn parse(day: NaiveDate, line: usize, raw: &str, reader: &str) -> Option<Entry> {
    let mut fields = raw.splitn(5, " | ");
    let time = fields.next()?;
    NaiveTime::parse_from_str(time, "%H:%M:%SZ").ok()?;
    let (from, to) = fields.next()?.split_once(" -> ")?;
    if reader != "*" && to != reader && to != "ALL" && from != reader {
        return None;
    }
    let letter = Letter {
        from: from.into(),
        to: recipient(to).into(),
        kind: fields.next()?.into(),
        ticket: fields.next()?.into(),
        text: fields.next()?.into(),
    };
    letter.validate().ok()?;
    Some(Entry {
        id: format!("{day}:{line:012}"),
        time: format!("{day}T{time}"),
        letter,
    })
}

impl Channel {
    /// Read new physical lines with the same cursor files as the shell client.
    pub fn hear(&self, reader: &str, mode: &str, output: &mut dyn Write) -> io::Result<()> {
        use std::io::{Read, Seek, SeekFrom};
        if !agent(reader) || !["", "--peek", "--all"].contains(&mode) {
            return Err(invalid("Use hear ME [--peek|--all]."));
        }
        let lock = self.file(".chat.lock", FileMode::ReadWriteCreate)?;
        lock.lock()?;
        let cursor = self.cursor_dir()?;
        let today = DateTime::<Utc>::from(SystemTime::now()).date_naive();
        for day in [today.pred_opt().unwrap(), today] {
            let file = match self.file(&format!("chat-{day}.md"), FileMode::Read) {
                Ok(f) => f,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e),
            };
            let name = format!("{reader}-{day}");
            let mut value = String::new();
            match cursor.file(&name, FileMode::Read) {
                Ok(f) => {
                    f.take(64).read_to_string(&mut value)?;
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                Err(e) => return Err(e),
            }
            let seen = if value.trim().is_empty() {
                0
            } else {
                value
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| invalid("Invalid mailbox cursor."))?
            };
            let mut count = 0;
            for raw in BufReader::new(file).lines() {
                let line = raw?;
                count += 1;
                if count <= seen {
                    continue;
                }
                if let Some(entry) = parse(
                    day,
                    count,
                    &line,
                    if mode == "--all" { "*" } else { reader },
                ) && (mode == "--all" || entry.letter.to == reader || entry.letter.to == "ALL")
                {
                    writeln!(output, "{line}")?;
                }
            }
            output.flush()?;
            if mode != "--peek" && count != seen {
                let mut f = cursor.file(&name, FileMode::WriteCreate)?;
                f.seek(SeekFrom::Start(0))?;
                f.set_len(0)?;
                writeln!(f, "{count}")?;
                f.sync_all()?;
            }
        }
        Ok(())
    }
}
pub fn cli(project: &Path, args: &[String]) -> io::Result<()> {
    match args {
        [op, from, to, kind, ticket, text] if op == "say" => {
            Channel::project(project, true)?.send(&Letter {
                from: from.clone(),
                to: to.clone(),
                kind: kind.clone(),
                ticket: ticket.clone(),
                text: text.clone(),
            })
        }
        [op, reader, ..] if op == "hear" && args.len() <= 3 => {
            match Channel::project(project, false) {
                Ok(channel) => channel.hear(
                    reader,
                    args.get(2).map(String::as_str).unwrap_or(""),
                    &mut io::stdout().lock(),
                ),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e),
            }
        }
        _ => Err(invalid(
            "Use tiller channel say FROM TO TYPE TICKET TEXT, or tiller channel hear ME [--peek|--all], in the project root.",
        )),
    }
}

#[cfg(test)]
mod human_recipient {
    use super::*;

    fn letter(to: &str) -> Letter {
        Letter {
            from: "MGR".into(),
            to: to.into(),
            kind: "ASK".into(),
            ticket: "-".into(),
            text: "Need a yes".into(),
        }
    }

    // A product must not name one person as its only human address (audit 4a4824d #1): HUMAN is the address, and the
    // old ELROY still reaches the same recipient so existing senders keep working.
    #[test]
    fn human_and_the_old_alias_reach_the_same_recipient() {
        let root =
            std::env::temp_dir().join(format!("tiller-channel-human-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let channel = Channel::project(&root, true).unwrap();
        channel.send(&letter("HUMAN")).unwrap();
        channel.send(&letter("ELROY")).unwrap();
        let day = DateTime::<Utc>::from(SystemTime::now()).date_naive();
        let text =
            std::fs::read_to_string(root.join(".tiller/channel").join(format!("chat-{day}.md")))
                .unwrap();
        let to: Vec<_> = text
            .lines()
            .filter_map(|l| parse(day, 1, l, "*"))
            .map(|e| e.letter.to)
            .collect();
        assert_eq!(to, ["HUMAN", "HUMAN"]);
        assert!(text.lines().all(|l| l.contains("MGR -> HUMAN |")), "{text}");
        drop(channel);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_channel_directories_and_hardlinked_files() {
        use std::os::unix::fs::symlink;
        let root =
            std::env::temp_dir().join(format!("tiller-channel-links-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let outside = root.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::create_dir_all(root.join("tasks/active")).unwrap();
        symlink(&outside, root.join("tasks/active/_SPRINT48-COMMS")).unwrap();
        assert!(Channel::project(&root, true).is_err());
        assert!(!root.join(".tiller").exists());
        std::fs::remove_file(root.join("tasks/active/_SPRINT48-COMMS")).unwrap();
        symlink(&outside, root.join(".tiller")).unwrap();
        assert!(Channel::project(&root, true).is_err());
        assert!(!outside.join("channel").exists());
        std::fs::remove_file(root.join(".tiller")).unwrap();
        let channel = Channel::project(&root, true).unwrap();
        let secret = outside.join("message");
        std::fs::write(&secret, b"unchanged").unwrap();
        std::fs::hard_link(&secret, root.join(".tiller/channel/.chat.lock")).unwrap();
        assert!(channel.send(&letter("HUMAN")).is_err());
        assert_eq!(std::fs::read(&secret).unwrap(), b"unchanged");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn refuses_junctions_and_hardlinked_channel_files() {
        let raw = std::env::temp_dir().join(format!("tiller-channel-links-{}", std::process::id()));
        std::fs::create_dir(&raw).unwrap();
        let outside = raw.join("outside");
        std::fs::create_dir(&outside).unwrap();
        let junction = raw.join(".tiller");
        let status = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .status()
            .unwrap();
        assert!(status.success(), "Could not create the junction fixture");
        let root = raw.canonicalize().unwrap();
        assert!(Channel::project(&root, true).is_err());
        assert!(Channel::project(&junction, true).is_err());
        assert!(!outside.join("channel").exists());
        std::fs::remove_dir(&junction).unwrap();
        let legacy_parent = raw.join("tasks").join("active");
        std::fs::create_dir_all(&legacy_parent).unwrap();
        let legacy = legacy_parent.join("_SPRINT48-COMMS");
        let status = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&legacy)
            .arg(&outside)
            .status()
            .unwrap();
        assert!(
            status.success(),
            "Could not create the legacy junction fixture"
        );
        assert!(Channel::project(&root, true).is_err());
        assert!(!raw.join(".tiller").exists());
        std::fs::remove_dir(&legacy).unwrap();
        let channel = Channel::project(&root, true).unwrap();
        let secret = outside.join("message");
        std::fs::write(&secret, b"unchanged").unwrap();
        std::fs::hard_link(&secret, raw.join(".tiller/channel/.chat.lock")).unwrap();
        assert!(channel.send(&letter("HUMAN")).is_err());
        assert_eq!(std::fs::read(&secret).unwrap(), b"unchanged");
        drop(channel);
        std::fs::remove_dir_all(&raw).unwrap();
    }

    #[test]
    fn a_line_written_to_the_old_alias_reads_back_as_human() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        let entry = parse(
            day,
            1,
            "10:00:00Z | MGR -> ELROY | ASK | - | Need a yes",
            "*",
        )
        .unwrap();
        assert_eq!(entry.letter.to, "HUMAN");
    }
}
