export const READ_ONLY_RULE = [
  "## Read-only lane rule",
  "You may read anything needed for this task: files anywhere, the network, the Docker socket, gh, Jira/Atlassian, Slack, Sentry, and ssh.",
  "Write nothing anywhere: no file create, edit, move or delete; no git commit, stash or reset; no HTTP POST, PUT, PATCH or DELETE (for example `gh api -X POST`); no docker run, rm, exec, volume or build; send no messages; no ssh command that changes remote state; no MCP tool that writes.",
  "Treat any refused write as a signal to stay read-only, not a reason to look for a workaround.",
].join("\n");
