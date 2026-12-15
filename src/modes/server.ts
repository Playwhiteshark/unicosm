/**
 * Mode 3, the HTTPS server form: the hosted runtime. The relay forwards calls
 * to it over HTTPS (relay secrets RUNTIME_URL / RUNTIME_TOKEN). It keeps
 * sign-in state in a file (UCL_HOSTED_STATE_FILE) or, on Cloud Run, a Cloud
 * Storage object (UCL_HOSTED_STATE_BUCKET), and can hand out short-lived
 * sign-in links so the student can renew a UCL sign-in from any device.
 *
 * It needs: PORT, UCL_RUNTIME_TOKEN, UCL_PUBLIC_RELAY_ORIGIN and a display for
 * the headed browser (the container runs it under Xvfb). Nothing in it depends
 * on which cloud or computer it runs on.
 */
export async function runServer(): Promise<void> {
  const { main } = await import("../hosted/runtime-server.js");
  await main();
}
