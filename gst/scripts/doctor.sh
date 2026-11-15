#!/bin/sh
set -eu
cd /opt/docker/ird-hub/gst
python3 -m py_compile core.py sources.py app.py test_app.py
node --check static/app.js
sg docker -c 'docker inspect gst-return --format "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"'
curl --fail --silent http://127.0.0.1:8092/healthz
