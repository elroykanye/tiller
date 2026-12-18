//! Secrets hidden from text that is shown or sent on. Every value here is made up.
use tiller_channel::conceal;

#[test]
fn secrets_are_hidden_and_their_labels_stay() {
    for (text, shown) in [
        (
            "use sk-fixture-made-up-0123456789, please",
            "use [hidden], please",
        ),
        (
            "ghp_SyntheticFixtureOnly12 and xoxb-12-fixture",
            "[hidden] and [hidden]",
        ),
        (
            "Authorization: Bearer abcdefghijklmnopqrstuvwx",
            "Authorization: Bearer [hidden]",
        ),
        (
            "api_key=\"abcdefghijkl\" in the file",
            "api_key=\"[hidden]\" in the file",
        ),
        ("my password is hunter2!", "my password is [hidden]"),
        (
            "https://ada:s3cret-word@example.com/a",
            "https://ada:[hidden]",
        ),
        (
            "key 0123456789abcdef0123456789abcdef.Fixture works",
            "key [hidden] works",
        ),
        ("ATATT3xFixtureMadeUp-_=12AB then", "[hidden] then"),
        (
            "look:\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nthanks",
            "look:\n[hidden]\nthanks",
        ),
        ("cut -----BEGIN PRIVATE KEY-----\nabc", "cut [hidden]"),
    ] {
        assert_eq!(conceal(text).0, shown);
    }
    assert_eq!(conceal("token: fixture-77, ok").1, ["fixture-77"]);
}

#[test]
fn ordinary_text_is_left_alone() {
    for text in [
        "",
        "the token is missing and the password is wrong",
        "fix feature/SD-6848-calendar-time-picker in crates/server/src/chat_titles.rs:120",
        "chat 4b1d6c0e-1111-4222-8333-444455556666 on 2026-12-17",
        "Umsatz für August: 520.445,55 €, siehe https://example.com/report?id=12",
    ] {
        assert_eq!(conceal(text), (text.to_owned(), vec![]));
    }
}

/// Every character as %XX.
fn escaped(text: &str) -> String {
    text.bytes().map(|b| format!("%{b:02x}")).collect()
}

#[test]
fn a_percent_encoded_secret_is_hidden_like_a_plain_one() {
    let key = "sk-fixture-made-up-0123456789";
    let (once, twice) = (escaped(key), escaped(&escaped(key)));
    for (text, shown) in [
        (format!("use {once}, please"), "use [hidden], please"),
        (format!("use {twice}, please"), "use [hidden], please"),
        (
            "use sk%2Dfixture%2Dmade%2Dup%2D0123456789 ü".into(),
            "use [hidden] ü",
        ),
        (
            format!("{} then", escaped("password: hunter2!")),
            "%70%61%73%73%77%6f%72%64%3a%20[hidden] then",
        ),
        (
            "https://example.com/?next=a%26api_key%3Dabcdefghijkl".into(),
            "https://example.com/?next=a%26api_key%3D[hidden]",
        ),
        (
            format!("ü {} é", escaped("0123456789abcdef0123456789abcdef")),
            "ü [hidden] é",
        ),
    ] {
        assert_eq!(conceal(&text).0, shown, "{text}");
    }
    // Both forms are given back, so that text which repeats either one can be recognised.
    assert_eq!(conceal(&once).1, [once.clone(), key.to_owned()]);
    assert!(tiller_channel::private(&once) && tiller_channel::private(&twice));
}

#[test]
fn ordinary_percent_signs_are_left_alone() {
    for text in [
        "100% of 20%25 and 5%, %zz %4",
        "see https://example.com/My%20Page%3Fid%3D12%2Fa for Umsatz%20f%C3%BCr%20August",
    ] {
        assert_eq!(conceal(text), (text.to_owned(), vec![]));
        assert!(!tiller_channel::private(text));
    }
}

#[test]
fn deeply_encoded_secrets_are_found_or_hidden_whole() {
    let key = "sk-fixture-made-up-0123456789";
    let layers = |n: usize| (0..n).fold(key.to_owned(), |text, _| escaped(&text));
    for n in [4, 6] {
        let text = format!("use {} now", layers(n));
        assert_eq!(conceal(&text).0, "use [hidden] now", "{n} layers");
        assert!(conceal(&text).1.contains(&key.to_owned()), "{n} layers");
        assert!(tiller_channel::private(&text), "{n} layers");
    }
    // Past the limit nothing is decoded any more, so whatever could still hold a key is hidden whole.
    let text = format!("use x{}y now", layers(10));
    assert_eq!(conceal(&text).0, "use [hidden] now");
    assert!(tiller_channel::private(&text));
    // Plain words beside it, and text that only looks encoded, stay.
    assert_eq!(conceal("100%25 done").0, "100%25 done");
}
