#!/usr/bin/env python3
"""Jira and Confluence for Tiller lanes and chats, over Atlassian's REST API with an API token.

Why a script and not the Atlassian MCP server: the MCP server echoes whole Confluence pages and long issue
payloads into the conversation, and that text rides along every later turn. This prints only what was asked
for: an id, a link, a status, one line per issue. A page body is printed only with --body.

Tiller runs it as a built-in script connector. The three keys below are injected from the system keyring into
this process only; the script reads them from its environment and from nowhere else:

    ATLASSIAN_SITE       https://your-site.atlassian.net
    ATLASSIAN_EMAIL      the Atlassian account's email
    ATLASSIAN_API_TOKEN  an API token from https://id.atlassian.com/manage-profile/security/api-tokens

Errors name their kind and the HTTP status. No header, token or response body is ever printed.

Commands:
    whoami
    issue KEY [--fields summary,status]
    jql "QUERY" [--fields ...] [--max 20]
    comment KEY (--text "..." | --file comment.txt)        body is Jira wiki markup
    issue-create --project KEY --type Task --summary "..." [--text "..." | --file desc.txt] [--parent KEY]
    transitions KEY
    transition KEY --to "In Progress"
    page-get ID [--body]
    page-create --space ID --parent ID --title "..." (--text "<p>..</p>" | --file body.html)
    page-update ID [--title "..."] (--text ... | --file ...) [--message "..."]
    page-move ID --to PARENT_ID
    sprints --board ID [--state active,future]
    sprint-add --sprint ID --keys KEY-1,KEY-2
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

KEYS = ("ATLASSIAN_SITE", "ATLASSIAN_EMAIL", "ATLASSIAN_API_TOKEN")


class Problem(Exception):
    """A failure to report in one line, never with a credential or a response body."""


def settings() -> tuple[str, str, str]:
    values = {name: os.environ.get(name, "").strip() for name in KEYS}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise Problem(f"Missing key: {', '.join(missing)}. Save it in Tiller under Connectors, then try again.")
    site = values["ATLASSIAN_SITE"].rstrip("/")
    parsed = urllib.parse.urlparse(site)
    if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
        raise Problem("ATLASSIAN_SITE must be an https site address such as https://your-site.atlassian.net.")
    return site, values["ATLASSIAN_EMAIL"], values["ATLASSIAN_API_TOKEN"]


class NoRedirects(urllib.request.HTTPRedirectHandler):
    """urllib would follow a redirect and copy the Authorization header onto it, even to another host or to plain http.
    Atlassian's REST API answers in place, so any redirect is refused before the token can travel."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise Problem(f"Redirected: HTTP {code} pointed elsewhere, and Tiller does not follow it with your token.")


OPENER = urllib.request.build_opener(NoRedirects)


def call(method: str, path: str, body: dict | None = None, params: dict | None = None) -> dict:
    site, email, token = settings()
    url = site + path
    if params:
        url += "?" + urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Authorization", "Basic " + base64.b64encode(f"{email}:{token}".encode()).decode())
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with OPENER.open(request, timeout=60) as response:
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as error:
        raise Problem(f"HTTPError: HTTP {error.code} on {method} {path}") from None
    except urllib.error.URLError as error:
        raise Problem(f"URLError: could not reach the Atlassian site ({type(error.reason).__name__})") from None
    except TimeoutError:
        raise Problem(f"TimeoutError: no answer on {method} {path} within 60 seconds") from None
    if not raw.strip():
        return {}
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        raise Problem(f"JSONDecodeError: the answer to {method} {path} was not JSON") from None


def text_of(a) -> str:
    if getattr(a, "text", None) is not None:
        return a.text
    if getattr(a, "file", None):
        try:
            return Path(a.file).read_text(encoding="utf-8")
        except OSError as error:
            raise Problem(f"{type(error).__name__}: could not read {a.file}") from None
    raise Problem("Give the text with --text or --file.")


def flat(value):
    """Jira field values are nested; print the part a person reads."""
    if isinstance(value, dict):
        for key in ("name", "displayName", "value", "key"):
            if key in value:
                return value[key]
        return json.dumps(value)[:120]
    if isinstance(value, list):
        return ", ".join(str(flat(v)) for v in value[:5])
    return value


