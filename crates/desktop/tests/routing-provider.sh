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

for argument do
  if [ "$argument" = --list-models ]; then
    printf '%s\n' 'provider model context max-out thinking images' 'openai-codex gpt-6-sol 272K 128K yes yes' 'claude-code-cli haiku 1M 128K yes yes' 'claude-code-cli sonnet 1M 128K yes yes'
    exit 0
  fi
done

provider=
prompt=
session=
workflow=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --provider) provider="$2"; shift ;;
    --session-id) session="$2"; shift ;;
    --extension) case "$2" in */chat-workflow.mjs) workflow="$2" ;; esac; shift ;;
    --) prompt="$2"; break ;;
  esac
  shift
done

printf "%s\n" "$provider $session $(pwd)" >> "${0%/*}/routing-audit"
assert_continuation() {
  case "$prompt" in
    *"Continue from the existing Pi history in the same working project"*) ;;
    *) exit 2 ;;
  esac
  test -f README.md || exit 3
  grep -Fqx "$1 $session $(pwd)" "${0%/*}/routing-audit" || exit 3
}

propose_page() {
  "${0%/*}/routing-node" -e '
    const [provider, path, heading, input, output] = process.argv.slice(1);
    const text = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+<h1>${heading}</h1>\n`;
    console.log(JSON.stringify({type:"agent_end", messages:[{role:"assistant", provider, stopReason:"stop",
      content:[{text}], usage:{input:Number(input), output:Number(output), cacheRead:0, cacheWrite:0}}]}));
  ' "$provider" "$@"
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

execute_workflow() {
  test -n "$workflow" || exit 12
  "${0%/*}/routing-node" --input-type=module -e '
    import { pathToFileURL } from "node:url";
    import assert from "node:assert/strict";
    const [extensionPath, test] = process.argv.slice(1);
    const extension = (await import(pathToFileURL(extensionPath))).default;
    const tools = new Map();
    const handlers = new Map();
    extension({ registerTool: tool => tools.set(tool.name, tool), on: (name, handler) => handlers.set(name, handler) });
    const policy = handlers.get("before_agent_start")({ systemPrompt: "Original Pi instructions." });
    assert.match(policy.systemPrompt, /Use the conversation/);
    async function tool(name,args) {
      const result = await tools.get(name).execute("fixture",args);
      return JSON.parse(result.content[0].text);
    }
    let text;
    if (test === "portfolio") {
      const result = await tool("tiller_start_task",{goal:"build me a simple portfolio page"});
      assert.equal(result.status,"project_required");
      text = "Choose a project and I’ll build the portfolio there.";
    } else {
      const found = await tool("tiller_list_chats",{query:"Claude Peer"});
      assert.equal(found.chats.length,1);
      assert.equal(found.chats[0].provider,"Claude");
      const answer = await tool("tiller_ask_chat",{chat_id:found.chats[0].id,question:"CROSS-CHAT-RECEIVE: Which color did we decide on?"});
      if (test === "pending") {
        assert.equal(found.chats[0].awaiting_retry,true);
        assert.match(answer.error,/unanswered turn/);
        text = "Claude Peer needs to resolve its previous turn.";
      } else {
        assert.equal(answer.provider,"Claude");
        assert.equal(answer.reply,"The agreed color is cobalt.");
        text = `Claude Peer says: ${answer.reply}`;
      }
    }
    console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",stopReason:"stop",content:[{type:"text",text}]}]}));
  ' "$workflow" "$1" || exit 12
}

case "$provider:$prompt" in
  *:PI-COMPOSER-FIXTURE*)
    test -f .pi/skills/tiller-composer/SKILL.md || exit 14
    "${0%/*}/routing-node" -e '
      const path=process.cwd()+"/.pi/skills/tiller-composer/SKILL.md";
      process.stderr.write("TILLER_PI_INVENTORY "+JSON.stringify({resources:[{
        kind:"skill",name:"tiller-composer",path,scope:"project",status:"loaded",
      }]})+"\n");
      console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",stopReason:"stop",content:[{text:"Pi composer fixture ready."}]}]}));
    '
    ;;
  *:CROSS-CHAT-PENDING*)
    test "$provider" = openai-codex || exit 13
    execute_workflow pending
    ;;
  claude-code-cli:CROSS-CHAT-FAIL*)
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"claude-code-cli","stopReason":"error","errorMessage":"The fixture answer failed."}]}'
    ;;
  *:CROSS-CHAT-SOURCE*)
    test "$provider" = openai-codex || exit 13
    execute_workflow ask
    ;;
  claude-code-cli:CROSS-CHAT-SEED*)
    printf '%s' "$session" > "${0%/*}/cross-chat-claude-session"
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"I remember the color."}]}]}'
    ;;
  claude-code-cli:*CROSS-CHAT-RECEIVE*)
    test "$(cat "${0%/*}/cross-chat-claude-session")" = "$session" || exit 14
    test -z "$workflow" || exit 14
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"The agreed color is cobalt."}]}]}'
    ;;
  *:'build me a simple portfolio page'*)
    execute_workflow portfolio
    ;;

  *:*automatic-hello-world.html*)
    propose_page automatic-hello-world.html 'Hello, World!' 0 0
    ;;
  *:*hello-world.html*)
    heading='Hello, World!'
    case "$prompt" in *'Tiller Verified'*) title='<title>Tiller Verified</title>' ;; *) title='<title>Hello World</title>' ;; esac
    "${0%/*}/routing-node" -e '
      const [title, heading] = process.argv.slice(1);
      const text = `diff --git a/hello-world.html b/hello-world.html\nnew file mode 100644\n--- /dev/null\n+++ b/hello-world.html\n@@ -0,0 +1 @@\n+<!doctype html>${title}<h1>${heading}</h1>\n`;
      console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",stopReason:"stop",content:[{text}]}]}));
    ' "$title" "$heading"
    ;;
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
    propose_page routing-fallback.html 'Fallback built this page' 30 5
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
    case "$prompt" in
      *'ENV-SETUP-FAIL PIN'*) name=environment-pin.html ;;
      *'ENV-SETUP-FAIL SHADOW'*) name=environment-shadow.html ;;
      *) name=environment-failed.html ;;
    esac
    propose_page "$name" 'Failed setup fixture' 0 0
    ;;
  claude-code-cli:*ENV-SETUP*)
    propose_page environment-check.html 'Environment fixture' 0 0
    ;;
  claude-code-cli:*ROUTING-BUDGET*)
    propose_page routing-budget.html 'Routing budget fixture' 21 4
    ;;
  openai-codex:*'Prepare a short checklist'*ROUTING-BUDGET*)
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","stopReason":"stop","content":[{"text":"Verify routing-budget.html contains the expected heading."}],"usage":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0}}]}'
    ;;
  openai-codex:*'Review the changes'*'Routing budget fixture'*)
    printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","provider":"openai-codex","stopReason":"stop","content":[{"text":"PASS"}],"usage":{"input":10,"output":1,"cacheRead":0,"cacheWrite":0}}]}'
    ;;
  *) exit 4 ;;
esac
printf '%s\n' '{"type":"agent_settled","aborted":false}'
