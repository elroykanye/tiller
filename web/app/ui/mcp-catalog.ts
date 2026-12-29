// MCP servers that already exist, ready to switch on (Elroy, 15 Dec: "add mcps that already exist, no implementing ours").
// Each entry is the provider's or project's own published setup; Tiller adds nothing of its own to them.
// - 'account' servers sign in through the browser, reusing Pi's own sign-in when Pi has one (piAccount).
// - 'token' servers take a key from the system keyring. The engine catalog names the keyring entry, never its value:
//   an HTTP server's headers as headerKeyRefs {header: {key, prefix}}, a local server's environment as envKeyRefs
//   {ENV: key} (engine contract, Manager 15 Dec). Keys are shared, so one Atlassian token serves every Atlassian entry.

export type KeyNeed = { name: string; label: string; secret: boolean; placeholder?: string; hint?: string };
type Http = { type: 'http'; url: string };
type Stdio = { type: 'stdio'; command: string; args: string[] };
export type ReadyServer = {
  name: string; label: string; about: string; docs: string;
  sign: 'account' | 'token';
  server: Http | Stdio;
  headerKeyRefs?: Record<string, { key: string; prefix: string }>;
  envKeyRefs?: Record<string, string>;
  keys: KeyNeed[];
};

export const KEY: Record<string, KeyNeed> = {
  ATLASSIAN_SITE: { name: 'ATLASSIAN_SITE', label: 'Atlassian site address', secret: false, placeholder: 'https://your-site.atlassian.net' },
  CONFLUENCE_URL: { name: 'CONFLUENCE_URL', label: 'Confluence address', secret: false, placeholder: 'https://your-site.atlassian.net/wiki' },
  ATLASSIAN_EMAIL: { name: 'ATLASSIAN_EMAIL', label: 'Atlassian account email', secret: false, placeholder: 'you@example.com' },
  ATLASSIAN_API_TOKEN: { name: 'ATLASSIAN_API_TOKEN', label: 'Atlassian API token', secret: true, hint: 'From id.atlassian.com, Security, API tokens.' },
  BITBUCKET_API_TOKEN: { name: 'BITBUCKET_API_TOKEN', label: 'Bitbucket API token', secret: true, hint: 'An Atlassian API token with the repository, workspace and pull request scopes.' },
  GITHUB_TOKEN: { name: 'GITHUB_TOKEN', label: 'GitHub personal access token', secret: true, hint: 'Give it only the scopes the lanes need.' },
};

const account = (name: string, label: string, url: string, docs: string, about: string): ReadyServer =>
  ({ name, label, about, docs, sign: 'account', server: { type: 'http', url }, keys: [] });

