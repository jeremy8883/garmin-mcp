# garmin-mcp

A self-hosted, single-user remote MCP server that gives your AI agent read-only access to your own Garmin data: sleep, heart rate, workouts and so on. You choose which kinds of data each agent can see, and location is a separate choice.

It uses Garmin's official [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/), so it never needs your Garmin password.

This is a personal project, and is primarily vibe coded.

## Choosing what to share

When you connect an agent, the sign-in page lists these categories. Nothing is ticked by default.

| Category | What the agent can see |
|---|---|
| Sleep | Bed and wake times, sleep stages, sleep score, naps |
| Heart and breathing | Heart rate, HRV, heart rate zones, blood oxygen, respiration |
| Daily wellness | Steps, calories, intensity minutes, stress, Body Battery, hydration |
| Activities | When you exercised, what type, duration, distance, pace, training load |
| Body and fitness | Weight, body composition, VO2 max, fitness age |
| **Location** | Start and end GPS coordinates, place names, altitude, and activity titles and notes. Needs Activities |

- Categories combine: a run only includes heart rate if you ticked both **Activities** and **Heart and breathing**.
- Titles and notes count as location because Garmin names activities after places ("Melbourne Running").
- The server enforces this. It builds every response from a list of allowed fields, so anything not on the list is left out, including fields Garmin adds later.
- Without Location, an agent still sees distance, pace, elevation gain and local times. Those describe the workout, not where it was.
- Your full GPS tracks are never available, even with Location ticked. Neither are nutrition logs or menstrual cycle data.
- To change what an agent can see, disconnect and reconnect it.

This limits what the agent receives from this server. The Garmin key itself can read everything, so keep it private. What the agent does receive is handled under your AI provider's privacy policy.

## Tools

| Tool | Needs | What it does |
|---|---|---|
| `get_daily_briefing(date?)` | any except Body alone | Last night's sleep and HRV, plus totals and activities for today and yesterday |
| `get_sleep(start_date?, end_date?)` | Sleep | Sleep per night, up to 31 days |
| `get_daily_summaries(start_date?, end_date?)` | Daily wellness or Heart | Totals per day, up to 31 days |
| `get_heart_rate(date?, bucket_minutes=30)` | Heart | Heart rate through one day |
| `get_hrv(start_date?, end_date?)` | Heart | Overnight HRV, up to 31 days |
| `get_heart_rate_zones()` | Heart | Your heart rate zones |
| `list_activities(start_date?, end_date?, activity_type?, limit, offset)` | Activities | Workouts, newest first, up to a year |
| `get_activity(activity_id)` | Activities | One workout in detail, with split summaries |
| `get_body_metrics(start_date?, end_date?)` | Body | Weigh-ins, VO2 max and fitness age, up to 364 days |

Date ranges default to the last 7 days. Agents only see the tools for categories you ticked.

## Setup

### 1. Get a Garmin API key

