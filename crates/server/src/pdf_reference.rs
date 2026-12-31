use super::{ReferenceExcerpt, excerpt_from_text, project};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
};

const MAX_PDF: u64 = 8 * 1024 * 1024;
const MAX_TEXT: u64 = 256 * 1024;
const MAX_PAGES: &str = "50";
const MAX_PREVIEWS: usize = 64;
const MAX_INDEX: u64 = 2 * 1024 * 1024;
type DigestBytes = [u8; 32];

pub(super) fn is_pdf(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
}

type Range = (Option<usize>, Option<usize>);

pub(super) struct Cache {
    extracting: Semaphore,
    previews: Mutex<VecDeque<Preview>>,
    confirmed: Mutex<VecDeque<Preview>>,
    extracted: Mutex<VecDeque<(DigestBytes, String)>>,
    index: PathBuf,
}

#[derive(Clone, Serialize, Deserialize)]
struct Preview {
    root: PathBuf,
    path: String,
    range: Range,
    digest: DigestBytes,
    excerpt: ReferenceExcerpt,
}

impl Cache {
    pub fn open(runtime: &Path) -> Self {
        let index = runtime.join("pdf-previews.json");
        let previews = read_index(&index).unwrap_or_default();
        Self {
            extracting: Semaphore::new(2),
            previews: Mutex::new(VecDeque::new()),
            confirmed: Mutex::new(previews),
            extracted: Mutex::new(VecDeque::new()),
            index,
        }
    }

    fn extracted_text(&self, digest: &DigestBytes) -> Option<String> {
        self.extracted
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .find(|(key, _)| key == digest)
            .map(|(_, text)| text.clone())
    }

    async fn text(&self, bytes: Vec<u8>, digest: DigestBytes) -> Result<String, String> {
        if let Some(text) = self.extracted_text(&digest) {
            return Ok(text);
        }
        let text = extract(bytes).await?;
        let mut extracted = self
            .extracted
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if extracted.len() >= 8 {
            extracted.pop_front();
        }
        extracted.push_back((digest, text.clone()));
        Ok(text)
    }

    pub async fn preview(
        &self,
        root: &Path,
        path: &str,
        range: Range,
    ) -> Result<ReferenceExcerpt, String> {
        let _slot = tokio::time::timeout(Duration::from_secs(3), self.extracting.acquire())
            .await
            .map_err(|_| "PDF extraction is busy. Try the preview again.")?
            .map_err(|_| "PDF extraction is unavailable.")?;
        let root_owned = root.to_owned();
        let path_owned = path.to_owned();
        let (bytes, digest) =
            tokio::task::spawn_blocking(move || read_pdf(&root_owned, &path_owned))
                .await
                .map_err(|_| "Could not open the PDF.")??;
        let text = self.text(bytes, digest).await?;
        // Poppler terminates each page with a form feed. Keep notebook line
        // numbers continuous while retaining the page containing the whole range.
        let mut lines = Vec::new();
        let mut page = None;
        for (index, part) in text.split('\x0c').enumerate() {
            let first = lines.len() + 1;
            lines.extend(part.lines());
            if let (Some(start), Some(end)) = range
                && first <= start
                && end <= lines.len()
            {
                page = Some(index + 1);
            }
        }
        let mut excerpt = excerpt_from_text(lines.join("\n"), range.0, range.1)?;
        excerpt.page = page;
        let binding = serde_json::to_vec(&(path, range, digest, &excerpt.text))
            .map_err(|_| "Could not prepare the PDF excerpt.")?;
        excerpt.version = format!("{:x}", Sha256::digest(binding));
        excerpt.source = Some("pdf".into());
        self.remember(Preview {
            root: root.into(),
            path: path.into(),
            range,
            digest,
            excerpt: excerpt.clone(),
        });
        Ok(excerpt)
    }

    pub fn reviewed(
        &self,
        root: &Path,
        path: &str,
        range: Range,
        version: Option<&str>,
    ) -> Result<ReferenceExcerpt, String> {
        let preview = lookup(&self.confirmed, root, path, range, version)?;
        preview.check_source()?;
        Ok(preview.excerpt)
    }

