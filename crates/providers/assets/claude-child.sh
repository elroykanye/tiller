#!/bin/sh
# Keep the CLI process tied to the Pi worker even when the bridge detaches it.
exec setpriv --pdeathsig SIGTERM -- "$WORKBENCH_CLAUDE_EXEC" "$@"
