//! Secrets hidden from text that is shown or sent on. Every value here is made up.
use tiller_channel::conceal;

#[test]
fn secrets_are_hidden_and_their_labels_stay() {
    for (text, shown) in [
        ("use sk-fixture-made-up-0123456789, please", "use [hidden], please"),
        ("ghp_SyntheticFixtureOnly12 and xoxb-12-fixture", "[hidden] and [hidden]"),
        ("Authorization: Bearer abcdefghijklmnopqrstuvwx", "Authorization: Bearer [hidden]"),
        ("api_key=\"abcdefghijkl\" in the file", "api_key=\"[hidden]\" in the file"),
        ("my password is hunter2!", "my password is [hidden]"),
        ("https://ada:s3cret-word@example.com/a", "https://ada:[hidden]"),
        ("key 0123456789abcdef0123456789abcdef.Fixture works", "key [hidden] works"),
        ("ATATT3xFixtureMadeUp-_=12AB then", "[hidden] then"),
        ("look:\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nthanks", "look:\n[hidden]\nthanks"),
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
