use super::project;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tiller_core::ProjectReference;
use tiller_providers::ImageAttachment;

const MAX_IMAGE: u64 = 1024 * 1024;
const MAX_LIBRARY: u64 = 128 * 1024 * 1024;

#[derive(Clone, Copy)]
enum Format {
    Png,
    Jpeg,
}

impl Format {
    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
        }
    }
    fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
        }
    }
}

fn format(path: &str) -> Option<Format> {
    let ext = Path::new(path).extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("png") {
        Some(Format::Png)
    } else if ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg") {
        Some(Format::Jpeg)
    } else {
        None
    }
}

pub fn supported(path: &str) -> bool {
    format(path).is_some()
}

fn dimensions(format: Format, image: &[u8]) -> Option<(u32, u32)> {
    match format {
        Format::Png => {
            if image.len() < 33 || !image.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR") {
                return None;
            }
            Some((
                u32::from_be_bytes(image[16..20].try_into().ok()?),
                u32::from_be_bytes(image[20..24].try_into().ok()?),
            ))
        }
        Format::Jpeg => {
            if !image.starts_with(&[0xff, 0xd8]) {
                return None;
            }
            let mut tail = &image[2..];
            while tail.first() == Some(&0xff) {
                let marker = tail.iter().position(|byte| *byte != 0xff)?;
                let code = *tail.get(marker)?;
                tail = tail.get(marker + 1..)?;
                let length = u16::from_be_bytes(tail.get(..2)?.try_into().ok()?) as usize;
                if length < 2 {
                    return None;
                }
                let segment = tail.get(..length)?;
                if matches!(code, 0xc0..=0xc3|0xc5..=0xc7|0xc9..=0xcb|0xcd..=0xcf) {
                    let height = u16::from_be_bytes(segment.get(3..5)?.try_into().ok()?);
                    let width = u16::from_be_bytes(segment.get(5..7)?.try_into().ok()?);
                    return Some((width.into(), height.into()));
                }
                tail = &tail[length..];
            }
            None
        }
    }
}

pub(super) fn visual_image_details(path: &str, bytes: &[u8]) -> Option<(&'static str, u32, u32)> {
    let format = format(path)?;
    let (width, height) = dimensions(format, bytes)?;
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
        return None;
    }
    Some((format.mime(), width, height))
}

pub struct ReviewedImage {
    bytes: Vec<u8>,
    format: Format,
    digest: String,
}

impl ReviewedImage {
    pub fn read(root: &Path, path: &str) -> Result<Self, String> {
        let format = format(path).ok_or("Choose a PNG or JPEG image.")?;
        let bytes = project::read_file(root, path, MAX_IMAGE, "Choose a PNG or JPEG under 1 MiB.")?;
        let (width, height) =
            dimensions(format, &bytes).ok_or("The image header does not match its format.")?;
        if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
            return Err("Choose an image up to 4,096 pixels per side.".into());
        }
        let digest = format!("{:x}", Sha256::digest(&bytes));
        Ok(Self {
            bytes,
            format,
            digest,
        })
    }

    pub fn version(&self) -> &str {
        &self.digest
    }
    pub fn url(&self) -> String {
        format!(
            "data:{};base64,{}",
            self.format.mime(),
            STANDARD.encode(&self.bytes)
        )
    }
}

#[derive(Default)]
pub struct Staging {
    created: Vec<PathBuf>,
}

impl Staging {
    pub fn commit(mut self) {
        self.created.clear();
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        for file in &self.created {
            let _ = fs::remove_file(file);
        }
    }
}

pub struct Library {
    root: PathBuf,
}

impl Library {
    pub fn open(runtime: &Path) -> io::Result<Self> {
        let root = runtime.join("reviewed-images");
        fs::create_dir_all(&root)?;
        Ok(Self { root })
    }

