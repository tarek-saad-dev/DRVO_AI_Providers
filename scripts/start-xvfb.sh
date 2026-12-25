#!/usr/bin/env bash
set -euo pipefail

exec xvfb-run --auto-servernum --server-args="-screen 0 1280x800x24" node src/server.js
