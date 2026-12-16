"""Tests for atlassian.py against a local stub HTTP server. Fake values only; no call leaves this machine.

Run: python3 -I -m unittest discover -s crates/connectors/assets -p 'test_*.py'
"""

import base64
import json
import os
import ssl
import subprocess
import tempfile
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCRIPT = Path(__file__).with_name("atlassian.py")
FAKE_TOKEN = "fake-token-not-real-0000"
FAKE_EMAIL = "lane@example.test"
LEAK = "BODY-MUST-NOT-PRINT"


class Stub(BaseHTTPRequestHandler):
    seen: list = []

    def log_message(self, *args):
        pass

    def answer(self, status, payload):
        raw = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def route(self, method):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length)) if length else None
        Stub.seen.append((method, self.path, self.headers.get("Authorization"), body))
        path = self.path.split("?")[0]
        if path == "/rest/api/3/issue/ABC-1":
            return self.answer(200, {"key": "ABC-1", "fields": {"summary": "Fix the thing", "status": {"name": "To Do"}}})
        if path == "/rest/api/3/issue/ABC-1/transitions" and method == "GET":
            return self.answer(200, {"transitions": [{"id": "31", "name": "In Progress", "to": {"name": "In Progress"}}]})
        if path == "/rest/api/3/issue/ABC-1/transitions" and method == "POST":
            return self.answer(204, {})
        if path == "/wiki/api/v2/pages/42" and method == "GET":
            return self.answer(200, {"id": "42", "title": "Notes", "version": {"number": 3}, "parentId": "7", "spaceId": "9",
                                     "status": "current", "_links": {"base": "https://site.example.test/wiki", "webui": "/x/42"},
                                     "body": {"storage": {"value": "<p>" + LEAK + "</p>"}}})
        if path == "/rest/api/3/issue/redirect-away":
            return self.go(Stub.away + "/rest/api/3/myself")
        if path == "/rest/api/3/issue/redirect-same":
            return self.go("/rest/api/3/issue/ABC-1")
        if path in ("/rest/api/3/issue/redirect-post/comment", "/rest/api/2/issue/redirect-post/comment") or (path == "/wiki/api/v2/pages/42" and method == "PUT"):
            return self.go(Stub.away + "/taken")
        if path == "/rest/api/3/issue/redirect-down":
            return self.go(Stub.down + "/rest/api/3/myself")
        if path == "/rest/api/3/search/jql":
            return self.answer(200, {"issues": [{"key": "ABC-1", "fields": {"summary": "Fix the thing", "status": {"name": "To Do"}, "priority": {"name": "High"}}}]})
        return self.answer(404, {"errorMessages": [LEAK, FAKE_TOKEN]})

    def go(self, url):
        self.send_response(302)
        self.send_header("Location", url)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")


class Elsewhere(BaseHTTPRequestHandler):
    """Another origin. Whatever reaches it is recorded, so a test can prove no token arrived."""
    seen: list = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        Elsewhere.seen.append(self.headers.get("Authorization"))
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"{}")

    do_POST = do_PUT = do_GET


