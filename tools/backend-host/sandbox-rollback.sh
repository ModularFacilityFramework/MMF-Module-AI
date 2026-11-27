#!/bin/bash
# Removes what sandbox-install.sh added on the MFF backend host.
set -u
rm -rf /usr/local/ai-sandbox
loginctl disable-linger aiservice
echo "sandbox runtime removed, lingering off"
