import json
import os
import socket
import ssl
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import urlopen

import pytest

from digishelf_agents import browser


class ToolRegistry(dict):
    def tool(self):
        def register(tool):
            self[tool.__name__] = tool
            return tool
        return register


def test_browser_requires_owner_turn_and_exact_origin(monkeypatch, tmp_path):
    monkeypatch.setattr(browser, "STATE", tmp_path)
    tools = ToolRegistry()
    browser.register(tools)
    assert "Enable browser use" in json.loads(tools["browser_inspect"]())["error"]
    (tmp_path / "web-chat-browser").write_text(str(time.monotonic() - 1))
    assert "Enable browser use" in json.loads(tools["browser_visit"]("abc"))["error"]
    assert browser.grant_url(browser.GRANT_ORIGIN + "/application/1")
    assert not browser.grant_url(browser.GRANT_ORIGIN + ".example.org/")
    assert not browser.grant_url("https://fake@" + browser.GRANT_ORIGIN.split("//")[1])
    assert not browser.grant_url("http://localhost:9227")


CHROME_EXECUTABLE = os.getenv("CHROME_EXECUTABLE")


@pytest.mark.skipif(not CHROME_EXECUTABLE, reason="provide a Chromium binary with CHROME_EXECUTABLE")
def test_real_chromium_fills_and_saves_draft_but_blocks_submission(monkeypatch, tmp_path):
    posted = []

    class FormHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.reply(b"""
              <main><h1>Grant application</h1>
              <form action="/save" method="post">
                <label>Project summary <textarea name="summary"></textarea></label>
                <label>Password <input type="password" name="password"></label>
                <button>Save and continue</button>
                <button formaction="/submit">Submit application</button>
              </form></main>""")

        def do_POST(self):
            posted.append((self.path, self.rfile.read(int(self.headers["Content-Length"]))))
            self.reply(b"<main><h1>Draft saved</h1></main>")

        def reply(self, body):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)

    cert = tmp_path / "cert.pem"
    key = tmp_path / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-keyout", str(key), "-out", str(cert)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    with ThreadingHTTPServer(("127.0.0.1", 0), FormHandler) as server:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            cdp_port = reservation.getsockname()[1]
        cdp = f"http://127.0.0.1:{cdp_port}"
        process = subprocess.Popen([
            CHROME_EXECUTABLE, "--headless", "--no-sandbox", "--ignore-certificate-errors",
            f"--remote-debugging-port={cdp_port}", f"--user-data-dir={tmp_path / 'profile'}",
            "about:blank",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(60):
                try:
                    with urlopen(cdp + "/json/version", timeout=1):
                        break
                except OSError:
                    time.sleep(.1)
            else:
                pytest.fail("Chromium never opened its CDP port")

            monkeypatch.setattr(browser, "STATE", tmp_path)
            monkeypatch.setattr(browser, "GRANT_ORIGIN", f"https://127.0.0.1:{server.server_port}")
            monkeypatch.setattr(browser, "CDP", cdp)
            lease = tmp_path / "web-chat-browser"
            lease.write_text(str(time.monotonic() + 60))
            tools = ToolRegistry()
            browser.register(tools)
            inspection = json.loads(tools["browser_inspect"]())
            controls = {item["label"]: item["id"] for item in inspection["controls"]}
            assert "Password" not in controls
            assert "error" in json.loads(tools["browser_visit"](controls["Submit application"]))
            summary = browser.FieldValue(id=controls["Project summary"], value="A measurable milestone")
            assert json.loads(tools["browser_fill"]([summary])) == {"filled": [summary.id]}
            assert json.loads(tools["browser_visit"](controls["Save and continue"]))["path"] == "/save"
            assert posted == [("/save", b"summary=A+measurable+milestone&password=")]
            assert json.loads(tools["browser_inspect"]())["headings"] == ["Draft saved"]
            lease.unlink()
            assert "error" in json.loads(tools["browser_fill"]([summary]))
        finally:
            process.terminate()
            process.wait(timeout=10)
            server.shutdown()
            thread.join(timeout=3)
