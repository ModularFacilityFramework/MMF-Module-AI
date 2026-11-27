#!/bin/bash
# Removes everything searxng-install.sh added on the MFF backend host.
set -u
systemctl disable --now searxng.service
rm -f /etc/systemd/system/searxng.service
systemctl daemon-reload
rm -rf /etc/searxng /usr/local/searxng
userdel searxng
echo "SearXNG removed"
