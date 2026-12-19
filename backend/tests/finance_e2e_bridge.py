"""Loopback-only bridge to the real finance router with an ephemeral test database.

Test identity is injected by the existing pytest fixture; never run as a public server.
"""
import os
import tempfile
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer

import signal

def main():
    with tempfile.TemporaryDirectory(prefix="urtruck-finance-e2e-") as root:
        os.environ["DB_PATH"] = str(Path(root) / "workspace.sqlite")
        import pytest
        from tests.test_expense_workspace import client
        with pytest.MonkeyPatch.context() as mp:
            fixture = client.__wrapped__(Path(root), mp)
            api = next(fixture)
            class Handler(BaseHTTPRequestHandler):
                def forward(self):
                    if not self.path.startswith("/workspace/"):
                        self.send_error(404)
                        return
                    size = int(self.headers.get("Content-Length", "0"))
                    if size > 8 * 1024 * 1024:
                        self.send_error(413)
                        return
                    response = api.request(self.command, self.path,
                        content=self.rfile.read(size) if size else None,
                        headers={"Content-Type": "application/json"})
                    self.send_response(response.status_code)
                    self.send_header("Content-Type", response.headers.get("Content-Type", "application/json"))
                    self.end_headers()
                    self.wfile.write(response.content)
                do_GET = do_POST = do_PUT = do_DELETE = forward
            with HTTPServer(("127.0.0.1", 0), Handler) as server:
                print("FINANCE_BRIDGE_PORT=" + str(server.server_port), flush=True)
                try:
                    server.serve_forever()
                finally:
                    fixture.close()


if __name__ == "__main__":
    def stop(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop)
    try:
        main()
    except KeyboardInterrupt:
        pass
