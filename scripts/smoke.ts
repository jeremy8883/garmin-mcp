/**
 * Smoke test: call every tool against a running server, with your real Garmin data.
 *
 *   MCP_URL=https://garmin.example.com/mcp OAUTH_PASSWORD=... pnpm smoke [--location]
 *
 * It signs in like any other client, sharing everything except location unless you pass --location.
 * Output is your health data, so think before pasting it anywhere.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SCOPES, type Scope } from '../src/scopes.ts';
import { passwordLogin } from './oauthLogin.ts';

const mcpUrl = process.env.MCP_URL;
const password = process.env.OAUTH_PASSWORD;
if (!mcpUrl || !password) {
  console.error('Set MCP_URL (e.g. https://garmin.example.com/mcp) and OAUTH_PASSWORD.');
  process.exit(2);
}
const scopes = (Object.keys(SCOPES) as Scope[]).filter((s) => s !== 'location' || process.argv.includes('--location'));
const { accessToken } = await passwordLogin(mcpUrl, password, scopes, { clientName: 'garmin-mcp smoke test' });
const client = new Client({ name: 'garmin-mcp-smoke', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }));

let failures = 0;
async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const started = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0]?.text ?? '';
  // Combined tools report a failed part inside an otherwise successful result.
  const ok = !r.isError && !text.includes('{"error":');
  if (!ok) failures++;
  console.log(`\n=== ${name}(${JSON.stringify(args)}) ${ok ? 'OK' : 'ERROR'} in ${Date.now() - started} ms`);
  console.log(text.length > 1500 ? `${text.slice(0, 1500)}\n… (${text.length} chars)` : text);
  return text;
}

for (const name of ['get_daily_briefing', 'get_sleep', 'get_daily_summaries', 'get_heart_rate', 'get_hrv', 'get_heart_rate_zones', 'get_body_metrics']) await call(name);
const id = /"activity_id":(\d+)/.exec(await call('list_activities', { limit: 3 }))?.[1];
if (id) await call('get_activity', { activity_id: Number(id) });

await client.close();
console.log(failures ? `\n${failures} tool call(s) returned errors` : '\nall tool calls succeeded');
process.exit(failures ? 1 : 0);
