#!/bin/bash
set -eu
export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=15 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/opt/metal-nh/known_hosts -i /var/lib/metal-nh/inbox"
rc=0
/usr/bin/python3 -m scraper.nh_collect || rc=$?
git add -- daily status.json
/usr/bin/python3 -m scraper.sb_collect || rc=$?
if [ -f sb.json ]; then git add -- sb.json; fi
if ! git diff --cached --quiet; then
  git -c user.name=nh-collector -c user.email=nh-collector@localhost commit -qm "NH collection $(date -u +%FT%TZ)"
fi
# Retry unpushed local commits even if the current run has no changes.
git push origin HEAD:main
exit "$rc"
