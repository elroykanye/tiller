//! Project-owned practice decks and research claims, with versioned source excerpts.
use super::*;
use std::io::Write;

#[derive(Serialize, Deserialize, Default)]
struct Notebook {
    #[serde(default)]
    searches: Vec<String>,
    deck: Option<Value>,
    attempt: String,
    grades: Vec<Value>,
    #[serde(default)]
    practice_history: Vec<Value>,
    #[serde(default)]
    review_cards: std::collections::BTreeMap<String, Value>,
    claims: Vec<Claim>,
}
#[derive(Serialize, Deserialize)]
struct Claim {
    #[serde(default)]
    assessment: String,
    id: Uuid,
    revision: String,
    title: String,
    draft: String,
    sources: Vec<Value>,
    citations: Vec<Value>,
}
impl Claim {
    fn status(&self) -> &str {
        if self.assessment.is_empty() {
            "unverified"
        } else {
            &self.assessment
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Action {
    List,
    SaveSearch {
        query: String,
        remove: bool,
    },
    Assess {
        id: Uuid,
        revision: String,
        assessment: String,
    },
    Annotate {
        id: Uuid,
        revision: String,
        document: String,
        version: String,
        span: String,
        note: String,
        tags: Vec<String>,
    },
    ImportLibrary {
        id: Uuid,
        revision: String,
        records: Vec<Value>,
    },
    Search {
        query: String,
    },
    Import {
        id: Uuid,
        revision: String,
        search: Uuid,
        dois: Vec<String>,
    },
    Practice {
        #[serde(default)]
        quiz: bool,
        path: String,
        first: usize,
        last: usize,
    },
    Grade {
        attempt: String,
        card: String,
        assessment: String,
        answer: String,
    },
    ReviewDue {
        attempt: String,
    },
    Restart {
        attempt: String,
    },
    Claim {
        title: String,
    },
    Source {
        id: Uuid,
        revision: String,
        path: String,
        first: usize,
        last: usize,
    },
    Cite {
        id: Uuid,
        revision: String,
        source: Value,
    },
    Draft {
        id: Uuid,
        revision: String,
        text: String,
    },
}
fn revision() -> String {
    Uuid::new_v4().to_string()
}
fn citation_location(source: &Value) -> String {
    let span = source
        .pointer("/locator/span")
        .and_then(Value::as_str)
        .unwrap_or("");
    match source.pointer("/locator/page").and_then(Value::as_u64) {
        Some(page) => format!("p. {page} · {span}"),
        None => span.to_owned(),
    }
}
async fn passage(
    app: &App,
    root: &FsPath,
    path: &str,
    first: usize,
    last: usize,
) -> Result<Value, String> {
    if first == 0 || last < first || last - first > 49 {
        return Err("Select 1–50 lines of source material.".into());
    }
    let range = (Some(first), Some(last));
    let excerpt = if pdf_reference::is_pdf(path) {
        app.pdf_references.preview(root, path, range).await?
    } else {
        let text = project::preview(root, path)?;
        excerpt_from_text(text, range.0, range.1)?
    };
    if excerpt.text.trim().is_empty() || tiller_channel::private(&excerpt.text) {
        return Err("Choose a nonempty passage without credentials.".into());
    }
    let mut locator = json!({"span":format!("Lines {first}–{last}")});
    if let Some(page) = excerpt.page {
        locator["page"] = json!(page);
    }
    Ok(
        json!({"documentId":path,"file":path,"title":path,"version":excerpt.version,"locator":locator,"followUp":format!("Lines {first}–{last}"),"observed":evidence_now(),"excerpt":excerpt.text}),
    )
}
fn claim<'a>(book: &'a mut Notebook, id: Uuid, expected: &str) -> Result<&'a mut Claim, String> {
    let c = book
        .claims
        .iter_mut()
        .find(|c| c.id == id)
        .ok_or("Unknown claim.")?;
    if c.revision != expected {
        return Err("Another session updated this claim. Refresh before saving.".into());
    }
    Ok(c)
}
pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _root = super::pi_runtime::project_root(&app, &project_id).await?;
    let problem = |e: String| error(StatusCode::CONFLICT, e);
    let source = match &action {
        Action::Practice {
            path, first, last, ..
        }
        | Action::Source {
            path, first, last, ..
        } => {
            let root = active_working_folder(&app, &project_id, path).await?;
            Some(
                passage(&app, &root, path, *first, *last)
                    .await
                    .map_err(problem)?,
            )
        }
        _ => None,
    };
    let folder = app.runtime.join("notebooks");
    let path = folder.join(format!("{:x}.json", Sha256::digest(project_id.as_bytes())));
    if let Action::Search { query } = &action {
        if query.trim().is_empty() || query.len() > 320 || tiller_channel::private(query) {
            return Err(problem(
                "Enter a bibliographic search without credentials.".into(),
            ));
        }
        let results = app
            .integrations
            .search_papers(query.trim())
            .await
            .map_err(problem)?;
        let search = Uuid::new_v4();
        let result = json!({"search":search,"read_at":evidence_now(),"results":results});
        let cache_path = path.with_extension("search.json");
        let snapshot = result.clone();
        tokio::task::spawn_blocking(move || -> io::Result<()> {
            fs::create_dir_all(&folder)?;
            let lock = fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(path.with_extension("lock"))?;
            lock.lock()?;
            let mut snapshots = match fs::read(&cache_path) {
                Ok(bytes) => match serde_json::from_slice(&bytes)? {
                    Value::Array(rows) => rows,
                    previous => vec![previous],
                },
                Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
                Err(e) => return Err(e),
            };
            snapshots.push(snapshot);
            snapshots.drain(..snapshots.len().saturating_sub(32));
            super::continuity::atomic(&cache_path, &serde_json::to_vec(&snapshots)?)
        })
        .await
        .map_err(|e| problem(e.to_string()))?
        .map_err(|e| problem(e.to_string()))?;
        return Ok(Json(result));
    }
    let result=tokio::task::spawn_blocking(move||->Result<Value,String>{
        let io=|e:io::Error|e.to_string();
        fs::create_dir_all(&folder).map_err(io)?;
        let lock=fs::OpenOptions::new().write(true).create(true).truncate(false).open(path.with_extension("lock")).map_err(io)?;
        lock.lock().map_err(io)?;
        let mut book:Notebook=match fs::read(&path){Ok(b)=>serde_json::from_slice(&b).map_err(|e|e.to_string())?,Err(e) if e.kind()==io::ErrorKind::NotFound=>Notebook::default(),Err(e)=>return Err(e.to_string())};
        match action{
            Action::List=>return Ok(json!(book)),
            Action::SaveSearch{query,remove}=>{
                if query.trim().is_empty()||query.len()>320||tiller_channel::private(&query){return Err("Enter a valid search.".into())}
                book.searches.retain(|q|q!=query.trim());
                if !remove {if book.searches.len()>=100{return Err("Remove a saved search before adding another.".into())}book.searches.push(query.trim().into());}
            }
            Action::Assess{id,revision:expected,assessment}=>{
                if !["supported","contested","unverified"].contains(&assessment.as_str()){return Err("Choose a claim assessment.".into())}
                let c=claim(&mut book,id,&expected)?;if assessment!="unverified" && c.citations.is_empty(){return Err("Link evidence before assessing the claim.".into())}
                c.assessment=assessment;c.revision=revision();
            }
            Action::Annotate{id,revision:expected,document,version,span,note,tags}=>{
                if note.len()>4000||tiller_channel::private(&note)||tags.len()>16||tags.iter().any(|t|t.len()>60||t.chars().any(char::is_control)||tiller_channel::private(t)){return Err("Enter a short note and up to 16 tags.".into())}
                let c=claim(&mut book,id,&expected)?;let matches=|s:&Value|s["documentId"]==document && s["version"]==version && s["locator"]["span"]==span;
                if !c.sources.iter().any(matches){return Err("Open a current evidence source.".into())}
                for s in c.sources.iter_mut().chain(c.citations.iter_mut()).filter(|s|matches(s)){
                    s["annotation"]=json!(note);s["tags"]=json!(tags);
                }
                c.revision=revision();
            }
            Action::ImportLibrary{id,revision:expected,records}=>{
                if records.is_empty()||records.len()>100{return Err("Import 1–100 references at a time.".into())}
                let c=claim(&mut book,id,&expected)?;
                for record in records {
                    let title=record["title"].as_str().filter(|v|!v.trim().is_empty()&&v.len()<=1200).ok_or("Each reference needs a title under 1,201 bytes.")?;
                    let author=record["author"].as_str().unwrap_or("");let year=record["year"].as_str().unwrap_or("");
                    let doi=record["doi"].as_str().unwrap_or("");
                    if author.len()>1600||year.len()>16||doi.len()>256||tiller_channel::private(&record.to_string())||doi.chars().any(char::is_control){return Err("Invalid reference metadata.".into())}
                    let excerpt=format!("{title} · {author} · {year}");let version=format!("{:x}",Sha256::digest(excerpt.as_bytes()));
                    let key=if doi.is_empty(){format!("library:{version}")}else{format!("doi:{doi}")};
                    let src=json!({"documentId":key,"file":if doi.is_empty(){String::from("Imported library")}else{format!("https://doi.org/{doi}")},"title":title,"version":version,"author":author,"year":year,"locator":{"span":"Imported bibliographic record"},"followUp":"Imported reference","excerpt":excerpt,"observed":evidence_now()});
                    c.sources.retain(|s|s["documentId"]!=key);c.sources.push(src);
                }
                c.revision=revision();
            }
            Action::Search{..}=>unreachable!(),
            Action::Import{id,revision:expected,search,dois}=>{
                let c=claim(&mut book,id,&expected)?;
                if dois.is_empty()||dois.len()>12{return Err("Select 1–12 search results.".into())}
                let stored:Value=serde_json::from_slice(&fs::read(path.with_extension("search.json")).map_err(io)?).map_err(|e|e.to_string())?;
                let batch=stored.as_array().and_then(|rows|rows.iter().find(|r|r["search"]==search.to_string())).unwrap_or(&stored);
                if batch["search"]!=search.to_string(){return Err("This search expired. Search again before importing.".into())}
                for doi in dois{
                    let work=batch["results"].as_array().and_then(|rows|rows.iter().find(|w|w["doi"]==doi)).ok_or("Unknown search result.")?;
                    let excerpt=format!("{} · {} · {} · {}",work["title"].as_str().unwrap_or(""),work["authors"].as_str().unwrap_or(""),work["year"],work["publisher"].as_str().unwrap_or(""));
                    let version=format!("{:x}",Sha256::digest(excerpt.as_bytes()));
                    let src=json!({"documentId":format!("doi:{doi}"),"file":format!("https://doi.org/{doi}"),"version":version,"title":work["title"],"author":work["authors"],"year":work["year"],"followUp":"Crossref record","locator":{"span":"Bibliographic metadata"},"excerpt":excerpt,"observed":batch["read_at"]});
                    c.sources.retain(|s|s["documentId"]!=src["documentId"]);c.sources.push(src);
                }
                c.revision=revision();
            }
            Action::Practice{path,quiz,..}=>{
                let src=source.unwrap();
                let mut cards=Vec::new();
                for sentence in src["excerpt"].as_str().unwrap_or("").split_inclusive(['.','!','?','\n']).map(str::trim).filter(|s|s.split_whitespace().count()>=4).take(16){
                    let key=sentence.split_whitespace().map(|w|w.trim_matches(|c:char|!c.is_alphanumeric())).filter(|w|w.chars().count()>=3).max_by_key(|w|w.len());
                    if let Some(key)=key{cards.push(json!({"id":revision(),"question":sentence.replacen(key,"____",1),"prompt":"Recall the missing term from your notes.","expected":if quiz{Some(key)}else{None},"hint":format!("Starts with {}.",key.chars().next().unwrap()),"explanation":sentence,"source":src}));}
                }
                if cards.is_empty(){return Err("Choose a passage with at least one full sentence.".into())}
                book.deck=Some(json!({"id":revision(),"revision":revision(),"title":path,"cards":cards}));book.attempt=revision();book.grades.clear();
            }
            Action::Grade{attempt,card,assessment,answer}=>{
                if book.attempt!=attempt||!book.deck.as_ref().and_then(|d|d["cards"].as_array()).is_some_and(|cs|cs.iter().any(|c|c["id"]==card)){return Err("This practice attempt changed.".into())}
                if !["got-it","review"].contains(&assessment.as_str())||answer.trim().is_empty()||answer.len()>8000||tiller_channel::private(&answer){return Err("Enter a valid assessment and answer.".into())}
                let graded_card=book.deck.as_ref().and_then(|d|d["cards"].as_array()).and_then(|cs|cs.iter().find(|c|c["id"]==card)).cloned().ok_or("Practice card is unavailable.")?;
                let assessment=match graded_card["expected"].as_str(){
                    Some(key) if key.to_lowercase()==answer.trim().to_lowercase()=>"got-it".to_owned(),
                    Some(_)=>"review".to_owned(),
                    None=>assessment,
                };
                if !book.grades.iter().any(|g|g["cardId"]==card){let days=if assessment=="review"{1}else{7};let due=chrono::DateTime::from_timestamp_millis(evidence_now() as i64).ok_or("Invalid review date.")?.date_naive()+chrono::Duration::days(days);
                    let question = graded_card["question"].clone();
                    book.review_cards.insert(card.clone(), json!({"due":due.to_string(),"card":graded_card}));
                    book.practice_history.push(json!({"time":evidence_now(),"question":question,"explanation":graded_card["explanation"],"source":{"documentId":graded_card["source"]["documentId"],"file":graded_card["source"]["file"],"version":graded_card["source"]["version"],"locator":graded_card["source"]["locator"]},"cardId":card,"assessment":assessment,"answer":answer,"reviewDate":due.to_string()}));
                    book.grades.push(json!({"attemptId":attempt,"cardId":card,"assessment":assessment,"answer":answer,"reviewDate":due.to_string()}));}
            }
            Action::ReviewDue{attempt}=>{
                if book.attempt != attempt { return Err("The study deck changed. Reopen your planner.".into()) }
                let today = chrono::DateTime::from_timestamp_millis(evidence_now() as i64).ok_or("Invalid date.")?.date_naive().to_string();
                let mut due: Vec<_> = book.review_cards.values().filter(|r| r["due"].as_str().is_some_and(|date| date<=today.as_str())).collect();
                due.sort_by_key(|r|(r["due"].as_str(), r["card"]["id"].as_str()));
                let cards:Vec<_>=due.into_iter().take(30).map(|r|r["card"].clone()).collect();
                if cards.is_empty(){return Err("No cards are due today.".into());}
                book.deck=Some(json!({"id":revision(),"revision":revision(),"title":"Due for review","cards":cards}));
                book.attempt=revision();
                book.grades.clear();
            }
            Action::Restart{attempt}=>{if book.attempt!=attempt||book.deck.is_none(){return Err("Practice attempt changed.".into())}book.attempt=revision();book.grades.clear();}
            Action::Claim{title}=>{if title.trim().is_empty()||title.len()>400||tiller_channel::private(&title){return Err("Enter a short claim.".into())}book.claims.push(Claim{assessment:"unverified".into(),id:Uuid::new_v4(),revision:revision(),title,draft:String::new(),sources:vec![],citations:vec![]});}
            Action::Source{id,revision:expected,..}=>{let c=claim(&mut book,id,&expected)?;let src=source.unwrap();
                c.sources.retain(|s|s["documentId"]!=src["documentId"]||s["locator"]!=src["locator"]);c.sources.push(src);c.revision=revision();}
            Action::Draft{id,revision:expected,text}=>{if text.len()>32000||tiller_channel::private(&text){return Err("Draft exceeds the limit or contains credentials.".into())}let c=claim(&mut book,id,&expected)?;c.draft=text;c.revision=revision();}
            Action::Cite{id,revision:expected,source}=>{let c=book.claims.iter_mut().find(|c|c.id==id).ok_or("Unknown claim.")?;
                let same=|s:&Value| ["documentId","version","locator"].iter().all(|k|s[*k]==source[*k]);
                if !c.citations.iter().any(same){
                    if c.revision!=expected{return Err("Refresh the claim before linking evidence.".into())}
                    let actual=c.sources.iter().find(|s|same(s)).ok_or("Open the current source version.")?;
                    c.citations.push(actual.clone());c.revision=revision();}
            }
        }
        let mut tmp=tempfile::NamedTempFile::new_in(&folder).map_err(io)?;
        serde_json::to_writer(&mut tmp,&book).map_err(|e|e.to_string())?;tmp.flush().map_err(io)?;tmp.as_file().sync_all().map_err(io)?;tmp.persist(path).map_err(|e|e.to_string())?;
        Ok(json!(book))
    }).await.map_err(|_|problem("Notebook operation interrupted.".into()))?;
    result.map(Json).map_err(problem)
}