    fn remember(&self, item: Preview) {
        let mut previews = self
            .previews
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        retain_preview(&mut previews, item);
    }

    pub fn confirm(
        &self,
        root: &Path,
        path: &str,
        range: Range,
        version: &str,
    ) -> Result<(), String> {
        let item = lookup(&self.previews, root, path, range, Some(version))
            .or_else(|_| lookup(&self.confirmed, root, path, range, Some(version)))?;
        item.check_source()?;
        let mut confirmed = self
            .confirmed
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let mut next = confirmed.clone();
        retain_preview(&mut next, item);
        let write = || -> std::io::Result<()> {
            let directory = self
                .index
                .parent()
                .ok_or(std::io::Error::other("Invalid PDF preview storage."))?;
            let mut file = tempfile::NamedTempFile::new_in(directory)?;
            let bytes = serde_json::to_vec(&next)?;
            if bytes.len() as u64 > MAX_INDEX {
                return Err(std::io::Error::other(
                    "PDF preview storage exceeds its limit.",
                ));
            }
            file.write_all(&bytes)?;
            file.flush()?;
            file.as_file().sync_all()?;
            file.persist(&self.index)?;
            super::sync_directory(directory)?;
            Ok(())
        };
        write().map_err(|_| "Could not save the PDF review. Try again.")?;
        *confirmed = next;
        Ok(())
    }
}

impl Preview {
    fn check_source(&self) -> Result<(), String> {
        let (_, digest) = read_pdf(&self.root, &self.path)?;
        if digest != self.digest {
            return Err("The PDF changed. Reopen its preview and attach it again.".into());
        }
        Ok(())
    }
}

fn lookup(
    entries: &Mutex<VecDeque<Preview>>,
    root: &Path,
    path: &str,
    range: Range,
    version: Option<&str>,
) -> Result<Preview, String> {
    entries
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .iter()
        .rev()
        .find(|item| {
            item.root == root
                && item.path == path
                && item.range == range
                && Some(item.excerpt.version.as_str()) == version
        })
        .cloned()
        .ok_or_else(|| "Open the PDF preview and confirm its excerpt before sending.".into())
}

fn retain_preview(entries: &mut VecDeque<Preview>, item: Preview) {
    entries.retain(|entry| {
        entry.root != item.root
            || entry.path != item.path
            || entry.range != item.range
            || entry.excerpt.version != item.excerpt.version
    });
    if entries.len() >= MAX_PREVIEWS {
        entries.pop_front();
    }
    entries.push_back(item);
}

fn read_index(path: &Path) -> Option<VecDeque<Preview>> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_INDEX {
        return None;
    }
    let previews: VecDeque<Preview> =
        serde_json::from_reader(fs::File::open(path).ok()?.take(MAX_INDEX + 1)).ok()?;
    (previews.len() <= MAX_PREVIEWS).then_some(previews)
}

fn read_pdf(root: &Path, path: &str) -> Result<(Vec<u8>, [u8; 32]), String> {
    let bytes = project::read_file(root, path, MAX_PDF, "Choose a PDF under 8 MiB.")?;
    if !bytes.starts_with(b"%PDF-") {
        return Err("This file does not start with a valid PDF header.".into());
    }
    let digest = Sha256::digest(&bytes).into();
    Ok((bytes, digest))
}

