export const WEBMCP_PROBE_TOOL = "ucl_bridge_probe";

export function renderWebMcpProbePage(nonce: string): string {
  const toolName = JSON.stringify(WEBMCP_PROBE_TOOL);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>UCL Study Connector · WebMCP probe</title>
<style nonce="${nonce}">body{font:16px system-ui;max-width:720px;margin:4rem auto;padding:0 1rem;line-height:1.5}.ok{color:green}.bad{color:crimson}code{font-family:monospace}</style>
</head>
<body>
<h1>UCL Study Connector</h1>
<p>This local page checks whether ChatGPT Desktop can discover a WebMCP site tool. It does not access Moodle or UCL data.</p>
<p>Secure context: <strong id="secure">checking</strong></p>
<p>WebMCP API: <strong id="api">checking</strong></p>
<p>Probe tool: <strong id="tool">not registered</strong></p>
<p>Expected tool: <code>${WEBMCP_PROBE_TOOL}</code></p>
<script type="module" nonce="${nonce}">
const secureNode=document.getElementById("secure");
const apiNode=document.getElementById("api");
const toolNode=document.getElementById("tool");
const secure=window.isSecureContext===true;
secureNode.textContent=secure?"yes":"no";
secureNode.className=secure?"ok":"bad";
const modelContext=document.modelContext;
const supported=Boolean(modelContext&&typeof modelContext.registerTool==="function");
apiNode.textContent=supported?"available":"unavailable";
apiNode.className=supported?"ok":"bad";
if(supported){
  try{
    await modelContext.registerTool({
      name:${toolName},
      title:"UCL Study Connector bridge probe",
      description:"Check whether this local page can expose WebMCP site tools to ChatGPT. Returns capability status only.",
      inputSchema:{type:"object",properties:{},additionalProperties:false},
      annotations:{readOnlyHint:true,untrustedContentHint:false,consequentialHint:false},
      execute:async()=>({ok:true,transport:"webmcp",secureContext:window.isSecureContext===true})
    });
    toolNode.textContent="registered";
    toolNode.className="ok";
  }catch(error){
    toolNode.textContent="registration failed: "+String(error);
    toolNode.className="bad";
  }
}else{
  toolNode.textContent="not registered";
  toolNode.className="bad";
}
</script>
</body>
</html>`;
}
