#!/usr/bin/env bash
# Render static-site build: copy shared data into the published folder.
set -e
cd "$(dirname "$0")"
rm -rf public && mkdir -p public/web public/data/lang public/app
cp index.html public/ && cp web/index.html web/app.js public/web/
cp ../dtc/dtc_codes.json public/data/
cp ../lang/*.json public/data/lang/ 2>/dev/null || true
cp app/* public/app/ 2>/dev/null || true
echo "site built"