async fn extract(bytes: Vec<u8>) -> Result<String, String> {
    if !Path::new("/usr/bin/pdftotext").is_file() {
        return Err("PDF excerpts require the Poppler pdftotext utility.".into());
    }
    let mut child = Command::new("bwrap")
        .env_clear()
        .kill_on_drop(true)
        .args([
            "--unshare-all",
            "--new-session",
            "--die-with-parent",
            "--ro-bind",
            "/usr",
            "/usr",
            "--symlink",
            "usr/lib",
            "/lib",
            "--symlink",
            "usr/lib64",
            "/lib64",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--size",
            "16777216",
            "--tmpfs",
            "/tmp",
            "--setenv",
            "HOME",
            "/tmp",
            "--chdir",
            "/tmp",
            "/usr/bin/prlimit",
            "--as=536870912:536870912",
            "--cpu=5:5",
            "--",
            "/usr/bin/pdftotext",
            "-enc",
            "UTF-8",
            "-f",
            "1",
            "-l",
            MAX_PAGES,
            "-",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Could not start isolated PDF extraction. Check Bubblewrap in Connections.")?;
    let mut input = child.stdin.take().ok_or("Could not open the PDF input.")?;
    let mut output = child
        .stdout
        .take()
        .ok_or("Could not read the PDF text.")?
        .take(MAX_TEXT + 1);
    let run = async {
        let (written, read) =
            tokio::join!(async move { input.write_all(&bytes).await }, async move {
                let mut text = Vec::new();
                output.read_to_end(&mut text).await?;
                Ok::<_, std::io::Error>(text)
            });
        let text = read.map_err(|_| "Could not read the PDF text.")?;
        if text.len() as u64 > MAX_TEXT {
            return Err("The PDF has too much extracted text for a preview.".into());
        }
        let status = child
            .wait()
            .await
            .map_err(|_| "PDF extraction stopped unexpectedly.")?;
        if !status.success() || written.is_err() {
            return Err("The PDF could not be opened in the sandbox. Check Bubblewrap or choose an unlocked PDF.".into());
        }
        let text = String::from_utf8(text).map_err(|_| "Could not read the PDF text.")?;
        if text.trim().is_empty() {
            return Err(
                "No selectable text was found in the first 50 pages. Use a text-exported document."
                    .into(),
            );
        }
        Ok(text)
    };
    tokio::time::timeout(Duration::from_secs(8), run)
        .await
        .map_err(|_| "PDF extraction timed out.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmation_binds_the_pdf_bytes_and_line_selection() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        let file = root.join("spec.pdf");
        fs::write(&file, b"%PDF-1.4\noriginal bytes").unwrap();
        let (_, digest) = read_pdf(root, "spec.pdf").unwrap();
        let cache = Cache::open(root);
        let mut excerpt = excerpt_from_text("Reviewed line".into(), None, None).unwrap();
        excerpt.source = Some("pdf".into());
        let version = excerpt.version.clone();
        cache.remember(Preview {
            root: root.into(),
            path: "spec.pdf".into(),
            range: (None, None),
            digest,
            excerpt,
        });
        assert!(!root.join("pdf-previews.json").exists());
        assert!(
            cache
                .reviewed(root, "spec.pdf", (None, None), Some(&version))
                .is_err()
        );
        cache
            .confirm(root, "spec.pdf", (None, None), &version)
            .unwrap();
        let cache = Cache::open(root);
        assert!(
            cache
                .reviewed(root, "spec.pdf", (None, None), None)
                .is_err()
        );
        assert!(
            cache
                .reviewed(root, "spec.pdf", (Some(1), Some(1)), Some(&version))
                .is_err()
        );
        assert_eq!(
            cache
                .reviewed(root, "spec.pdf", (None, None), Some(&version))
                .unwrap()
                .text,
            "Reviewed line"
        );
        fs::write(&file, b"%PDF-1.4\nchanged bytes!").unwrap();
        assert!(
            cache
                .reviewed(root, "spec.pdf", (None, None), Some(&version))
                .err()
                .unwrap()
                .contains("changed")
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_pdf_symlink_cannot_escape_the_project() {
        let folder = tempfile::tempdir().unwrap();
        let project = folder.path().join("project");
        fs::create_dir(&project).unwrap();
        let outside = folder.path().join("outside.pdf");
        fs::write(&outside, b"%PDF-1.4\nprivate content").unwrap();
        std::os::unix::fs::symlink(&outside, project.join("target.pdf")).unwrap();
        assert!(read_pdf(&project, "target.pdf").is_err());
        assert!(read_pdf(&project, "../outside.pdf").is_err());
    }
}
