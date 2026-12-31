#!/bin/bash
set -eu
umask 077
dir=$(mktemp -d)
trap 'unlink "$dir/key"' EXIT
printf '%s\n' "$NH_INBOX_KEY" > "$dir/key"
unset NH_INBOX_KEY
export GIT_SSH_COMMAND="ssh -i $dir/key -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$PWD/deploy/nh/known_hosts -o ConnectTimeout=15"
git clone --quiet --depth=1 --branch main git@github.com:HeymoKou/metal-bulletin-nh-inbox.git "$dir/inbox"
unset GIT_SSH_COMMAND
uv run --frozen python -m builder.nh_inbox "$dir/inbox" "$@"
