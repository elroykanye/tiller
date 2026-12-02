#!/bin/sh
# Disposable Pi JSON transport fixture for the native routing test.
if [ "${1##*/}:${2:-}:${3:-}" = 'mcp-manage.mjs:login:cancel-fixture' ]; then
  printf '%s\n' "$$" >> "${0%/*}/cancelled-mcp-children"
  if [ "${TILLER_MCP_CANCELLABLE:-}" = 1 ]; then
    IFS= read -r stop || :
    printf '%s\n' "$$" >> "${0%/*}/mcp-children-exited"
    exit 75
  fi
  exec /bin/sleep 120
fi
case "$1:$2" in
  --version:|*:--version) exec "${0%/*}/routing-node" "$@" ;;
  */mcp-manage.mjs:*) exec "${0%/*}/routing-node" "$@" ;;
  */connect.mjs:*) printf '%s\n' '{"connected":true}'; exit 0 ;;
esac

provider=
prompt=
session=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --provider) provider="$2"; shift ;;
    --session-id) session="$2"; shift ;;
    --) prompt="$2"; break ;;
  esac
  shift
done

printf "%s\n" "$provider $session $(pwd)" >> "${0%/*}/routing-audit"
assert_continuation() {
  case "$prompt" in
    *"Continue from the existing Pi history and checkout"*) ;;
    *) exit 2 ;;
  esac
  case "$(pwd)" in
    */runs/"$session") ;;
    *) exit 3 ;;
  esac
  grep -Fqx "$1 $session $(pwd)" "${0%/*}/routing-audit" || exit 3
}

verify_image() {
  "${0%/*}/routing-node" -e '
    const fs = require("node:fs"), crypto = require("node:crypto");
    const [image, ...other] = JSON.parse(process.env.TILLER_IMAGES || "[]");
    if (!image || other.length || image.mimeType !== "image/png") process.exit(2);
    const bytes = fs.readFileSync(image.path);
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (!image.path.endsWith("/reviewed-images/"+digest+".png")) process.exit(3);
  ' || exit 5
  printf '%s\n' 'TILLER_IMAGES_ATTACHED 1' >&2
}

case "$provider:$prompt" in
  *:INTEGRATION-RECORD-*)
    case "$prompt" in
      *'Attach'*'approved integration detail'* ) ;;
      *) exit 5 ;;
    esac
    case "$prompt" in *'unreviewed integration detail'*) exit 5 ;; esac
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"The reviewed integration record reached Pi."}]}]}'
    ;;
  *:*INTEGRATION-RECORD-RUN*)
    case "$prompt" in *'Attached integration records'*'approved integration detail'*) ;; *) exit 5 ;; esac
    case "$prompt" in *'unreviewed integration detail'*) exit 5 ;; esac
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"Plan uses the reviewed integration record."}]}]}'
    ;;
  openai-codex:*ROUTING-LIMIT*|openai-codex:*ROUTING-DOUBLE-LIMIT*|openai-codex:*ROUTING-CONNECTOR*)
    case "$prompt" in
      *ROUTING-CONNECTOR*) printf '%s\n' '{"type":"tool_execution_start","toolName":"mcp__fixture__send"}' ;;
    esac
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","stopReason":"error","errorMessage":"You have hit your ChatGPT usage limit (plus plan)."}]}'
    ;;
  claude-code-cli:*ROUTING-DOUBLE-LIMIT*)
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"error","errorMessage":"claude-code-pi: You have hit your limit · resets 5pm"}]}'
    ;;
  claude-code-cli:*ROUTING-LIMIT*)
    assert_continuation openai-codex
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"Inspect the files in the current checkout."}],"usage":{"input":21,"output":4,"cacheRead":0,"cacheWrite":0}}]}'
    ;;
  claude-code-cli:*ROUTING-REVERSE*)
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"error","errorMessage":"claude-code-pi: error_during_execution: API Error: 429 Too Many Requests"}]}'
    ;;
  openai-codex:*ROUTING-REVERSE*)
    assert_continuation claude-code-cli
    printf '%s\n' '<h1>Fallback built this page</h1>' > routing-fallback.html
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","stopReason":"stop","content":[{"text":"Created routing-fallback.html."}],"usage":{"input":30,"output":5,"cacheRead":0,"cacheWrite":0}}]}'
    ;;
  openai-codex:*IMAGE-CHAT*)
    verify_image
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","stopReason":"error","errorMessage":"Test reply failure"}]}'
    ;;
  claude-code-cli:*IMAGE-CHAT*)
    verify_image
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"The retry received the approved image."}]}]}'
    ;;
  claude-code-cli:*IMAGE-PLAN*)
    verify_image
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"Plan based on the approved image."}]}]}'
    ;;
  claude-code-cli:*PDF-REFERENCE*)
    case "$prompt" in
      *'File "review.pdf":'*'Reviewed PDF fixture'*) ;;
      *) exit 5 ;;
    esac
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"The reviewed PDF excerpt reached Pi."}]}]}'
    ;;
  claude-code-cli:*ENV-SETUP-FAIL*)
    printf '%s\n' '<h1>Failed setup fixture</h1>' > environment-failed.html
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"Created environment-failed.html."}]}]}'
    ;;
  claude-code-cli:*ENV-SETUP*)
    printf '%s\n' '<h1>Environment fixture</h1>' > environment-check.html
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"Created environment-check.html."}]}]}'
    ;;
  claude-code-cli:*ROUTING-BUDGET*)
    printf '%s\n' '<h1>Routing budget fixture</h1>' > routing-budget.html
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"stop","content":[{"text":"Created routing-budget.html."}],"usage":{"input":21,"output":4,"cacheRead":0,"cacheWrite":0}}]}'
    ;;
  openai-codex:*ROUTING-BUDGET*)
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","stopReason":"stop","content":[{"text":"PASS"}],"usage":{"input":10,"output":1,"cacheRead":0,"cacheWrite":0}}]}'
    ;;
  *) exit 4 ;;
esac
printf '%s\n' '{"type":"agent_settled","aborted":false}'