def serve(handler, context=None):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    if context:
        server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class AtlassianScript(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # A throwaway certificate for 127.0.0.1, trusted only by the script runs below through SSL_CERT_FILE.
        cls.dir = tempfile.TemporaryDirectory()
        cls.cert, key = os.path.join(cls.dir.name, "cert.pem"), os.path.join(cls.dir.name, "key.pem")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cls.cert, "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], check=True, capture_output=True)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cls.cert, key)
        cls.server = serve(Stub, context)
        cls.away = serve(Elsewhere, context)
        cls.down = serve(Elsewhere)
        cls.site = f"https://127.0.0.1:{cls.server.server_address[1]}"
        Stub.away = f"https://127.0.0.1:{cls.away.server_address[1]}"
        Stub.down = f"http://127.0.0.1:{cls.down.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        for server in (cls.server, cls.away, cls.down):
            server.shutdown()
            server.server_close()
        cls.dir.cleanup()

    def setUp(self):
        Stub.seen.clear()
        Elsewhere.seen.clear()

    def run_script(self, *args, keys=True):
        env = {"PATH": os.environ.get("PATH", ""), "NO_PROXY": "*", "no_proxy": "*", "SSL_CERT_FILE": self.cert}
        if keys:
            env.update(ATLASSIAN_SITE=self.site, ATLASSIAN_EMAIL=FAKE_EMAIL, ATLASSIAN_API_TOKEN=FAKE_TOKEN)
        result = subprocess.run([sys.executable, "-I", str(SCRIPT), *args], capture_output=True, text=True, env=env, timeout=30)
        self.assertNotIn(FAKE_TOKEN, result.stdout + result.stderr)
        return result

    def test_missing_keys_name_the_keys_and_call_nothing(self):
        result = self.run_script("whoami", keys=False)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Missing key: ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN", result.stderr)
        self.assertEqual(Stub.seen, [])

    def test_issue_prints_short_lines_and_signs_with_basic_auth(self):
        result = self.run_script("issue", "ABC-1", "--fields", "summary,status")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), ["ABC-1", "  summary      Fix the thing", "  status       To Do"])
        expected = "Basic " + base64.b64encode(f"{FAKE_EMAIL}:{FAKE_TOKEN}".encode()).decode()
        self.assertEqual(Stub.seen[0][2], expected)

    def test_an_http_error_prints_its_type_and_status_only(self):
        result = self.run_script("issue", "NOPE-9")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr.strip(), "HTTPError: HTTP 404 on GET /rest/api/3/issue/NOPE-9")
        self.assertNotIn(LEAK, result.stdout + result.stderr)

    def test_a_page_body_is_printed_only_when_asked(self):
        quiet = self.run_script("page-get", "42")
        self.assertEqual(quiet.returncode, 0, quiet.stderr)
        self.assertNotIn(LEAK, quiet.stdout)
        self.assertIn("https://site.example.test/wiki/x/42", quiet.stdout)
        loud = self.run_script("page-get", "42", "--body")
        self.assertIn(LEAK, loud.stdout)

    def test_transition_finds_the_named_step(self):
        result = self.run_script("transition", "ABC-1", "--to", "in progress")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "ABC-1 -> In Progress")
        self.assertEqual(Stub.seen[-1][3], {"transition": {"id": "31"}})

    def test_jql_lists_one_line_per_issue(self):
        result = self.run_script("jql", "project = ABC")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[0], "1 issue(s)")
        self.assertIn("ABC-1", result.stdout.splitlines()[1])

    def test_page_bodies_must_be_storage_format(self):
        escaped = self.run_script("page-create", "--space", "9", "--parent", "7", "--title", "T", "--text", "&lt;p&gt;hi")
        self.assertEqual(escaped.returncode, 1)
        self.assertIn("entity-escaped", escaped.stderr)
        markdown = self.run_script("page-create", "--space", "9", "--parent", "7", "--title", "T", "--text", "## Heading\n\ntext")
        self.assertEqual(markdown.returncode, 1)
        self.assertIn("looks like markdown", markdown.stderr)
        self.assertEqual(Stub.seen, [])

    def site_run(self, site, *args):
        return subprocess.run([sys.executable, "-I", str(SCRIPT), *args], capture_output=True, text=True, timeout=30,
                              env={"PATH": os.environ.get("PATH", ""), "SSL_CERT_FILE": self.cert, "NO_PROXY": "*",
                                   "ATLASSIAN_SITE": site, "ATLASSIAN_EMAIL": FAKE_EMAIL, "ATLASSIAN_API_TOKEN": FAKE_TOKEN})

    def test_a_plain_http_site_is_refused_before_any_call(self):
        result = self.site_run(self.site.replace("https://", "http://"), "whoami")
        self.assertEqual(result.returncode, 1)
        self.assertIn("must be an https site address", result.stderr)
        self.assertEqual(Stub.seen, [])

    def test_a_redirect_to_another_origin_is_refused_and_no_token_arrives_there(self):
        result = self.run_script("issue", "redirect-away")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Redirected: HTTP 302", result.stderr)
        self.assertEqual(Elsewhere.seen, [])

    def test_a_redirect_on_the_same_site_is_refused_too(self):
        result = self.run_script("issue", "redirect-same")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Redirected: HTTP 302", result.stderr)
        self.assertEqual(len(Stub.seen), 1)

    def test_a_redirected_write_is_refused_and_neither_token_nor_text_arrives_there(self):
        for method, args in (("POST", ("comment", "redirect-post", "--text", "hello")),
                             ("PUT", ("page-update", "42", "--title", "T", "--text", "<p>hello</p>"))):
            with self.subTest(method):
                Stub.seen.clear()
                result = self.run_script(*args)
                self.assertEqual(result.returncode, 1)
                self.assertIn("Redirected: HTTP 302", result.stderr)
                self.assertEqual(Stub.seen[-1][0], method)
                self.assertEqual(Elsewhere.seen, [])

    def test_a_redirect_down_to_plain_http_is_refused(self):
        result = self.run_script("issue", "redirect-down")
        self.assertEqual(result.returncode, 1)
        self.assertIn("Redirected: HTTP 302", result.stderr)
        self.assertEqual(Elsewhere.seen, [])

    def test_a_site_with_credentials_in_it_is_refused(self):
        env_site = self.site.replace("https://", "https://user:pw@")
        result = subprocess.run([sys.executable, "-I", str(SCRIPT), "whoami"], capture_output=True, text=True, timeout=30,
                                env={"PATH": os.environ.get("PATH", ""), "ATLASSIAN_SITE": env_site, "ATLASSIAN_EMAIL": FAKE_EMAIL, "ATLASSIAN_API_TOKEN": FAKE_TOKEN})
        self.assertEqual(result.returncode, 1)
        self.assertIn("must be an https site address", result.stderr)
        self.assertNotIn("pw", result.stderr)


if __name__ == "__main__":
    unittest.main()
