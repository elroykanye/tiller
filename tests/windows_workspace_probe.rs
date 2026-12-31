extern crate self as tiller_providers;

#[path = "file_stamp.rs"]
mod file_stamp;
#[path = "workspace_change.rs"]
mod workspace_change;

pub fn filesystem_change_stamp(path: &std::path::Path) -> Option<String> {
    file_stamp::FileStamp::read(path).map(|stamp| format!("{stamp:?}"))
}
