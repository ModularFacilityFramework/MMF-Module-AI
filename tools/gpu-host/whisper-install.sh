#!/bin/bash
# Whisper (speech to text) for the MFF AI module on the AI GPU host, on the GPU next to Qwen.
# Settings (environment): AI_HOME (the AI folder), AI_USER and AI_GROUP (the account that runs
# the AI services), AI_HOST_IP (the host's private address), GPU_UUID (nvidia-smi -L).
# Assumes $AI_HOME/whisper/venv (faster-whisper 1.2.1, av 14.2.0, CUDA 12 cuBLAS/cuDNN),
# $AI_HOME/models/whisper/large-v3-turbo (dropbox-dash/faster-whisper-large-v3-turbo, MIT)
# and $AI_HOME/ai-api-key.env holding VLLM_API_KEY=<key> (mode 0600): every transcription
# must then carry that key, the same as MODULE_AI_VLLM_API_KEY in MFF's backend settings.
# Listens on the private address only. Rollback: whisper-rollback.sh.
set -euo pipefail
: "${AI_HOME:?set AI_HOME}" "${AI_USER:?set AI_USER}" "${AI_GROUP:?set AI_GROUP}" "${AI_HOST_IP:?set AI_HOST_IP}" "${GPU_UUID:?set GPU_UUID}"
[ -s "$AI_HOME/ai-api-key.env" ] || { echo "missing $AI_HOME/ai-api-key.env (VLLM_API_KEY=...)" >&2; exit 1; }
W=$AI_HOME/whisper
L=$(ls -d $W/venv/lib/python3.12/site-packages/nvidia/*/lib | tr "\n" ":")
cat > /etc/systemd/system/ai-whisper.service <<UNIT
[Unit]
Description=Whisper speech to text for the MFF AI module (port 8003)
After=network.target vllm-controller.service vllm-guard.service

[Service]
Type=simple
User=$AI_USER
Group=$AI_GROUP
WorkingDirectory=$W
# after Qwen and the guard have taken their memory on the GPU
ExecStartPre=/bin/sleep 150
ExecStart=$W/venv/bin/uvicorn whisper_server:app --host $AI_HOST_IP --port 8003 --workers 1
Restart=on-failure
RestartSec=30
TimeoutStartSec=300
EnvironmentFile=$AI_HOME/ai-api-key.env
Environment=CUDA_VISIBLE_DEVICES=$GPU_UUID
Environment=LD_LIBRARY_PATH=$L
Environment=HF_HUB_OFFLINE=1

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now ai-whisper.service