    fn path(&self, version: &str, format: Format) -> Result<PathBuf, String> {
        if version.len() != 64 || !version.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("Invalid reviewed image version.".into());
        }
        Ok(self.root.join(format!("{version}.{}", format.extension())))
    }

    pub fn save(&self, images: &[ReviewedImage]) -> Result<Staging, String> {
        let mut staged = Staging::default();
        if images.is_empty() {
            return Ok(staged);
        }
        let mut used = 0u64;
        for file in fs::read_dir(&self.root).map_err(|_| "Could not open the image library.")? {
            let file = file.map_err(|_| "Could not read the image library.")?;
            if let Ok(metadata) = fs::symlink_metadata(file.path())
                && metadata.is_file()
            {
                used = used.saturating_add(metadata.len());
            }
        }
        for image in images {
            let path = self.path(image.version(), image.format)?;
            if path.exists() {
                continue;
            }
            used = used.saturating_add(image.bytes.len() as u64);
            if used > MAX_LIBRARY {
                return Err("The private image library has reached its 128 MiB limit.".into());
            }
            let mut file = tempfile::NamedTempFile::new_in(&self.root)
                .map_err(|_| "Could not retain the reviewed image.")?;
            file.write_all(&image.bytes)
                .and_then(|_| file.as_file().sync_all())
                .map_err(|_| "Could not retain the reviewed image.")?;
            file.persist_noclobber(&path)
                .map_err(|_| "Could not retain the reviewed image.")?;
            staged.created.push(path);
            fs::File::open(&self.root)
                .and_then(|dir| dir.sync_all())
                .map_err(|_| "Could not retain the reviewed image.")?;
        }
        Ok(staged)
    }

    pub fn snapshot(
        &self,
        image: &tiller_core::ReviewedReference,
    ) -> Result<(PathBuf, ReviewedImage), String> {
        let format = format(&image.path).ok_or("Unsupported reviewed image.")?;
        let path = self.path(&image.version, format)?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid reviewed image path.")?;
        let snapshot = ReviewedImage::read(&self.root, name)?;
        if snapshot.version() != image.version {
            return Err("The saved image snapshot no longer matches its approved version.".into());
        }
        Ok((path, snapshot))
    }

    pub fn attachments(
        &self,
        references: &[ProjectReference],
    ) -> Result<Vec<ImageAttachment>, String> {
        references
            .iter()
            .filter_map(ProjectReference::reviewed_image)
            .map(|image| {
                let (path, snapshot) = self.snapshot(image)?;
                Ok(ImageAttachment {
                    path,
                    mime_type: snapshot.format.mime().into(),
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiller_core::ReviewedReference;

    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

    #[test]
    fn staged_snapshots_roll_back_and_committed_snapshots_keep_approved_bytes() {
        let folder = tempfile::tempdir().unwrap();
        let raw = STANDARD.decode(PNG).unwrap();
        let source = folder.path().join("icon.png");
        fs::write(&source, &raw).unwrap();
        let library = Library::open(folder.path()).unwrap();
        let image = ReviewedImage::read(folder.path(), "icon.png").unwrap();
        let reference = ReviewedReference {
            path: "icon.png".into(),
            start_line: None,
            end_line: None,
            version: image.version().into(),
            image: true,
        };
        let staged = library.save(std::slice::from_ref(&image)).unwrap();
        assert_eq!(library.snapshot(&reference).unwrap().1.bytes, raw);
        drop(staged);
        assert!(library.snapshot(&reference).is_err());
        library.save(&[image]).unwrap().commit();
        let mut changed = raw.clone();
        changed.push(0);
        fs::write(source, changed).unwrap();
        assert_ne!(
            ReviewedImage::read(folder.path(), "icon.png")
                .unwrap()
                .version(),
            reference.version
        );
        let (saved, snapshot) = library.snapshot(&reference).unwrap();
        assert_eq!(snapshot.bytes, raw);
        let mut changed_snapshot = raw;
        changed_snapshot.push(0);
        fs::write(saved, changed_snapshot).unwrap();
        assert!(library.snapshot(&reference).is_err());
    }

    #[test]
    fn recognizes_a_real_jpeg() {
        let folder = tempfile::tempdir().unwrap();
        let raw = STANDARD.decode("/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAFF/f//Z").unwrap();
        fs::write(folder.path().join("reference.JPEG"), &raw).unwrap();
        let image = ReviewedImage::read(folder.path(), "reference.JPEG").unwrap();
        assert!(image.url().starts_with("data:image/jpeg;base64,"));
        assert_eq!(dimensions(Format::Jpeg, &raw), Some((16, 16)));
    }

    #[test]
    fn rejects_wrong_signatures_and_unbounded_dimensions() {
        let folder = tempfile::tempdir().unwrap();
        let invalid = folder.path().join("wrong.jpg");
        let mut png = STANDARD.decode(PNG).unwrap();
        fs::write(invalid, &png).unwrap();
        assert!(ReviewedImage::read(folder.path(), "wrong.jpg").is_err());
        png[16..20].copy_from_slice(&8192u32.to_be_bytes());
        fs::write(folder.path().join("wide.png"), png).unwrap();
        assert!(ReviewedImage::read(folder.path(), "wide.png").is_err());
    }
}