export const READY_SERVERS: ReadyServer[] = [
  account('slack', 'Slack', 'https://mcp.slack.com/mcp', 'https://api.slack.com', 'Channels, threads and messages. Sign-in may need a Slack app registration.'),
  account('github', 'GitHub', 'https://api.githubcopilot.com/mcp/', 'https://docs.github.com/en/copilot', 'Repositories, issues and pull requests, signed in through the browser.'),
  account('atlassian', 'Jira and Confluence (Atlassian)', 'https://mcp.atlassian.com/v2/mcp', 'https://support.atlassian.com/atlassian-rovo-mcp-server/', 'Atlassian’s own server, signed in through the browser.'),
  account('linear', 'Linear', 'https://mcp.linear.app/mcp', 'https://linear.app/docs', 'Issues and projects.'),
  account('figma', 'Figma', 'https://mcp.figma.com/mcp', 'https://help.figma.com', 'Designs and frames.'),
  account('notion', 'Notion', 'https://mcp.notion.com/mcp', 'https://developers.notion.com', 'Pages and databases.'),
  account('cloudflare', 'Cloudflare', 'https://mcp.cloudflare.com/mcp', 'https://developers.cloudflare.com', 'Cloudflare account resources.'),
  account('stripe', 'Stripe', 'https://mcp.stripe.com', 'https://docs.stripe.com', 'Stripe account data.'),
  account('vercel', 'Vercel', 'https://mcp.vercel.com', 'https://vercel.com/docs', 'Projects and deployments.'),
  {
    name: 'github-token', label: 'GitHub with a token', sign: 'token',
    about: 'GitHub’s own server with a personal access token instead of a browser sign-in.',
    docs: 'https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp/set-up-the-github-mcp-server',
    server: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
    headerKeyRefs: { Authorization: { key: 'GITHUB_TOKEN', prefix: 'Bearer ' } },
    keys: [KEY.GITHUB_TOKEN],
  },
  {
    name: 'mcp-atlassian', label: 'Jira and Confluence with a token', sign: 'token',
    about: 'The open-source mcp-atlassian server, run on this computer with your Atlassian API token.',
    docs: 'https://github.com/sooperset/mcp-atlassian',
    // Exact release and a dependency date: the engine refuses an unpinned package runner (16 Dec). 0.24.10 was
    // uploaded to PyPI on 2026-12-10, so the date admits it and nothing newer.
    server: { type: 'stdio', command: 'uvx', args: ['--exclude-newer', '2026-12-11T00:00:00Z', '--from', 'mcp-atlassian==0.24.10', 'mcp-atlassian'] },
    envKeyRefs: {
      JIRA_URL: 'ATLASSIAN_SITE', JIRA_USERNAME: 'ATLASSIAN_EMAIL', JIRA_API_TOKEN: 'ATLASSIAN_API_TOKEN',
      CONFLUENCE_URL: 'CONFLUENCE_URL', CONFLUENCE_USERNAME: 'ATLASSIAN_EMAIL', CONFLUENCE_API_TOKEN: 'ATLASSIAN_API_TOKEN',
    },
    keys: [KEY.ATLASSIAN_SITE, KEY.CONFLUENCE_URL, KEY.ATLASSIAN_EMAIL, KEY.ATLASSIAN_API_TOKEN],
  },
  {
    name: 'bitbucket', label: 'Bitbucket with a token', sign: 'token',
    about: 'The open-source Bitbucket Cloud server, run on this computer with an Atlassian API token.',
    docs: 'https://www.npmjs.com/package/@aashari/mcp-server-atlassian-bitbucket',
    // 3.1.0 was published to npm on 2026-02-17; --before keeps its dependencies at what existed on the pin date.
    server: { type: 'stdio', command: 'npx', args: ['-y', '--before=2026-12-16T00:00:00Z', '@aashari/mcp-server-atlassian-bitbucket@3.1.0'] },
    envKeyRefs: { ATLASSIAN_USER_EMAIL: 'ATLASSIAN_EMAIL', ATLASSIAN_API_TOKEN: 'BITBUCKET_API_TOKEN' },
    keys: [KEY.ATLASSIAN_EMAIL, KEY.BITBUCKET_API_TOKEN],
  },
];

/** The body POST /api/connectors takes to add a ready server. A local server's command is shown beside its switch,
 *  so turning the switch on is the trust the engine asks for. */
export function addBody(r: ReadyServer): Record<string, unknown> {
  if (r.server.type === 'http') {
    return r.sign === 'account' ? { name: r.name, type: 'http', url: r.server.url, piAccount: true }
      : { name: r.name, type: 'http', url: r.server.url, headerKeyRefs: r.headerKeyRefs };
  }
  return { name: r.name, type: 'stdio', command: r.server.command, args: r.server.args, ...(r.envKeyRefs ? { envKeyRefs: r.envKeyRefs } : {}), trusted: true };
}

/** Whether the engine kept the key references it was sent; a build without them drops the fields silently. */
export function keptKeys(r: ReadyServer, saved: Record<string, unknown> | undefined): boolean {
  if (!saved) return false;
  if (r.sign !== 'token') return true;
  if (r.headerKeyRefs) {
    const actual = saved.headerKeyRefs;
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
    return Object.entries(r.headerKeyRefs).every(([name, expected]) => {
      const value = (actual as Record<string, unknown>)[name];
      return !!value && typeof value === 'object' && !Array.isArray(value)
        && (value as Record<string, unknown>).key === expected.key
        && ((value as Record<string, unknown>).prefix ?? '') === expected.prefix;
    });
  }
  if (r.envKeyRefs) {
    const actual = saved.envKeyRefs;
    return !!actual && typeof actual === 'object' && !Array.isArray(actual)
      && Object.entries(r.envKeyRefs).every(([name, value]) => (actual as Record<string, unknown>)[name] === value);
  }
  return false;
}