#[derive(Deserialize, Default)]
pub(super) struct Export {
    format: Option<String>,
}
pub(super) async fn report(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(export): Query<Export>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    super::pi_runtime::project_root(&app, &id).await?;
    let file = app
        .runtime
        .join("notebooks")
        .join(format!("{:x}.json", Sha256::digest(id.as_bytes())));
    let data: Notebook = serde_json::from_slice(
        &fs::read(file).map_err(|_| error(StatusCode::NOT_FOUND, "Create a notebook first."))?,
    )
    .map_err(|_| error(StatusCode::CONFLICT, "Cannot open the notebook."))?;
    if let Some(format) = export.format.as_deref().filter(|f| *f != "md") {
        return export_notebook(&data, format)
            .await
            .map_err(|e| error(StatusCode::BAD_REQUEST, e));
    }
    let mut report = String::from("# Research notebook\n");
    for claim in data.claims {
        report.push_str(&format!(
            "\n## {}\n\nAssessment: {}\n\n{}\n",
            claim.title,
            claim.status(),
            claim.draft
        ));
        for source in claim.citations {
            let field = |k: &str| source[k].as_str().unwrap_or("");
            report.push_str(&format!(
                "\n- {} · {} · {} · version {} · observed Unix ms {}",
                field("title"),
                field("file"),
                citation_location(&source),
                field("version"),
                source["observed"]
            ));
        }
        report.push('\n');
    }
    Ok((
        [(header::CONTENT_TYPE, "text/markdown; charset=utf-8")],
        report,
    )
        .into_response())
}

