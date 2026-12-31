"""Exercise the same retry loop used by both writers without contacting GitHub."""
import subprocess
from pathlib import Path

import pytest

PUSH = Path(__file__).resolve().parents[1] / "scripts" / "push_data.sh"


@pytest.mark.parametrize(("success_on", "attempts", "ok"), [(1, 1, True), (2, 2, True), (4, 3, False)])
def test_push_status(success_on, attempts, ok):
    result = subprocess.run(
        ["bash", "-c", """
          count=0
          sleep() { :; }
          git() {
            case "$1" in
              push) count=$((count+1)); echo push; [ "$count" -eq "$success_on" ] ;;
              pull) echo pull ;;
              *) exit 2 ;;
            esac
          }
          success_on=$2
          source "$1"
        """, "test", str(PUSH), str(success_on)],
        capture_output=True, text=True,
    )
    assert (result.returncode == 0) == ok
    assert result.stdout.splitlines() == ["push", "pull"] * (attempts - 1) + ["push"]
