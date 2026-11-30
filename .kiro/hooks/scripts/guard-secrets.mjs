// Kiro PreToolUse hook: receives the tool call as JSON on stdin.
// If the target path looks like a secrets file, ask the user to confirm (permissionDecision: "ask").
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  let payload = {};
  try {
    payload = JSON.parse(input || "{}");
  } catch {
    process.exit(0);
  }
  const text = JSON.stringify(payload);
  if (/\.dev\.vars(?!\.example)|\.env(\.|"|$)|credentials|\.pem|secret/i.test(text)) {
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { permissionDecision: "ask", permissionDecisionReason: "This write targets a file that may contain secrets (.dev.vars / .env / credentials). Secrets belong in `wrangler secret put`, never in the repo." } }),
    );
  }
  process.exit(0);
});
