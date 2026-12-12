# Agents API

## List Agents

```
GET /api/agents
```

Returns an array of all agents.

## Search Message History

```
GET /api/agents/search?q=keyword&offset=0&limit=20
```

Searches the full message history currently retained by Agent Monitor across all agents, including external and wiki agents. It does not search deleted, cleared or unimported sessions. The endpoint searches message content, tool names, tool inputs and tool outputs. Matching is literal and case-insensitive (including Chinese substrings); all whitespace-separated keywords must appear in the same message, possibly in different fields.

- `q`: required, 1–500 characters after trimming.
- `offset`: non-negative integer, defaults to `0`.
- `limit`: integer from `1` to `100`, defaults to `20`.

Returns `{ results, total, agentCount, offset, limit }`. Each result contains `agentId`, `agentName`, `provider`, `directory`, `messageId`, `role`, `timestamp`, and `snippets` (`{ field, text }` excerpts). Results are ordered by message timestamp descending, with stable ID tie-breakers. Excerpts are bounded; the search itself examines full stored fields. Invalid parameters return HTTP 400. This endpoint uses the same authentication boundary as the other agent endpoints.

## Get Agent

```
GET /api/agents/:id
```

Returns a single agent with full message history.

## Create Agent

```
POST /api/agents
```

**Body:**
```json
{
  "name": "my-agent",
  "provider": "claude",
  "directory": "/path/to/project",
  "prompt": "What should the agent do?",
  "providerInstructions": "Optional provider-specific instructions",
  "adminEmail": "admin@example.com",
  "flags": {
    "dangerouslySkipPermissions": true,
    "model": "claude-sonnet-4-20250514"
  }
}
```

## Stop Agent

```
POST /api/agents/:id/stop
```

## Stop All Agents

```
POST /api/agents/actions/stop-all
```

## Delete Agent

```
DELETE /api/agents/:id
```

**Optional body:**
```json
{
  "purgeSessionFiles": true
}
```

If omitted, the server uses the dashboard setting `deleteSessionFilesPolicy`.
When provided, `purgeSessionFiles` overrides the default for this delete request only.

## Send Message

```
POST /api/agents/:id/message
```

**Body:**
```json
{
  "text": "Your message to the agent"
}
```

## Interrupt Agent

```
POST /api/agents/:id/interrupt
```

Sends SIGINT to the agent process (equivalent to double-Esc).

## Rename Agent

```
PUT /api/agents/:id/rename
```

**Body:**
```json
{
  "name": "new-agent-name"
}
```

## Update Provider Instructions

```
PUT /api/agents/:id/instructions
```

**Body:**
```json
{
  "content": "Updated provider instructions"
}
```

`PUT /api/agents/:id/claude-md` remains available as a deprecated compatibility alias.
