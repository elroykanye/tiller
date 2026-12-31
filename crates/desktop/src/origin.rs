use super::ORIGIN;
use axum::http::Uri;

pub(crate) fn is_app_url_for(uri: &Uri, windows: bool) -> bool {
    let authority = uri.authority().map(|host| host.as_str());
    if windows {
        (uri.scheme_str() == Some("tiller") && authority == Some("localhost"))
            || (uri.scheme_str() == Some("http") && authority == Some("tiller.localhost"))
    } else {
        uri.scheme_str() == Some("tiller") && authority == Some("app")
    }
}

pub(crate) fn is_app_origin_for(origin: &[u8], windows: bool) -> bool {
    if windows {
        origin == b"http://tiller.localhost" || origin == b"tiller://localhost"
    } else {
        origin == ORIGIN.as_bytes()
    }
}
