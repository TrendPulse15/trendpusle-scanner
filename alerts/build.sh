#!/bin/sh
# Builds the single file you paste into Cloudflare: engine + alert worker.
cd "$1" && { echo "// TrendPulse alerts — paste this WHOLE file into your Cloudflare Worker. Built from engine.js + alerts/worker-main.js"; cat engine.js; cat alerts/worker-main.js; } > alerts/telegram-worker.js && wc -c alerts/telegram-worker.js
