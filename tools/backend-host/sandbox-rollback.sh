#!/bin/bash
# Removes what sandbox-install.sh added on the MFF backend host.
set -u
rm -rf /usr/local/ai-sandbox
loginctl disable-linger "${BACKEND_USER:?set BACKEND_USER, the Unix user of the MFF backend}"
echo "sandbox runtime removed, lingering off"