Go to [Garmin Connect → Settings → Personal API key](https://connect.garmin.com/app/settings/personalApiToken), choose **Create Key**, and pick how long it lasts (up to a year). Copy it straight away, as it's shown only once. Garmin emails you about a week before it expires.

### 2. Configure

Everything is set through environment variables (see `.env.example`). In the Home Assistant add-on, the same settings are in the **Configuration** tab, in lower case (`PUBLIC_URL` → `public_url`).

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | required | HTTPS origin the server is reachable at, e.g. `https://garmin.example.com`. Agents connect to `<PUBLIC_URL>/mcp` |
| `OAUTH_PASSWORD` | required | At least 12 characters. You type it on the sign-in page. Generate one with `openssl rand -base64 32` |
| `GARMIN_API_KEY` | required | The key from step 1 |
| `TZ` | UTC | Your time zone, e.g. `Australia/Melbourne`, so "today" is right. Home Assistant sets it for you |
| `PORT` | 8080 | In the Home Assistant add-on, change the host port under **Configuration → Network** instead |
| `LOG_LEVEL` | info | JSON logs; never include secrets or health data |
| `RATE_LIMIT_PER_MINUTE` | 60 | MCP requests per minute, per connected agent |
| `GARMIN_BASE_URL` | `https://personal.connectapi.garmin.com` | For accounts on connect.garmin.cn, use `https://personal.connectapi.garmin.cn` |

### 3a. Run it as a Home Assistant add-on

1. **Settings → Apps → App store → ⋮ → Repositories**, add `https://github.com/jeremy8883/garmin-mcp`.
2. Install **Garmin MCP**. In its **Configuration** tab, set `public_url`, `oauth_password` and `garmin_api_key`, then start it.
3. It listens on host port **8788** by default.

### 3b. Or with Docker Compose

```sh
git clone https://github.com/jeremy8883/garmin-mcp && cd garmin-mcp
cp .env.example .env   # fill in the required settings
docker compose up -d --build
curl http://127.0.0.1:8080/healthz      # {"ok":true}
```

### 4. Expose it

Your agent needs to reach the server over HTTPS. DO NOT port-forward it from your router. Put it behind a tunnel or reverse proxy, such as [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) or Tailscale Funnel. The server does its own auth, so don't add an interactive login (e.g. Cloudflare Access) in front of it.

### 5. Add it to your agent

For Claude (other agents are similar):

1. Go to claude.ai → **Settings → Connectors → Add custom connector**.
2. Name: `Garmin`. URL: `https://garmin.example.com/mcp`
3. Leave the OAuth Client ID/Secret fields empty, then click **Add**, then **Connect**.
4. On the sign-in page, tick what Claude may see, enter `OAUTH_PASSWORD` and click **Allow**.
5. Try: *"How did I sleep this week, and does it line up with when I exercised?"*

## Security notes

- The server only reads. Apart from exchanging the key for a token, every request to Garmin is a GET.
- Garmin data is cached in memory for 5 minutes and never written to disk. `/data` only holds sign-ins.
- Access tokens last an hour and refresh tokens 30 days; each refresh issues a new pair. Only SHA-256 hashes of tokens are stored.
- After 10 wrong passwords in 15 minutes, sign-in is locked for the rest of that window.
- **Changing `OAUTH_PASSWORD` signs out every client.**
- Garmin's Personal API is for personal, non-commercial use, and has rate limits it doesn't publish.

## Development

```sh
pnpm install
pnpm test
pnpm typecheck
cp .env.example .env    # fill in
DATA_DIR=./data pnpm dev   # reads .env, restarts on changes
```

```
src/
  scopes.ts               the data categories
  garmin/project.ts       the privacy boundary: raw Garmin data → allowed fields
  garmin/client.ts        Personal API client (token exchange, short cache)
  mcp/server.ts           tool definitions
  oauth/                  single-user OAuth 2.1 server and sign-in page
  app.ts, auth.ts         Express app, auth middleware, healthz
  config.ts, haOptions.ts env config, Home Assistant options
tests/privacy.test.ts     checks each category stays out unless ticked
scripts/smoke.ts          calls every tool against a running server
homeassistant/            add-on manifest (pulls the prebuilt image)
```

To expose a new field, add it to `src/garmin/project.ts` under the right category. Never return a raw Garmin object.

Smoke test against a running server, with your real data:

```sh
MCP_URL=http://localhost:8080/mcp OAUTH_PASSWORD=<your password> pnpm smoke
```

### Making a release

1. Bump `version` in `homeassistant/config.yaml` and push to `master`.
2. Wait for the **Build image** workflow to go green. It publishes `ghcr.io/jeremy8883/garmin-mcp:<version>` for arm64 and amd64.
3. In Home Assistant, click **Update** on the add-on. If it isn't offered yet, use **App store → ⋮ → Check for updates**.

For the first release, also make the package public on GitHub (**Packages → garmin-mcp → Package settings → Change visibility**), or Home Assistant can't pull it.
