export type BrowserProxyOptions = { proxy: { server: string } } | Record<string, never>;

export function browserProxyOptions(env: NodeJS.ProcessEnv = process.env): BrowserProxyOptions {
  const server = env.UCL_BROWSER_SOCKS?.trim();
  return server ? { proxy: { server } } : {};
}
