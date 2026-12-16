#!/bin/sh
# Builds the single file you paste into Cloudflare: engine + alert worker.
cd "$1" && { echo "// TrendPulse watcher — paste this WHOLE file into your Cloudflare Worker. Built from engine.js + alerts/worker-main.js"; cat engine.js; cat alerts/worker-main.js; } > alerts/trendpulse-watcher.js && wc -c alerts/trendpulse-watcher.js