ESCAPED = re.compile(r"&lt;(p|div|h[1-6]|ul|ol|li|table|strong|em|a|span|br)\b", re.I)
MARKDOWN = re.compile(r"^(#{1,6} |\|.*\|\s*$)", re.M)
TAG = re.compile(r"<(p|h[1-6]|ul|ol|li|table|div|ac:)", re.I)


def storage(html: str) -> str:
    """Confluence storage format needs raw XHTML tags. Escaped tags or plain markdown would be stored as visible text."""
    if ESCAPED.search(html):
        raise Problem("The page body is entity-escaped (&lt;p&gt;). Confluence needs raw tags such as <p>.")
    if MARKDOWN.search(html) and not TAG.search(html):
        raise Problem("The page body looks like markdown. Confluence needs storage-format XHTML such as <h2> and <p>.")
    return html


def page_url(d: dict) -> str:
    links = d.get("_links") or {}
    base, web = links.get("base", ""), links.get("webui", "")
    return base + web if web else ""


def cmd_whoami(a):
    d = call("GET", "/rest/api/3/myself")
    print(f"{d.get('displayName')}  <{d.get('emailAddress')}>  accountId={d.get('accountId')}")


def cmd_issue(a):
    fields = a.fields or "summary,status,priority,assignee,updated"
    d = call("GET", f"/rest/api/3/issue/{urllib.parse.quote(a.key)}", params={"fields": fields})
    print(d.get("key", a.key))
    values = d.get("fields", {})
    for name in fields.split(","):
        print(f"  {name.strip():12} {flat(values.get(name.strip()))}")


def cmd_jql(a):
    d = call("POST", "/rest/api/3/search/jql", body={
        "jql": a.query, "maxResults": a.max, "fields": (a.fields or "summary,status,priority,assignee").split(","),
    })
    issues = d.get("issues", [])
    print(f"{len(issues)} issue(s)" + ("; more match" if d.get("nextPageToken") else ""))
    for issue in issues:
        f = issue.get("fields", {})
        print(f"  {issue.get('key'):10} {str(flat(f.get('status'))):14} {str(flat(f.get('priority'))):8} {str(f.get('summary', ''))[:78]}")


def cmd_comment(a):
    d = call("POST", f"/rest/api/2/issue/{urllib.parse.quote(a.key)}/comment", body={"body": text_of(a)})
    print(f"comment {d.get('id')} added to {a.key}")


def cmd_issue_create(a):
    fields = {"project": {"key": a.project}, "summary": a.summary, "issuetype": {"name": a.type}}
    if a.text is not None or a.file:
        fields["description"] = text_of(a)
    if a.parent:
        fields["parent"] = {"key": a.parent}
    d = call("POST", "/rest/api/2/issue", body={"fields": fields})
    print(f"created {d.get('key')}")


def cmd_transitions(a):
    d = call("GET", f"/rest/api/3/issue/{urllib.parse.quote(a.key)}/transitions")
    for t in d.get("transitions", []):
        print(f"  {t.get('id'):>4}  {t.get('name')}  -> {flat(t.get('to'))}")


def cmd_transition(a):
    path = f"/rest/api/3/issue/{urllib.parse.quote(a.key)}/transitions"
    d = call("GET", path)
    match = [t for t in d.get("transitions", []) if t.get("name", "").lower() == a.to.lower()]
    if not match:
        names = ", ".join(t.get("name", "") for t in d.get("transitions", []))
        raise Problem(f"No transition named {a.to!r} on {a.key}. Available: {names}")
    call("POST", path, body={"transition": {"id": match[0]["id"]}})
    print(f"{a.key} -> {match[0]['name']}")


def cmd_page_get(a):
    d = call("GET", f"/wiki/api/v2/pages/{urllib.parse.quote(a.id)}", params={"body-format": "storage"} if a.body else None)
    print(f"{d.get('id')}  v{(d.get('version') or {}).get('number')}  {d.get('title')}")
    print(f"  {page_url(d)}")
    print(f"  parent: {d.get('parentId')}  space: {d.get('spaceId')}  status: {d.get('status')}")
    if a.body:
        print((d.get("body") or {}).get("storage", {}).get("value", ""))


def cmd_page_create(a):
    d = call("POST", "/wiki/api/v2/pages", body={
        "spaceId": a.space, "status": "current", "title": a.title, "parentId": a.parent,
        "body": {"representation": "storage", "value": storage(text_of(a))},
    })
    print(f"created {d.get('id')}  {page_url(d)}")


