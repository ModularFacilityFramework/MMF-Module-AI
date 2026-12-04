#!/bin/bash
# Removes the Whisper service from the AI GPU host (and, with --all, its venv and model; needs AI_HOME).
set -u
systemctl disable --now ai-whisper.service
rm -f /etc/systemd/system/ai-whisper.service
systemctl daemon-reload
if [ "${1:-}" = "--all" ]; then : "${AI_HOME:?set AI_HOME}"; rm -rf "$AI_HOME/whisper" "$AI_HOME/models/whisper"; fi
echo "Whisper removed"
