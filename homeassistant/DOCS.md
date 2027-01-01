# Garmin MCP

Gives AI agents read-only access to the parts of your Garmin data you choose. Full docs: https://github.com/jeremy8883/garmin-mcp

## Setup

1. Create a Garmin API key at [Garmin Connect → Personal API key](https://connect.garmin.com/app/settings/personalApiToken). It's shown only once.
2. In the **Configuration** tab, set:
   - `public_url`: the HTTPS address your tunnel serves this add-on on, e.g. `https://garmin.example.com`
   - `oauth_password`: a password (12+ characters) you'll type when connecting an agent
   - `garmin_api_key`: the key from step 1
3. Start the add-on and check the **Log** tab says `listening`.
4. Expose port 8788 through a tunnel (for example the Cloudflared add-on, pointing at `http://homeassistant:8788`). Don't port-forward it from your router. To use a different port, change it in the **Network** section of this tab.
5. Add `https://<your-hostname>/mcp` to your agent as a custom connector / remote MCP server. On the sign-in page, tick what the agent may see, then enter your `oauth_password`.

## Good to know

- Nothing is ticked by default. **Location** is its own box: leave it unticked and GPS coordinates, place names, altitude, and activity titles and notes never leave this add-on.
- To change what an agent can see, disconnect and reconnect it.
- Garmin keys last at most a year, and Garmin emails you about a week before yours expires. To replace it: click **Open web UI** on the **Info** tab (it goes straight to [Garmin's key page](https://connect.garmin.com/app/settings/personalApiToken)), create a key, paste it into `garmin_api_key` and restart the add-on. Connected agents stay connected.
- Changing `oauth_password` signs out every connected agent.
- Your Garmin data isn't stored. The add-on's data folder only holds sign-ins.