fn latex(value: &str) -> String {
    value
        .chars()
        .map(|c| match c {
            '&' | '%' | '$' | '#' | '_' | '{' | '}' => format!("\\{c}"),
            '~' => "\\textasciitilde{}".into(),
            '^' => "\\textasciicircum{}".into(),
            '\\' => "\\textbackslash{}".into(),
            _ => c.to_string(),
        })
        .collect()
}
fn html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn export_notebook(book: &Notebook, format: &str) -> Result<Response, String> {
    let (mut tex, mut html_doc) = (
        String::from(
            "\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\begin{document}\n\\title{Research notebook}\\maketitle\n",
        ),
        String::from(
            "<html><head><meta charset=\"UTF-8\"><title>Research notebook</title></head><body><h1>Research notebook</h1>",
        ),
    );
    let mut library = BTreeMap::new();
    for claim in &book.claims {
        tex.push_str(&format!(
            "\\section{{{}}}\nAssessment: {}\n\\par {}\n",
            latex(&claim.title),
            latex(claim.status()),
            latex(&claim.draft)
        ));
        html_doc.push_str(&format!(
            "<h2>{}</h2><p>Assessment: {}</p><p>{}</p>",
            html(&claim.title),
            html(claim.status()),
            html(&claim.draft).replace('\n', "<br>")
        ));
        for src in &claim.citations {
            let cite = format!(
                "{} · {} · {} · version {} · observed Unix ms {}",
                src["title"].as_str().unwrap_or(""),
                src["file"].as_str().unwrap_or(""),
                citation_location(src),
                src["version"].as_str().unwrap_or(""),
                src["observed"]
            );
            tex.push_str(&format!("\\par\\small {}\\normalsize\n", latex(&cite)));
            html_doc.push_str(&format!("<p><small>{}</small></p>", html(&cite)));
        }
        for source in claim.citations.iter().chain(&claim.sources) {
            if let Some(id) = source["documentId"].as_str() {
                library.insert(id, source);
            }
        }
    }
    tex.push_str("\\end{document}\n");
    html_doc.push_str("</body></html>");
    let mut bibliography = String::new();
    let (mime, bytes) = match format {
        "csl" => {
            let records=library.iter().map(|(id,src)|{
                let mut item=json!({"type":"article","id":id,"title":src["title"],"author":[{"literal":src["author"].as_str().unwrap_or("")}]});
                if let Some(doi)=id.strip_prefix("doi:"){item["DOI"]=json!(doi);}
                if let Some(year)=src["year"].as_u64().or_else(||src["year"].as_str().and_then(|s|s.parse().ok())){item["issued"]=json!({"date-parts":[[year]]});}
                item
            }).collect::<Vec<_>>();
            (
                "application/json",
                serde_json::to_vec_pretty(&records).map_err(|e| e.to_string())?,
            )
        }
        "tex" => ("application/x-tex", tex.into_bytes()),
        "ris" | "bib" => {
            for (id, src) in library {
                let line = |field: &str| {
                    src[field]
                        .as_str()
                        .unwrap_or("")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                };
                let title = line("title");
                let url = line("file");
                let doi = id.strip_prefix("doi:");
                if format == "ris" {
                    bibliography.push_str(&format!(
                        "TY  - {}\nTI  - {title}\n",
                        if doi.is_some() { "JOUR" } else { "GEN" }
                    ));
                    if let Some(d) = doi {
                        bibliography.push_str(&format!("DO  - {d}\n"));
                    }
                    bibliography.push_str(&format!("UR  - {url}\nER  - \n\n"));
                } else {
                    let hash = format!("{:x}", Sha256::digest(id));
                    bibliography.push_str(&format!(
                        "@misc{{tiller{},\n  title = {{{}}},\n  howpublished = {{{}}}",
                        &hash[..16],
                        latex(&title),
                        latex(&url)
                    ));
                    if let Some(d) = doi {
                        bibliography.push_str(&format!(",\n  doi = {{{}}}", latex(d)));
                    }
                    bibliography.push_str("\n}\n\n");
                }
            }
            ("text/plain; charset=utf-8", bibliography.into_bytes())
        }
        "docx" | "pdf" => {
            let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
            let input = dir.path().join("notebook.html");
            fs::write(&input, html_doc).map_err(|e| e.to_string())?;
            let mut command = tokio::process::Command::new("/usr/bin/libreoffice");
            command
                .kill_on_drop(true)
                .env_clear()
                .env("HOME", dir.path())
                .env("PATH", "/usr/bin:/bin")
                .env("LANG", "C.UTF-8")
                .arg(format!(
                    "-env:UserInstallation=file://{}/profile",
                    dir.path().display()
                ))
                .args([
                    "--headless",
                    "--nologo",
                    "--norestore",
                    "--infilter=HTML (StarWriter)",
                    "--convert-to",
                    if format == "pdf" {
                        "pdf:writer_pdf_Export"
                    } else {
                        "docx:Office Open XML Text"
                    },
                    "--outdir",
                ])
                .arg(dir.path())
                .arg(&input);
            let status = tokio::time::timeout(std::time::Duration::from_secs(60), command.output())
                .await
                .map_err(|_| "Report conversion timed out.")?
                .map_err(|_| "LibreOffice Writer is required for Word and PDF export.")?;
            if !status.status.success() {
                return Err("LibreOffice Writer could not convert this report.".into());
            }
            let bytes = fs::read(dir.path().join(format!("notebook.{format}")))
                .map_err(|_| "LibreOffice Writer did not produce the selected format.")?;
            (
                if format == "pdf" {
                    "application/pdf"
                } else {
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                },
                bytes,
            )
        }
        _ => return Err("Unknown export format.".into()),
    };
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

#[derive(Deserialize)]
pub(super) struct Snippet {
    code: String,
}
pub(super) async fn scratch(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Snippet>,
) -> ResultJson {
    origin(&app, &headers)?;
    super::pi_runtime::project_root(&app, &id).await?;
    super::operations::gate(&app)?;
    if input.code.is_empty()
        || input.code.len() > 8000
        || tiller_channel::private(&input.code)
        || input.code.contains('\0')
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a Python snippet of up to 8,000 bytes without credentials.",
        ));
    }
    let sandbox = tempfile::tempdir().map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    let mut command = project::project_sandbox(sandbox.path(), None)
        .map_err(|problem| error(StatusCode::NOT_IMPLEMENTED, problem.to_string()))?;
    command.args(["/usr/bin/sh","-c",r#"ulimit -t 3 && ulimit -v 262144 && ulimit -f 128 && ulimit -n 64 || exit 125; /usr/bin/python3 -I -B -c "$1" >/tmp/result 2>&1; status=$?; head -c 16384 /tmp/result; exit "$status""#,"scratch",&input.code]);
    let output = tokio::time::timeout(std::time::Duration::from_secs(6), command.output())
        .await
        .map_err(|_| error(StatusCode::REQUEST_TIMEOUT, "Snippet exceeded six seconds."))?
        .map_err(|_| {
            error(
                StatusCode::CONFLICT,
                "Could not start the Python scratchpad.",
            )
        })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let text = if tiller_channel::private(&stdout) {
        "[redacted]".into()
    } else {
        stdout.into_owned()
    };
    Ok(Json(
        json!({"output":text,"code":output.status.code(),"truncated":output.stdout.len()==16384}),
    ))
}
