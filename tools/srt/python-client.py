"""Loaded as sitecustomize after OMP's own write tracking hook."""

import os
import sys

if os.path.basename(os.path.dirname(sys.argv[0])).startswith("omp-python-runner-"):
    import http.client
    import socket

    _connect = http.client.HTTPConnection.connect
    _path = os.path.join(
        os.path.dirname(os.path.dirname(__file__)), "daemon", "python.sock"
    )

    def _connect_bridge(self):
        bridge = os.getenv("PI_TOOL_BRIDGE_URL")
        if (self.host, self.port) != ("127.0.0.1", 0) or bridge != "http://127.0.0.1:0":
            return _connect(self)
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(_path)

    http.client.HTTPConnection.connect = _connect_bridge