def cmd_page_update(a):
    html = storage(text_of(a))
    current = call("GET", f"/wiki/api/v2/pages/{urllib.parse.quote(a.id)}")
    version = (current.get("version") or {}).get("number", 0) + 1
    d = call("PUT", f"/wiki/api/v2/pages/{urllib.parse.quote(a.id)}", body={
        "id": str(a.id), "status": "current", "title": a.title or current.get("title"),
        "body": {"representation": "storage", "value": html}, "version": {"number": version, "message": a.message or ""},
    })
    print(f"updated {d.get('id')} to v{(d.get('version') or {}).get('number')}  {page_url(d)}")


def cmd_page_move(a):
    call("PUT", f"/wiki/rest/api/content/{urllib.parse.quote(a.id)}/move/append/{urllib.parse.quote(a.to)}")
    print(f"moved {a.id} under {a.to}")


def cmd_sprints(a):
    d = call("GET", f"/rest/agile/1.0/board/{urllib.parse.quote(a.board)}/sprint", params={"state": a.state})
    for s in d.get("values", []):
        print(f"  {s.get('id'):>5}  {s.get('state'):8}  {s.get('name')}  {(s.get('startDate') or '')[:10]} -> {(s.get('endDate') or '')[:10]}")


def cmd_sprint_add(a):
    keys = [k.strip().upper() for k in a.keys.split(",") if k.strip()]
    if not keys:
        raise Problem("Give the issue keys with --keys KEY-1,KEY-2.")
    for i in range(0, len(keys), 50):
        batch = keys[i:i + 50]
        call("POST", f"/rest/agile/1.0/sprint/{urllib.parse.quote(a.sprint)}/issue", body={"issues": batch})
        print(f"moved {len(batch)}: {', '.join(batch)}")


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="atlassian", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    def body(s, required=True):
        g = s.add_mutually_exclusive_group(required=required)
        g.add_argument("--text")
        g.add_argument("--file")

    sub.add_parser("whoami").set_defaults(fn=cmd_whoami)
    s = sub.add_parser("issue"); s.add_argument("key"); s.add_argument("--fields"); s.set_defaults(fn=cmd_issue)
    s = sub.add_parser("jql"); s.add_argument("query"); s.add_argument("--fields"); s.add_argument("--max", type=int, default=20); s.set_defaults(fn=cmd_jql)
    s = sub.add_parser("comment"); s.add_argument("key"); body(s); s.set_defaults(fn=cmd_comment)
    s = sub.add_parser("issue-create"); s.add_argument("--project", required=True); s.add_argument("--type", default="Task")
    s.add_argument("--summary", required=True); s.add_argument("--parent"); body(s, required=False); s.set_defaults(fn=cmd_issue_create)
    s = sub.add_parser("transitions"); s.add_argument("key"); s.set_defaults(fn=cmd_transitions)
    s = sub.add_parser("transition"); s.add_argument("key"); s.add_argument("--to", required=True); s.set_defaults(fn=cmd_transition)
    s = sub.add_parser("page-get"); s.add_argument("id"); s.add_argument("--body", action="store_true"); s.set_defaults(fn=cmd_page_get)
    s = sub.add_parser("page-create"); s.add_argument("--space", required=True); s.add_argument("--parent", required=True)
    s.add_argument("--title", required=True); body(s); s.set_defaults(fn=cmd_page_create)
    s = sub.add_parser("page-update"); s.add_argument("id"); s.add_argument("--title"); s.add_argument("--message"); body(s); s.set_defaults(fn=cmd_page_update)
    s = sub.add_parser("page-move"); s.add_argument("id"); s.add_argument("--to", required=True); s.set_defaults(fn=cmd_page_move)
    s = sub.add_parser("sprints"); s.add_argument("--board", required=True); s.add_argument("--state", default="active,future"); s.set_defaults(fn=cmd_sprints)
    s = sub.add_parser("sprint-add"); s.add_argument("--sprint", required=True); s.add_argument("--keys", required=True); s.set_defaults(fn=cmd_sprint_add)
    return p


def main(argv: list[str]) -> int:
    args = parser().parse_args(argv)
    try:
        args.fn(args)
    except Problem as problem:
        print(problem, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
